// Deliberately local stand-in for a cloud database. Never configure this as a
// production endpoint. It tests transactional compare-and-swap and retries.
import { digestOperation } from './sync-worker.mjs';
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?
  Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const occupied=r=>['confirmed','checked_in'].includes(r.status);
const tables=new Set(['rooms','reservations','payments']);
const actionPerm={book:'reservations',cash:'payments',checkin:'checkin',checkout:'checkin',room:'rooms',cancel:'cancel'};
const perms={owner:['*'],manager:['reservations','payments','checkin','rooms','cancel'],
  receptionist:['reservations','payments','checkin','rooms'],cashier:['reservations','payments'],housekeeping:['rooms']};
const shape={
  book:['reservations'],cash:['payments','reservations'],checkin:['reservations','rooms'],
  checkout:['reservations','rooms'],room:['rooms'],cancel:['reservations']
};
const fail=reason=>{throw Error(reason)};
export function createStagingReplica(store,actors){
  store.db.exec('CREATE TABLE IF NOT EXISTS replica_commits(id TEXT PRIMARY KEY,digest TEXT NOT NULL)');
  return async function receive(envelope){
    const op=envelope?.operation,digest=envelope?.digest;
    if(!op||typeof op.id!=='string'||digestOperation(op)!==digest)return {status:'conflict',reason:'invalid-envelope'};
    try{
      return store.tx(()=>{
        const prior=store.db.prepare('SELECT digest FROM replica_commits WHERE id=?').get(op.id);
        if(prior){
          if(prior.digest!==digest)fail('operation-id-collision');
          return {status:'committed',operationId:op.id,digest};
        }
        const role=actors[op.actor],permission=actionPerm[op.action];
        if(!permission||!Object.hasOwn(perms,role)||(!perms[role].includes('*')&&!perms[role].includes(permission)))fail('actor-not-authorised');
        if(!Array.isArray(op.changes)||!equal(op.changes.map(c=>c.table),shape[op.action]))fail('invalid-operation-shape');
        for(const c of op.changes){
          if(!tables.has(c.table)||!c.after||c.id!==c.after.id||!equal(c.before,store.get(c.table,c.id)))fail('record-changed-in-cloud');
          if(c.table==='payments'&&(c.before!==null||c.after.method!=='Cash'||c.after.taken_by!==op.actor||
            !Number.isSafeInteger(c.after.amount)||c.after.amount<=0))fail('invalid-payment');
          if(c.table==='reservations'&&(!Number.isSafeInteger(c.after.total)||c.after.total<=0||
             !Number.isSafeInteger(c.after.paid)||c.after.paid<0||c.after.paid>c.after.total))fail('invalid-reservation');
          store.put(c.table,c.after);
        }
        const reservations=store.list('reservations'),payments=store.list('payments');
        for(const payment of payments)if(!reservations.some(r=>r.id===payment.reservation_id))fail('orphan-payment');
        for(const r of reservations){
          const total=payments.filter(p=>p.reservation_id===r.id).reduce((s,p)=>s+p.amount,0);
          if(total!==r.paid)fail('payment-ledger-mismatch');
          if(occupied(r)&&reservations.some(x=>x.id!==r.id&&x.room_id===r.room_id&&occupied(x)&&r.check_in<x.check_out&&r.check_out>x.check_in))
            fail('room-overlap');
        }
        store.db.prepare('INSERT INTO replica_commits VALUES(?,?)').run(op.id,digest);
        return {status:'committed',operationId:op.id,digest};
      });
    }catch(err){return {status:'conflict',reason:err.code?.startsWith('SQLITE')?'unique-record-conflict':err.message};}
  };
}
