// Staging transport contract: a successful response means the whole operation
// was durably committed by the receiving database, not merely queued.
import { createHash } from 'node:crypto';
export function digestOperation(op){
  return createHash('sha256').update(JSON.stringify(op)).digest('hex');
}
function decode(row){
  return {id:row.id,actor:row.actor,action:row.action,request:JSON.parse(row.request),
    changes:JSON.parse(row.changes),created_at:row.created_at};
}
export function nextOperation(store){
  const row=store.db.prepare('SELECT * FROM operations WHERE id NOT IN (SELECT operation_id FROM sync_ack) ORDER BY seq LIMIT 1').get();
  if(!row)return null;
  const operation=decode(row);
  return {operation,digest:digestOperation(operation)};
}
function acknowledge(store,envelope,response){
  if(response?.status!=='committed'||response.operationId!==envelope.operation.id||response.digest!==envelope.digest)
    throw Error('Remote commit could not be verified');
  store.tx(()=>{
    const row=store.db.prepare('SELECT * FROM operations WHERE id=?').get(envelope.operation.id);
    if(!row||digestOperation(decode(row))!==envelope.digest)throw Error('Local operation changed');
    store.db.prepare('INSERT INTO sync_ack VALUES(?,?,?) ON CONFLICT(operation_id) DO NOTHING')
      .run(envelope.operation.id,envelope.digest,new Date().toISOString());
  });
}
// One worker per installation. The log remains intact; only a verified ack
// removes an item from the pending list. Transport failures are retryable.
// A conflict deliberately stops later dependent operations.
export async function syncPending(store,transport,{limit=100}={}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw Error('Invalid limit');
  let committed=0;
  for(let i=0;i<limit;i++){
    const envelope=nextOperation(store);
    if(!envelope)return {status:'idle',committed};
    let receipt;
    try {receipt=await transport(envelope);}
    catch {return {status:'unreachable',committed,pendingOperation:envelope.operation.id};}
    if(receipt?.status==='conflict')return {status:'conflict',committed,pendingOperation:envelope.operation.id,reason:receipt.reason};
    try {acknowledge(store,envelope,receipt);}
    catch {return {status:'unverified',committed,pendingOperation:envelope.operation.id};}
    committed++;
  }
  return {status:'limit',committed};
}
