import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {LocalStore} from './local-store.mjs';
import {createLocalServer} from './local-server.mjs';
test('loopback API authenticates, receives operations, serves receipt, rejects cross-origin requests',async()=>{
  const db=new LocalStore(':memory:'),roomId=randomUUID();
  db.bootstrap({rooms:[{id:roomId,number:'101',active:true,status:'available',price:10000,capacity:2}]});
  db.enroll({username:'test',name:'Synthetic Staff',role:'receptionist',password:'synthetic-pass-123'});
  const server=createLocalServer(db);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const post=(path,body,cookie='',requestOrigin=origin)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:requestOrigin,Cookie:cookie},body:JSON.stringify(body)});
  try{
    const page=await fetch(origin+'/');
    assert.equal(page.status,200);
    assert.match(await page.text(),/Local staging/);
    assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    assert.equal((await fetch(origin+'/pilot.js')).status,200);
    assert.equal((await fetch(origin+'/pilot.css')).status,200);
    assert.equal((await fetch(origin+'/desk')).status,401);
    assert.equal((await post('/login',{username:'test',password:'synthetic-pass-123'},'','http://other.example')).status,403);
    const login=await post('/login',{username:'test',password:'synthetic-pass-123'});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(origin+'/desk',{headers:{Cookie:cookie}})).status,200);
    const book=await post('/operations',{id:randomUUID(),action:'book',input:{roomId,checkIn:'2026-12-21',checkOut:'2026-12-22',guestName:'Test Guest',guestPhone:'600000000',guests:1}},cookie);
    assert.equal(book.status,200);const reservation=await book.json();
    const pay=await post('/operations',{id:randomUUID(),action:'cash',input:{id:reservation.id,amount:10000}},cookie);
    assert.equal(pay.status,200);
    const payment=await pay.json();
    const receipt=await fetch(origin+'/receipt/'+payment.id,{headers:{Cookie:cookie}});
    assert.equal(receipt.status,200);
    assert.equal((await receipt.json()).payment.receipt_no,payment.receipt_no);
    assert.equal((await post('/logout',{},cookie)).status,200);
    assert.equal((await fetch(origin+'/desk',{headers:{Cookie:cookie}})).status,401);
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});
