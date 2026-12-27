import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {LocalStore} from './local-store.mjs';import {pullCanonical,snapshotMarker,applyCanonicalSnapshot} from './production-pull.mjs';
const actor={id:randomUUID(),username:'test',name:'Test Manager',role:'manager'};
const room={id:randomUUID(),number:'101',name:'Standard',active:true,status:'available',price:12000,capacity:2};
const snap={actor,advancePercent:40,hotel:{name:'Test Hotel'},rooms:[room],reservations:[],payments:[]};
test('fresh snapshot populates local database and preserves pinned actor',async()=>{const db=new LocalStore(':memory:');try{
 assert.equal((await pullCanonical(db,async()=>snap)).status,'pulled');assert.equal(db.get('rooms',room.id).price,12000);
 assert.equal((await pullCanonical(db,async()=>({...snap,rooms:[{...room,price:14000}]}))).status,'pulled');
 assert.equal(db.get('rooms',room.id).price,14000);
 await assert.rejects(pullCanonical(db,async()=>({...snap,actor:{...actor,id:randomUUID()}})),/Device actor changed/);
}finally{db.close()}});
test('unsafe snapshot never replaces queued local work',async()=>{const db=new LocalStore(':memory:');try{
 await pullCanonical(db,async()=>snap);db.enroll({...actor,password:'test-password-1234'});const token=db.login('test','test-password-1234');
 const marker=snapshotMarker(db);
 const r=db.execute(token,randomUUID(),'book',{roomId:room.id,checkIn:'2026-12-27',checkOut:'2026-12-28',guestName:'Test',guestPhone:'600000000',guests:1});
 assert.equal(applyCanonicalSnapshot(db,snap,marker).status,'busy');assert.ok(db.get('reservations',r.id));
 assert.equal((await pullCanonical(db,async()=>{throw Error('must not request snapshot')})).status,'busy');
}finally{db.close()}});
