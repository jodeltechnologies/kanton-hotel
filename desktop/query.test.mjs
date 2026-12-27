import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopStore } from './store.mjs';
import { localClient, runLocalCommand } from './query.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const actor={id:'owner',role:'owner',active:true};
function snapshot(){return {settings:[{id:1,advance_percent:40,hold_hours:6,strike_limit:2}],staff:[actor],rooms:[{id:'r1',name:'Test room',number:'101',category:'standard',price:20000,capacity:2,floor:1,status:'available',active:true},{id:'r2',name:'Test room 2',number:'102',category:'standard',price:25000,capacity:2,floor:1,status:'available',active:true}],menu_items:[],reservations:[],payments:[],blacklist:[]}}
const booking={code:'TEST-X1',source:'walk-in',guest_name:'Synthetic guest',guest_phone:'600000000',room_id:'r1',room_label:'101',room_price:20000,check_in:'2027-01-01',check_out:'2027-01-02',nights:1,room_total:20000,total:20000,advance_due:8000};
test('local query adapter preserves booking, payment, receipt join, check-in/out, restart, and ordered changes',async()=>{
 const folder=mkdtempSync(join(tmpdir(),'kanton-query-')),path=join(folder,'db.sqlite');let s=new DesktopStore(path);
 try{
 s.installSnapshot(snapshot(),0);let sb=localClient(s);
 await assert.rejects(async()=>await sb.from('reservations').insert(booking),/verified local command/);
 const created=await runLocalCommand(s,actor,'createBooking',async()=>await sb.from('reservations').insert(booking).select('*').single());
 const r=created.data;assert.equal(r.status,'held');
 assert.equal((await sb.from('reservations').select('id',{count:'exact',head:true})).count,1);
 await runLocalCommand(s,actor,'takePayment',async()=>await sb.from('payments').insert({reservation_id:r.id,receipt_no:'TEST-RECEIPT',amount:20000,method:'Cash',taken_by:actor.id}));
 assert.equal(s.get('reservations',r.id).paid,20000);
 assert.equal(s.get('reservations',r.id).status,'confirmed');
 assert.equal((await sb.from('payments').select('*, reservations(code, guest_name)').single()).data.reservations.guest_name,'Synthetic guest');
 const overlap=await runLocalCommand(s,actor,'createBooking',()=>sb.from('reservations').insert({...booking,code:'TEST-X2'}).select('*').single());
 // Unpaid holds match original web rules. Payment must not confirm a second booking.
 await assert.rejects(()=>runLocalCommand(s,actor,'takePayment',()=>sb.from('payments').insert({reservation_id:overlap.data.id,receipt_no:'TEST-RECEIPT2',amount:20000})),/already reserved/);
 assert.equal(s.list('payments').length,1);
 await runLocalCommand(s,actor,'checkIn',async()=>{await sb.from('reservations').update({status:'checked_in',id_card_number:'SYNTHETIC-ID'}).eq('id',r.id);await sb.from('rooms').update({status:'occupied'}).eq('id','r1');});
 await runLocalCommand(s,actor,'moveRoom',async()=>{await sb.from('reservations').update({room_id:'r2',room_label:'102',room_price:25000,room_total:25000,total:25000,advance_due:10000}).eq('id',r.id);await sb.from('rooms').update({status:'cleaning'}).eq('id','r1');await sb.from('rooms').update({status:'occupied'}).eq('id','r2');});
 await runLocalCommand(s,actor,'checkOut',async()=>{await sb.from('reservations').update({status:'checked_out'}).eq('id',r.id);await sb.from('rooms').update({status:'cleaning'}).eq('id','r2');});
 s.close();s=new DesktopStore(path);sb=localClient(s);
 assert.equal(s.get('reservations',r.id).status,'checked_out');assert.equal(s.get('rooms','r2').status,'cleaning');
 assert.equal(s.pending().length,6); assert.equal(s.list('payments').length,1);
 }finally{s.close();rmSync(folder,{recursive:true,force:true})}
});
test('failed action rolls back every write, including Next redirect',async()=>{
 const s=new DesktopStore(':memory:');try{s.installSnapshot(snapshot(),0);const sb=localClient(s);
 const error=Object.assign(Error('failure redirect'),{digest:'NEXT_REDIRECT;push;/desk?paymentError=1;303;'});
 await assert.rejects(()=>runLocalCommand(s,actor,'createBooking',async()=>{await sb.from('reservations').insert(booking);throw error;}),/failure redirect/);
 assert.equal(s.pending().length,0);assert.equal(s.list('reservations').length,0);
 const success=Object.assign(Error('ok redirect'),{digest:'NEXT_REDIRECT;push;/desk/booking/TEST-X1;303;'});
 await assert.rejects(()=>runLocalCommand(s,actor,'createBooking',async()=>{await sb.from('reservations').insert(booking);throw success;}),/ok redirect/);
 assert.equal(s.pending().length,1);assert.equal(s.list('reservations').length,1);
 }finally{s.close()}
});
