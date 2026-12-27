// Internal persistence primitive. This is not an HTTP endpoint or a privileged
// Supabase client. Only authenticated, validated application commands may call
// commit(). Cloud acknowledgements must come from the verified sync transport.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const TABLES = new Set(['rooms','reservations','payments','menu_items','settings','staff','blacklist']);
const WRITES = {
  createBooking:['reservations'], takePayment:['payments','reservations'],
  checkIn:['reservations','rooms'], checkOut:['reservations','rooms'],
  moveRoom:['reservations','rooms'], markNoShow:['reservations','blacklist','rooms'],
  cancelBooking:['reservations','blacklist','rooms'], setRoomStatus:['rooms'],
  saveRoom:['rooms'], deleteRoom:['rooms'], saveFood:['menu_items'], deleteFood:['menu_items'],
  updateBlacklist:['blacklist'], saveSettings:['settings'], saveProfile:['staff'],
};
const PERMISSIONS = {
  createBooking:'reservations', takePayment:'payments', checkIn:'checkin',
  checkOut:'checkin', moveRoom:'reservations', markNoShow:'noshow',
  cancelBooking:'cancel', setRoomStatus:'rooms', saveRoom:'rooms',
  deleteRoom:'rooms', saveFood:'menu', deleteFood:'menu', updateBlacklist:'blacklist',
  saveSettings:'*', saveProfile:'desk',
};
const ROLE_PERMISSIONS = {
  owner:['*'], manager:['desk','reservations','payments','checkin','rooms','menu','reports','cancel','noshow','blacklist'],
  receptionist:['desk','reservations','payments','checkin','rooms'],
  cashier:['desk','reservations','payments','reports'], housekeeping:['desk','rooms'],
};
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
const json = v => JSON.stringify(canonical(v));
const digest = v => createHash('sha256').update(json(v)).digest('hex');
const identifier = id => typeof id==='string' && id.length>0 && id.length<=128;
const validTable = t => { if(!TABLES.has(t)) throw Error('Unknown replica table'); };
function safeRow(table,row) {
  if(!row || typeof row!=='object' || Array.isArray(row) || !identifier(String(row.id??''))) throw Error('Invalid replica record');
  // Staff authentication credentials and tablet PINs are deliberately not part
  // of a general hotel-data replica. The auth and kiosk modules own them.
  if(table==='staff' && ['password','password_hash','encrypted_password','secret','access_token','refresh_token'].some(k=>Object.hasOwn(row,k))) throw Error('Credential data in replica');
  if(table==='settings' && ['kiosk_pin','service_role_key','api_key'].some(k=>Object.hasOwn(row,k))) throw Error('Secret settings in replica');
  return row;
}
export class DesktopStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS replica(table_name TEXT NOT NULL, row_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY(table_name,row_id));
      CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, command_id TEXT UNIQUE NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), digest TEXT NOT NULL, created_at TEXT NOT NULL, acknowledged_at TEXT);
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT OR IGNORE INTO metadata VALUES('generation','0');
    `);
  }
  close(){this.db.close();}
  transaction(fn){this.db.exec('BEGIN IMMEDIATE'); try{const result=fn();this.db.exec('COMMIT');return result;}catch(error){this.db.exec('ROLLBACK');throw error;}}
  get(table,id){validTable(table);const r=this.db.prepare('SELECT body FROM replica WHERE table_name=? AND row_id=?').get(table,String(id));return r?JSON.parse(r.body):null;}
  list(table){validTable(table);return this.db.prepare('SELECT body FROM replica WHERE table_name=? ORDER BY row_id').all(table).map(r=>JSON.parse(r.body));}
  generation(){return Number(this.db.prepare("SELECT value FROM metadata WHERE key='generation'").get().value);}
  bump(){this.db.prepare("UPDATE metadata SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) WHERE key='generation'").run();}
  pending(){return this.db.prepare('SELECT seq,command_id,actor,action,payload,digest,created_at FROM outbox WHERE acknowledged_at IS NULL ORDER BY seq').all().map(r=>({...r,payload:JSON.parse(r.payload)}));}
  write(table,id,row){validTable(table);if(row===null){this.db.prepare('DELETE FROM replica WHERE table_name=? AND row_id=?').run(table,String(id));return;}safeRow(table,row);if(String(row.id)!==String(id))throw Error('Row ID mismatch');this.db.prepare('INSERT INTO replica VALUES(?,?,?) ON CONFLICT(table_name,row_id) DO UPDATE SET body=excluded.body').run(table,String(id),json(row));}
  // Snapshot must include every table; an empty array is an explicit empty
  // table, whereas an absent table is an incomplete download.
  installSnapshot(snapshot,expectedGeneration){
    for(const table of TABLES){if(!Array.isArray(snapshot[table]))throw Error('Incomplete snapshot');const ids=new Set();for(const row of snapshot[table]){safeRow(table,row);if(ids.has(String(row.id)))throw Error('Duplicate snapshot ID');ids.add(String(row.id));}}
    return this.transaction(()=>{
      if(this.generation()!==expectedGeneration||this.pending().length) return {status:'busy'};
      const same=[...TABLES].every(t=>json(this.list(t))===json([...snapshot[t]].sort((a,b)=>String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0)));
      if(same)return {status:'applied',generation:this.generation()};
      this.db.exec('DELETE FROM replica');
      for(const table of TABLES)for(const row of snapshot[table])this.write(table,row.id,row);
      this.bump();return {status:'applied',generation:this.generation()};
    });
  }
  // Caller must be an already verified local server action. before/after
  // values are generated internally by the domain command handler, not the UI.
  commit({id,actor,action,changes}){
    if(!identifier(id)||!identifier(actor?.id)||!WRITES[action]||!Array.isArray(changes)||!changes.length||changes.length>100)throw Error('Invalid command');
    return this.transaction(()=>{
      const staff=this.get('staff',actor.id),perms=ROLE_PERMISSIONS[staff?.role];
      if(!staff?.active||!perms||(!perms.includes('*')&&!perms.includes(PERMISSIONS[action])))throw Error('Permission denied');
      const payload={id,actor:actor.id,action,changes};
      const hash=digest(payload);
      const prior=this.db.prepare('SELECT digest FROM outbox WHERE command_id=?').get(id);
      if(prior){if(prior.digest!==hash)throw Error('Command ID collision');return {status:'already-saved',id,digest:hash};}
      const touched=new Set();
      for(const change of changes){
        const {table,rowId,before,after}=change;
        if(!WRITES[action].includes(table)||!identifier(String(rowId??''))||!Object.hasOwn(change,'before')||!Object.hasOwn(change,'after'))throw Error('Invalid command change');
        const key=table+':'+rowId;if(touched.has(key))throw Error('Duplicate change');touched.add(key);
        if(!['deleteRoom','deleteFood'].includes(action)&&after===null)throw Error('Destructive change not permitted');
        if(table==='staff'&&(String(rowId)!==actor.id||before?.role!==after?.role||before?.active!==after?.active))throw Error('Staff privilege change');
        if(json(this.get(table,rowId))!==json(before))throw Error('Replica changed');
        this.write(table,rowId,after);
      }
      this.db.prepare('INSERT INTO outbox(command_id,actor,action,payload,digest,created_at) VALUES(?,?,?,?,?,?)').run(id,actor.id,action,json(payload),hash,new Date().toISOString());
      this.bump();return {status:'saved',id,digest:hash};
    });
  }
  acknowledge({id,digest:hash}){
    return this.transaction(()=>{
      const first=this.pending()[0];
      if(!first||first.command_id!==id||first.digest!==hash)throw Error('Invalid or out-of-order acknowledgement');
      this.db.prepare('UPDATE outbox SET acknowledged_at=? WHERE command_id=?').run(new Date().toISOString(),id);
      return {status:'acknowledged',id};
    });
  }
}
