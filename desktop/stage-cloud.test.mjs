import test from 'node:test';
import assert from 'node:assert/strict';
import { StageCloud } from './stage-cloud.mjs';
const id='11111111-1111-4111-8111-111111111111', other='22222222-2222-4222-8222-222222222222';
const user={id},staff={id,active:true,role:'manager'};
const response=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
const auth=(n,userId=id)=>({user:{id:userId},access_token:'access-token-'+n,refresh_token:'refresh-token-'+n,expires_in:3600});
test('existing account login verifies staff identity and refreshes a session without a device token',async()=>{
 const seen=[],persisted=[];
 const cloud=new StageCloud({onRefresh:(actor,token)=>persisted.push([actor,token]),fetcher:async(url,req)=>{
  const b=JSON.parse(req.body);seen.push({url,b,headers:req.headers});
  if(url.includes('grant_type=password'))return response(auth('one'));
  if(url.includes('grant_type=refresh_token'))return response(auth('two'));
  if(b.kind==='identity')return response({status:'verified',staff});
  if(b.kind==='pull'&&req.headers.Authorization==='Bearer access-token-one')return response({},401);
  if(b.kind==='pull')return response({status:'complete',snapshot:{rooms:[]}});
  return response({},400);
 }});
 assert.equal((await cloud.login('synthetic@example.invalid','fixture-password')).id,id);
 assert.equal((await cloud.pull()).status,'complete');
 assert.deepEqual(persisted,[[id,'refresh-token-one'],[id,'refresh-token-two']]);
 assert.ok(seen.every(x=>!('x-kanton-device-token' in x.headers)));
 await assert.rejects(()=>cloud.push({actor:other,payload:{},digest:'x'}),e=>e.code==='auth-required');
});
test('an inactive user is rejected and tokens are not persisted',async()=>{
 let saved=false;
 const cloud=new StageCloud({onRefresh:()=>saved=true,fetcher:async(url)=>url.includes('grant_type=password')?response(auth('one')):response({status:'verified',staff:{...staff,active:false}})});
 await assert.rejects(()=>cloud.login('synthetic@example.invalid','fixture-password'),e=>e.code==='auth-required');
 assert.equal(saved,false);
});
test('network failure is not equivalent to refused sign-in',async()=>{
 const offline=new StageCloud({fetcher:async()=>{throw Error('network down')}});
 await assert.rejects(()=>offline.login('test@example.invalid','x'),e=>e.code==='unreachable');
 const invalid=new StageCloud({fetcher:async()=>response({},400)});
 await assert.rejects(()=>invalid.login('test@example.invalid','wrong'),e=>e.code==='rejected');
});
test('restored refresh token cannot switch identity',async()=>{
 const cloud=new StageCloud({fetcher:async()=>response(auth('two',other))});
 cloud.restore(id,'refresh-token-one');
 await assert.rejects(()=>cloud.pull(),e=>e.code==='auth-required');
});

test('authenticated staff withdrawal is authoritative and is not retried as a token expiry',async()=>{
 let refreshes=0,checks=0;
 const cloud=new StageCloud({fetcher:async(url,req)=>{
  if(url.includes('grant_type=password'))return response(auth('one'));
  if(url.includes('grant_type=refresh_token')){refreshes++;return response(auth('two'));}
  if(JSON.parse(req.body).kind==='identity')return ++checks===1?response({status:'verified',staff}):response({},403);
  return response({},400);
 }});
 await cloud.login('synthetic@example.invalid','fixture-password');
 await assert.rejects(()=>cloud.identity(),e=>e.code==='staff-forbidden');
 assert.equal(refreshes,0);
});
test('explicitly rejected refresh requires fresh login, not offline fallback',async()=>{
 const cloud=new StageCloud({fetcher:async()=>response({},400)});
 cloud.restore(id,'refresh-token-one');
 await assert.rejects(()=>cloud.identity(),e=>e.code==='auth-required');
});
