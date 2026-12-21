import test from 'node:test';
import assert from 'node:assert/strict';
import {createCloudTransport} from './cloud-transport.mjs';
const url='https://example.supabase.co/functions/v1/kanton-offline-sync',token='A'.repeat(43);
test('secure endpoint only and no redirects',async()=>{
 const transport=createCloudTransport({url,token,fetcher:async(address,opts)=>{
  assert.equal(address.href,url);assert.equal(opts.redirect,'error');assert.equal(opts.headers['X-Kanton-Device-Token'],token);
  return new Response(JSON.stringify({status:'committed'}),{status:200});
 }});
 assert.deepEqual(await transport({}),{status:'committed'});
 assert.throws(()=>createCloudTransport({url:'http://example.supabase.co/functions/v1/kanton-offline-sync',token}));
 assert.throws(()=>createCloudTransport({url:'https://evil.example/functions/v1/kanton-offline-sync',token}));
});
test('device denial and transaction conflicts preserve queue',async()=>{
 for(const [status,body,reason] of [[401,{error:'no'},'device-not-authorised'],[409,{status:'conflict',reason:'room-overlap'},'room-overlap']]){
  const transport=createCloudTransport({url,token,fetcher:async()=>new Response(JSON.stringify(body),{status})});
  assert.deepEqual(await transport({}),{status:'conflict',reason});
 }
});
