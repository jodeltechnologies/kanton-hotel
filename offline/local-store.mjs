// Local operational database for the KANTON staging server.
// Uses built-in SQLite in Node 24; never connects to production.
import { DatabaseSync, backup } from 'node:sqlite';
import { randomUUID, randomInt, randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';

const permissions = {
  owner:['*'], manager:['desk','reservations','payments','checkin','rooms','cancel','reports'],
  receptionist:['desk','reservations','payments','checkin','rooms'],
  cashier:['desk','reservations','payments','reports'], housekeeping:['desk','rooms']
};
const blocking = new Set(['confirmed','checked_in']);
const terminal = new Set(['checked_out','cancelled','no_show']);
const integer = (n,min=0) => Number.isSafeInteger(n)&&n>=min&&n<=2147483647;
const now = () => new Date().toISOString();
const hash = t => createHash('sha256').update(t).digest('hex');
function dateNumber(s) {
  if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw Error('Invalid date');
  const d=new Date(s+'T00:00:00Z');
  if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==s) throw Error('Invalid date');
  return +d;
}
function safeText(v,max,required=false) {
  if(typeof v!=='string'||v.trim().length>max||(required&&!v.trim())) throw Error('Invalid text');
  return v.trim();
}
function overlap(a,b) {
  return a.id!==b.id && a.room_id===b.room_id && blocking.has(b.status) &&
    a.check_in<b.check_out && a.check_out>b.check_in;
}
function record(json) { return json ? JSON.parse(json.body) : null; }
function passHash(password,salt) { return scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024}); }
export class LocalStore {
  constructor(path) {
    if(path!==':memory:') mkdirSync(dirname(path),{recursive:true});
    this.db=new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS records(
        kind TEXT NOT NULL CHECK(kind IN ('rooms','reservations','payments')),
        id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY(kind,id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS local_room_number ON records(json_extract(body,'$.number')) WHERE kind='rooms';
      CREATE UNIQUE INDEX IF NOT EXISTS local_booking_code ON records(json_extract(body,'$.code')) WHERE kind='reservations';
      CREATE UNIQUE INDEX IF NOT EXISTS local_receipt_no ON records(json_extract(body,'$.receipt_no')) WHERE kind='payments';
      CREATE TABLE IF NOT EXISTS staff(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,name TEXT NOT NULL,
        role TEXT NOT NULL,salt TEXT NOT NULL,secret TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,staff_id TEXT NOT NULL REFERENCES staff(id),
        expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS operations(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,
        actor TEXT NOT NULL,action TEXT NOT NULL,request TEXT NOT NULL,changes TEXT NOT NULL,result TEXT NOT NULL,
        created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_ack(
        operation_id TEXT PRIMARY KEY REFERENCES operations(id),
        digest TEXT NOT NULL, acknowledged_at TEXT NOT NULL
      );
    `);
  }
  close(){this.db.close();}
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {const result=fn(); this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  get(kind,id){return record(this.db.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(kind,id));}
  list(kind){return this.db.prepare('SELECT body FROM records WHERE kind=? ORDER BY id').all(kind).map(record);}
  put(kind,row){this.db.prepare('INSERT INTO records(kind,id,body) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body').run(kind,row.id,JSON.stringify(row));}
  // Initial data can only be installed once. Pilot credentials and rooms are
  // deliberately separate from production; no auth passwords are imported.
  bootstrap({rooms,advancePercent=40}) {
    if(!Array.isArray(rooms)||!rooms.length||!integer(advancePercent)||advancePercent>100) throw Error('Invalid initial data');
    this.tx(()=>{
      if(this.db.prepare("SELECT value FROM meta WHERE key='initialised'").get()) throw Error('Already initialised');
      for(const room of rooms) {
        if(!room.id||!room.number||!integer(room.price)||!integer(room.capacity,1)||!['available','occupied','cleaning','maintenance'].includes(room.status)) throw Error('Invalid room');
        this.put('rooms',room);
      }
      this.db.prepare("INSERT INTO meta VALUES('initialised',?)").run(now());
      this.db.prepare("INSERT INTO meta VALUES('advance_percent',?)").run(String(advancePercent));
    });
  }
  // Only a trusted local administrator running the bootstrap process may call
  // this method. Do not expose enrollment as an unauthenticated HTTP endpoint.
  enroll({id=randomUUID(),username,name,role,password}){
    if(!Object.hasOwn(permissions,role)||typeof password!=='string'||password.length<12||password.length>256) throw Error('Invalid role or password');
    const salt=randomBytes(16).toString('hex');
    this.db.prepare('INSERT INTO staff(id,username,name,role,salt,secret) VALUES(?,?,?,?,?,?)').run(id,
      safeText(username,80,true).toLowerCase(),safeText(name,120,true),role,salt,passHash(password,salt).toString('hex'));
    return id;
  }
  login(username,password){
    if(typeof username!=='string'||typeof password!=='string'||password.length>256) throw Error('Invalid login');
    const staff=this.db.prepare('SELECT * FROM staff WHERE username=? AND active=1').get(username.trim().toLowerCase());
    const actual=passHash(password,staff?.salt??'00000000000000000000000000000000');
    const expected=Buffer.from(staff?.secret??'0'.repeat(64),'hex');
    if(!timingSafeEqual(actual,expected)||!staff) throw Error('Invalid login');
    const token=randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    this.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(token),staff.id,Date.now()+8*3600_000);
    return token;
  }
  logout(token){if(typeof token==='string') this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token));}
  staff(token,perm){
    if(typeof token!=='string'||token.length>128) throw Error('Authentication required');
    const actor=this.db.prepare('SELECT staff.id,staff.name,staff.role FROM sessions JOIN staff ON staff.id=sessions.staff_id WHERE token_hash=? AND expires>? AND active=1').get(hash(token),Date.now());
    if(!actor) throw Error('Authentication required');
    if(perm&&!permissions[actor.role]?.includes('*')&&!permissions[actor.role]?.includes(perm)) throw Error('Permission denied');
    return actor;
  }
  desk(token){
    const actor=this.staff(token,'desk');
    // Housekeeping has no need to see guest identity or payment details.
    return {actor,rooms:this.list('rooms'),reservations:actor.role==='housekeeping'?[]:
      this.list('reservations').map(({id_card_number,...r})=>r)};
  }
  receipt(token,id){
    this.staff(token,'payments');
    const payment=this.get('payments',id);
    if(!payment) throw Error('Receipt not found');
    const reservation=this.get('reservations',payment.reservation_id);
    if(!reservation) throw Error('Booking unavailable');
    const {id_card_number,...safe}=reservation;
    return {payment,reservation:safe};
  }
  snapshot(token){
    this.staff(token,'reports');
    return this.snapshotInternal();
  }
  snapshotInternal(){return Object.fromEntries(['rooms','reservations','payments'].map(k=>[k,this.list(k)]));}
  pending(token){
    this.staff(token,'reports');
    return this.db.prepare('SELECT seq,id,actor,action,created_at FROM operations WHERE id NOT IN (SELECT operation_id FROM sync_ack) ORDER BY seq').all();
  }
  async backupTo(token,path){
    this.staff(token,'reports');
    if(typeof path!=='string'||!path||path===':memory:') throw Error('Invalid backup path');
    mkdirSync(dirname(path),{recursive:true});
    // Refuse to overwrite a previous backup. File permissions on Windows must
    // also be set by the installer using NTFS ACLs and disk encryption.
    closeSync(openSync(path,'wx',0o600));
    try {
      await backup(this.db,path);
      const copy=new DatabaseSync(path,{readOnly:true});
      try {
        if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok') throw Error('Backup integrity failed');
      } finally {copy.close();}
    } catch(err){unlinkSync(path);throw err;}
    return path;
  }
  // All writes and their durable outbox record share one transaction. Request
  // IDs are caller-generated UUIDs, allowing safe retry after a lost response.
  execute(token,requestId,action,input){
    const perm={book:'reservations',cash:'payments',checkin:'checkin',checkout:'checkin',room:'rooms',cancel:'cancel'}[action];
    if(!perm||!/^[-a-f0-9]{36}$/i.test(requestId)||!input||typeof input!=='object'||Array.isArray(input)) throw Error('Invalid operation');
    const actor=this.staff(token,perm);
    const request=JSON.stringify(input);
    return this.tx(()=>{
      const prior=this.db.prepare('SELECT * FROM operations WHERE id=?').get(requestId);
      if(prior) {
        if(prior.actor!==actor.id||prior.action!==action||prior.request!==request) throw Error('Request ID already used');
        return JSON.parse(prior.result);
      }
      const changes=[];
      const write=(kind,row)=>{
        changes.push({table:kind,id:row.id,before:this.get(kind,row.id),after:row});
        this.put(kind,row);
      };
      const history=(r,what)=>[...(r.history??[]),{at:now(),what,by:actor.name}];
      const reservation=()=>{
        const r=this.get('reservations',input.id);
        if(!r||terminal.has(r.status)) throw Error('Booking unavailable');
        return r;
      };
      const assertRoomFree=r=>{
        if(this.list('reservations').some(other=>overlap(r,other))) throw Error('Room already booked for these dates');
      };
      let result;
      if(action==='book'){
        const room=this.get('rooms',input.roomId);
        const nights=(dateNumber(input.checkOut)-dateNumber(input.checkIn))/86400000;
        if(!room||!room.active||['cleaning','maintenance'].includes(room.status)||!integer(nights,1)||!integer(input.guests,1)||input.guests>room.capacity) throw Error('Invalid booking');
        const guest=safeText(input.guestName,180,true),phone=safeText(input.guestPhone,40,true);
        if(phone.replace(/\D/g,'').length<8) throw Error('Invalid phone number');
        const rate=input.roomRate??room.price,total=rate*nights;
        if(!integer(rate)||!integer(total,1)) throw Error('Invalid room rate');
        const percent=Number(this.db.prepare("SELECT value FROM meta WHERE key='advance_percent'").get()?.value);
        if(!integer(percent)||percent>100) throw Error('Database not initialised');
        const letters='ABCDEFGHJKLMNPQRSTUVWXYZ';
        let code;
        do {code='KTN-'+letters[randomInt(letters.length)]+letters[randomInt(letters.length)]+randomInt(1000,10000);}
        while(this.list('reservations').some(r=>r.code===code));
        const id=randomUUID();
        const r={id,code,source:'walk-in',guest_name:guest,guest_phone:phone,guest_email:'',
          room_id:room.id,room_label:room.number,room_name:room.name??'',room_price:rate,
          check_in:input.checkIn,check_out:input.checkOut,nights,guests:input.guests,arrival:'afternoon',note:'',
          id_card_type:'',id_card_number:'',checked_in_at:null,checked_in_by:'',checked_out_at:null,confirmation_sent_at:null,food:[],food_total:0,room_total:total,total,
          advance_percent:percent,advance_due:Math.round(total*percent/100),paid:0,status:'held',
          payment_status:'unpaid',momo_ref:'',hold_until:null,created_at:now(),updated_at:now(),
          history:[{at:now(),by:actor.name,what:'Offline walk-in reservation created'}]};
        assertRoomFree(r);
        write('reservations',r);result=r;
      } else if(action==='cash'){
        const r=reservation(),amount=input.amount;
        if(!integer(amount,1)||amount>r.total-r.paid) throw Error('Invalid payment amount');
        assertRoomFree(r);
        const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Douala',year:'2-digit',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));
        let receipt_no;
        do {receipt_no='KH'+parts.year+parts.month+parts.day+'-'+randomInt(1000,10000);}
        while(this.list('payments').some(p=>p.receipt_no===receipt_no));
        const payment={id:randomUUID(),reservation_id:r.id,receipt_no,amount,method:'Cash',reference:'',taken_by:actor.id,taken_by_name:actor.name,created_at:now()};
        const paid=r.paid+amount,confirmed=paid>=r.advance_due;
        write('payments',payment);
        write('reservations',{...r,paid,status:r.status==='held'&&confirmed?'confirmed':r.status,
          payment_status:paid===r.total?'settled':confirmed?'confirmed':'part',updated_at:now(),
          history:history(r,'Offline cash payment: '+amount+' FCFA')});
        result=payment;
      } else if(action==='checkin'){
        const r=reservation();
        if(r.status!=='confirmed') throw Error('Booking must be confirmed');
        assertRoomFree(r);
        const room=this.get('rooms',r.room_id);
        if(!room||room.status!=='available') throw Error('Room not ready');
        if(this.list('reservations').some(x=>x.id!==r.id&&x.room_id===r.room_id&&x.status==='checked_in')) throw Error('Room occupied');
        result={...r,status:'checked_in',id_card_type:safeText(input.idType??'National ID card',60,true),
          id_card_number:safeText(input.idNumber,100,true),checked_in_at:now(),checked_in_by:actor.name,updated_at:now(),history:history(r,'Offline check-in')};
        write('reservations',result);write('rooms',{...room,status:'occupied'});
      } else if(action==='checkout'){
        const r=reservation();
        if(r.status!=='checked_in'||r.paid!==r.total) throw Error('Check-out requires settled in-house booking');
        const room=this.get('rooms',r.room_id);
        result={...r,status:'checked_out',checked_out_at:now(),updated_at:now(),history:history(r,'Offline check-out')};
        write('reservations',result); if(room)write('rooms',{...room,status:'cleaning'});
      } else if(action==='room'){
        const room=this.get('rooms',input.id);
        if(!room||!['available','cleaning','maintenance'].includes(input.status)||room.status==='occupied'||
          this.list('reservations').some(r=>r.room_id===room.id&&r.status==='checked_in')) throw Error('Invalid room status change');
        result={...room,status:input.status};write('rooms',result);
      } else {
        const r=reservation();
        if(!['held','confirmed'].includes(r.status)||r.paid>0) throw Error('Paid or in-house cancellation needs manager reconciliation');
        result={...r,status:'cancelled',updated_at:now(),history:history(r,'Offline cancellation')};write('reservations',result);
      }
      this.db.prepare('INSERT INTO operations(id,actor,action,request,changes,result,created_at) VALUES(?,?,?,?,?,?,?)').run(requestId,actor.id,action,request,JSON.stringify(changes),JSON.stringify(result),now());
      return result;
    });
  }
}
