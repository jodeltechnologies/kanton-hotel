import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DesktopStore} from './store.mjs';
const snapshot=()=>({settings:[{id:1,hotel_name:'Synthetic Kanton'}],staff:[{id:'owner-1',role:'owner',active:true},{id:'hk-1',role:'housekeeping',active:true}],rooms:[{id:'room-1',number:'101',status:'available'}],menu_items:[],reservations:[],payments:[],blacklist:[]});
const booking={id:'booking-1',code:'SYNTHETIC',paid:0,total:15000};
const cmd={id:'op-1',actor:{id:'owner-1'},action:'createBooking',changes:[{table:'reservations',rowId:booking.id,before:null,after:booking}]};
test('complete snapshot, offline work survives closing and reopening, valid ack then pull',()=>{
 const dir=mkdtempSync(join(tmpdir(),'kanton-parity-'));const path=join(dir,'replica.sqlite');
 try{
  let store=new DesktopStore(path);assert.equal(store.installSnapshot(snapshot(),0).status,'applied');
  const generation=store.generation();const saved=store.commit(cmd);assert.equal(saved.status,'saved');
  assert.equal(store.installSnapshot(snapshot(),generation).status,'busy');store.close();
  store=new DesktopStore(path);assert.equal(store.get('reservations',booking.id).code,'SYNTHETIC');
  assert.equal(store.pending().length,1);assert.equal(store.commit(cmd).status,'already-saved');
  assert.throws(()=>store.acknowledge({id:'op-1',digest:'wrong'}),/Invalid/);
  store.acknowledge({id:'op-1',digest:saved.digest});
  const fresh=snapshot();fresh.reservations.push(booking);
  assert.equal(store.installSnapshot(fresh,store.generation()).status,'applied');store.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('payment and booking change are atomic; conflict rolls both back',()=>{
 const store=new DesktopStore(':memory:');try{
  store.installSnapshot(snapshot(),0);store.commit(cmd);
  const payment={id:'payment-1',reservation_id:booking.id,amount:15000,receipt_no:'SYN-1'};
  const pay={id:'op-2',actor:{id:'owner-1'},action:'takePayment',changes:[{table:'payments',rowId:payment.id,before:null,after:payment},{table:'reservations',rowId:booking.id,before:{...booking,paid:1},after:{...booking,paid:15000}}]};
  assert.throws(()=>store.commit(pay),/Replica changed/);assert.equal(store.get('payments',payment.id),null);
  pay.changes[1].before=booking;store.commit(pay);assert.equal(store.get('reservations',booking.id).paid,15000);assert.equal(store.pending().length,2);
  assert.throws(()=>store.acknowledge({id:'op-2',digest:store.pending()[1].digest}),/out-of-order/);
 }finally{store.close();}
});
test('staff permissions and private data, incomplete snapshot and deleted paid record are refused',()=>{
 const s=new DesktopStore(':memory:');try{
  assert.throws(()=>s.installSnapshot({...snapshot(),settings:[{id:1,kiosk_pin:'secret'}]},0),/Secret/);
  assert.throws(()=>s.installSnapshot({rooms:[]},0),/Incomplete/);
  s.installSnapshot(snapshot(),0);
  assert.throws(()=>s.commit({...cmd,actor:{id:'hk-1'}}),/Permission denied/);
  s.commit(cmd);
  assert.throws(()=>s.commit({id:'x',actor:{id:'owner-1'},action:'cancelBooking',changes:[{table:'reservations',rowId:booking.id,before:booking,after:null}]}),/Destructive/);
  assert.equal(s.get('reservations',booking.id).code,'SYNTHETIC');
 }finally{s.close();}
});
