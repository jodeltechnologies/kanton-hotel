// Pull canonical room/reservation/payment data only when the durable outbox is
// empty. An operation created while the HTTP snapshot is in flight blocks pull.
const kinds=['rooms','reservations','payments'];
const id=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function snapshotMarker(store){
 return store.db.prepare('select coalesce(max(seq),0) as seq, sum(case when a.operation_id is null then 1 else 0 end) as pending from operations o left join sync_ack a on o.id=a.operation_id').get();
}
export function applyCanonicalSnapshot(store,snapshot,marker){
 if(!snapshot||!id.test(snapshot.actor?.id??'')||!['owner','manager'].includes(snapshot.actor.role)||
   !Number.isInteger(snapshot.advancePercent)||snapshot.advancePercent<0||snapshot.advancePercent>100||
   !snapshot.hotel||!kinds.every(k=>Array.isArray(snapshot[k])&&snapshot[k].every(r=>r&&id.test(r.id??''))))throw Error('Invalid canonical snapshot');
 for(const k of kinds)if(new Set(snapshot[k].map(r=>r.id)).size!==snapshot[k].length)throw Error('Duplicate snapshot ID');
 return store.tx(()=>{
   const current=snapshotMarker(store);
   if(current.pending>0||current.seq!==marker.seq)return {status:'busy'};
   const actor=store.db.prepare("SELECT id,role,active FROM staff WHERE id=?").get(snapshot.actor.id);
   if(actor&&(!actor.active||actor.role!==snapshot.actor.role))throw Error('Staff permission changed; re-enrollment required');
   const pinned=store.db.prepare("SELECT value FROM meta WHERE key='canonical_actor'").get()?.value;
   if(pinned&&pinned!==snapshot.actor.id)throw Error('Device actor changed');
   for(const k of kinds){
    store.db.prepare('DELETE FROM records WHERE kind=?').run(k);
    for(const r of snapshot[k])store.put(k,r);
   }
   const meta=store.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
   meta.run('canonical_actor',snapshot.actor.id);
   meta.run('advance_percent',String(snapshot.advancePercent));
   meta.run('initialised',new Date().toISOString());
   meta.run('hotel',JSON.stringify(snapshot.hotel));
   meta.run('canonical_expires_at',snapshot.expiresAt??'');
   return {status:'pulled',rooms:snapshot.rooms.length,reservations:snapshot.reservations.length,payments:snapshot.payments.length};
 });
}
export async function pullCanonical(store,fetchSnapshot){
 const marker=snapshotMarker(store);
 if(marker.pending>0)return {status:'busy'};
 return applyCanonicalSnapshot(store,await fetchSnapshot(),marker);
}
