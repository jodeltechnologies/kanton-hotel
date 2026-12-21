import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStore } from './local-store.mjs';
const room={id:randomUUID(),number:'101',name:'Standard',active:true,status:'available',price:12000,capacity:2};
const pw='test-only-password-123';
function init(path=':memory:'){
  const db=new LocalStore(path);
  db.bootstrap({rooms:[room]});
  db.enroll({username:'desk',name:'Test manager',role:'manager',password:pw});
  return {db,token:db.login('desk',pw)};
}
const bookInput={roomId:room.id,checkIn:'2026-12-21',checkOut:'2026-12-22',guestName:'Synthetic Guest',guestPhone:'600000000',guests:1};
const op=(db,token,action,input)=>db.execute(token,randomUUID(),action,input);
test('offline booking, partial cash, full cash, check-in, checkout, and room clean',()=>{
  const {db,token}=init();
  try{
    const r=op(db,token,'book',bookInput);
    const p=op(db,token,'cash',{id:r.id,amount:5000});
    assert.match(p.receipt_no,/^KH\d{6}-\d{4}$/);
    assert.equal(db.get('reservations',r.id).status,'confirmed');
    op(db,token,'cash',{id:r.id,amount:7000});
    assert.equal(db.get('reservations',r.id).paid,12000);
    op(db,token,'checkin',{id:r.id,idNumber:'SYNTHETIC'});
    assert.equal(db.get('rooms',room.id).status,'occupied');
    op(db,token,'checkout',{id:r.id});
    assert.equal(db.get('rooms',room.id).status,'cleaning');
    op(db,token,'room',{id:room.id,status:'available'});
    assert.equal(db.pending(token).length,6);
    assert.equal(db.snapshot(token).payments.length,2);
  }finally{db.close();}
});
test('retry after reboot retains records, same request produces same receipt',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kanton-test-')),file=join(dir,'local.sqlite');
  let {db,token}=init(file);
  try{
    const r=op(db,token,'book',bookInput),key=randomUUID(),input={id:r.id,amount:5000};
    const p=db.execute(token,key,'cash',input);
    db.close();db=new LocalStore(file);token=db.login('desk',pw);
    assert.deepEqual(db.execute(token,key,'cash',input),p);
    assert.equal(db.snapshot(token).payments.length,1);
    assert.equal(db.pending(token).length,2);
    assert.throws(()=>db.execute(token,key,'cash',{id:r.id,amount:100}),/already used/);
    assert.throws(()=>db.bootstrap({rooms:[room]}),/Already initialised/);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test('overpayment rolls back without outbox entry',()=>{
  const {db,token}=init();try{
    const r=op(db,token,'book',bookInput);
    assert.throws(()=>op(db,token,'cash',{id:r.id,amount:13000}),/Invalid payment/);
    assert.equal(db.snapshot(token).payments.length,0);
    assert.equal(db.pending(token).length,1);
  }finally{db.close();}
});
test('overlapping held bookings cannot both be confirmed with payments',()=>{
  const {db,token}=init();try{
    const a=op(db,token,'book',bookInput),b=op(db,token,'book',bookInput);
    op(db,token,'cash',{id:a.id,amount:5000});
    assert.throws(()=>op(db,token,'cash',{id:b.id,amount:5000}),/already booked/);
    assert.equal(db.get('reservations',b.id).paid,0);
  }finally{db.close();}
});
test('wrong credentials, role restriction and logout',()=>{
  const {db,token}=init();try{
    assert.throws(()=>db.login('desk','wrong'),/Invalid login/);
    db.enroll({username:'cleaner',name:'Test cleaner',role:'housekeeping',password:pw});
    const cleaner=db.login('cleaner',pw);
    assert.throws(()=>op(db,cleaner,'book',bookInput),/Permission denied/);
    assert.throws(()=>db.snapshot(cleaner),/Permission denied/);
    db.logout(token);
    assert.throws(()=>db.pending(token),/Authentication required/);
  }finally{db.close();}
});
test('invalid dates and unsettled checkout fail safely',()=>{
  const {db,token}=init();try{
    assert.throws(()=>op(db,token,'book',{...bookInput,checkIn:'2026-02-30'}),/Invalid date/);
    const r=op(db,token,'book',bookInput);
    op(db,token,'cash',{id:r.id,amount:5000});
    op(db,token,'checkin',{id:r.id,idNumber:'TEST'});
    assert.throws(()=>op(db,token,'checkout',{id:r.id}),/settled/);
    assert.equal(db.get('reservations',r.id).status,'checked_in');
  }finally{db.close();}
});
test('consistent backup opens with pending operations, refuses overwrite',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'kanton-test-')),file=join(dir,'main.sqlite'),target=join(dir,'backup.sqlite');
  const {db,token}=init(file);
  try{
    const r=op(db,token,'book',bookInput);
    await db.backupTo(token,target);
    const copy=new LocalStore(target);
    try{
      assert.deepEqual(copy.get('reservations',r.id),r);
      assert.equal(copy.pending(copy.login('desk',pw)).length,1);
    }finally{copy.close();}
    await assert.rejects(db.backupTo(token,target),/EEXIST/);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
