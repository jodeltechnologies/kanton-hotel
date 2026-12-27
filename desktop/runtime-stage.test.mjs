import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const id='11111111-1111-4111-8111-111111111111';
const staff={id,username:'synthetic',full_name:'Synthetic Manager',role:'manager',active:true,phone:'',last_login:null,created_at:'2027-01-01T00:00:00Z'};
const snapshot={settings:[{id:1,hotel_name:'Stage fixture'}],staff:[staff],rooms:[],menu_items:[],reservations:[],payments:[],blacklist:[]};
const dir=mkdtempSync(join(tmpdir(),'kanton-stage-auth-'));
Object.assign(process.env,{NEXT_PUBLIC_KANTON_DESKTOP:'1',KANTON_DESKTOP_RUNTIME:'1',KANTON_DESKTOP_STAGING:'1',KANTON_DESKTOP_DB:join(dir,'test.sqlite')});
delete process.env.KANTON_DESKTOP_FIXTURE;
const response=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
let mode='online',readyCalls=[];
globalThis.fetch=async(url,req)=>{
 if(mode==='offline')throw Error('offline');
 const b=JSON.parse(req.body);
 if(url.includes('grant_type=password')){
  if(b.password!=='synthetic-long-pass'||mode==='denied')return response({},400);
  return response({access_token:'synthetic-access-token',refresh_token:'synthetic-refresh-token',expires_in:3600,user:{id}});
 }
 if(b.kind==='identity')return response({status:'verified',staff});
 if(b.kind==='pull')return response({status:'complete',snapshot});
 if(b.kind==='ready'){readyCalls.push(b.ready);return response(true)}
 throw Error('unexpected');
};
const runtime=await import('./runtime.mjs');
test('initial sign-in downloads authorised snapshot; offline password verifier works but cloud rejection never falls back',async()=>{
 try{
  assert.equal(runtime.getStore().list('staff').length,0);
  const signed=await runtime.authenticateDesktop('synthetic@example.invalid','synthetic-long-pass');
  assert.equal(signed.user.id,id);
  await runtime.syncNow();
  assert.equal(runtime.getStore().get('settings','1').hotel_name,'Stage fixture');
  assert.equal(runtime.sessionUser(signed.token).id,id);
  assert.ok(readyCalls.includes(true));
  runtime.revokeSession(signed.token);
  mode='offline';
  const offline=await runtime.authenticateDesktop('synthetic@example.invalid','synthetic-long-pass');
  assert.equal(offline.user.id,id);
  await runtime.syncNow();
  assert.equal(runtime.desktopStatus().state,'unreachable');
  runtime.revokeSession(offline.token);
  mode='denied';assert.equal(await runtime.authenticateDesktop('synthetic@example.invalid','synthetic-long-pass'),null);
  assert.equal(runtime.getStore().list('staff').length,1);
 }finally{
  runtime.getStore().close();rmSync(dir,{recursive:true,force:true});
 }
});
