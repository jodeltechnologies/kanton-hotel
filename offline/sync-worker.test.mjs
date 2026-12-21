import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {LocalStore} from './local-store.mjs';
import {syncPending,nextOperation} from './sync-worker.mjs';
import {createStagingReplica} from './staging-replica.mjs';
const room={id:randomUUID(),number:'101',name:'Standard',active:true,status:'available',price:12000,capacity:2};
const input={roomId:room.id,checkIn:'2026-12-21',checkOut:'2026-12-22',guestName:'Test Guest',guestPhone:'600000000',guests:1};
function setup(){
  const local=new LocalStore(':memory:'),cloud=new LocalStore(':memory:');
  for(const db of [local,cloud])db.bootstrap({rooms:[room]});
  const actor=local.enroll({username:'desk',name:'Test Manager',role:'manager',password:'test-password-2026'});
  const token=local.login('desk','test-password-2026');
  const remote=createStagingReplica(cloud,{[actor]:'manager'});
  const op=(action,input)=>local.execute(token,randomUUID(),action,input);
  return {local,cloud,token,remote,op,close(){local.close();cloud.close();}};
}
test('entire local booking and payment stream reaches staging replica in order',async()=>{
  const s=setup();try{
    const r=s.op('book',input),payment=s.op('cash',{id:r.id,amount:12000});
    s.op('checkin',{id:r.id,idNumber:'TEST'});
    s.op('checkout',{id:r.id});
    assert.equal(s.local.pending(s.token).length,4);
    assert.deepEqual(await syncPending(s.local,s.remote),{status:'idle',committed:4});
    assert.deepEqual(s.cloud.get('payments',payment.id),payment);
    assert.deepEqual(s.local.snapshotInternal(),s.cloud.snapshotInternal());
    assert.equal(s.local.pending(s.token).length,0);
    assert.equal(s.local.db.prepare('SELECT count(*) AS n FROM operations').get().n,4);
  }finally{s.close();}
});
test('network outage and lost commit response retry without duplicate receipt',async()=>{
  const s=setup();try{
    const r=s.op('book',input);
    await syncPending(s.local,s.remote);
    const p=s.op('cash',{id:r.id,amount:12000});
    assert.equal((await syncPending(s.local,async()=>{throw Error('offline')})).status,'unreachable');
    assert.equal(s.cloud.list('payments').length,0);
    const lost=await syncPending(s.local,async envelope=>{await s.remote(envelope);throw Error('response lost')});
    assert.equal(lost.status,'unreachable');
    assert.equal(s.local.pending(s.token).length,1);
    assert.equal(s.cloud.list('payments').length,1);
    assert.equal((await syncPending(s.local,s.remote)).committed,1);
    assert.equal(s.cloud.get('payments',p.id).amount,12000);
    assert.equal(s.local.pending(s.token).length,0);
  }finally{s.close();}
});
test('concurrent cloud record edit blocks payment atomically and preserves pending entry',async()=>{
  const s=setup();try{
    const r=s.op('book',input);
    await syncPending(s.local,s.remote);
    s.op('cash',{id:r.id,amount:5000});
    s.cloud.put('reservations',{...r,note:'Cloud edit'});
    const result=await syncPending(s.local,s.remote);
    assert.equal(result.status,'conflict');assert.equal(result.reason,'record-changed-in-cloud');
    assert.equal(s.cloud.get('reservations',r.id).note,'Cloud edit');
    assert.equal(s.cloud.list('payments').length,0);
    assert.equal(s.local.pending(s.token).length,1);
  }finally{s.close();}
});
test('a false acknowledgement does not remove pending operation',async()=>{
  const s=setup();try{
    s.op('book',input);
    const result=await syncPending(s.local,async()=>({status:'committed',operationId:'wrong',digest:'wrong'}));
    assert.equal(result.status,'unverified');
    assert.equal(s.local.pending(s.token).length,1);
  }finally{s.close();}
});
test('remote authorisation denies unknown actor',async()=>{
  const s=setup();try{
    s.op('book',input);
    const result=await syncPending(s.local,createStagingReplica(s.cloud,{}));
    assert.equal(result.status,'conflict');assert.equal(result.reason,'actor-not-authorised');
    assert.equal(s.cloud.list('reservations').length,0);
  }finally{s.close();}
});
test('same operation ID with tampered data is rejected',async()=>{
  const s=setup();try{
    s.op('book',input);
    const envelope=nextOperation(s.local);
    const first=await s.remote(envelope);
    assert.equal(first.status,'committed');
    envelope.operation.changes[0].after.total=1;
    const response=await s.remote(envelope);
    assert.equal(response.status,'conflict');
  }finally{s.close();}
});
