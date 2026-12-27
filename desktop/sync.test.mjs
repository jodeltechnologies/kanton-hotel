import test from 'node:test';
import assert from 'node:assert/strict';
import {DesktopStore} from './store.mjs';
import {ReplicaSync} from './sync.mjs';
const actor={id:'owner',role:'owner',active:true};
const snapshot={settings:[],staff:[actor],rooms:[],menu_items:[],reservations:[],payments:[],blacklist:[]};
function seed(){const s=new DesktopStore(':memory:');s.installSnapshot(snapshot,0);return s}
function add(s){s.commit({id:'one',actor,action:'saveFood',changes:[{table:'menu_items',rowId:'meal',before:null,after:{id:'meal',name:'Synthetic meal',price:100}}]})}
test('lost reply retries the same ID and never duplicates an already-applied command',async()=>{
 const s=seed();try{add(s);const applied=new Map();let lost=true;const remote={...snapshot,menu_items:[]};
 const sync=new ReplicaSync(s,{push:async c=>{if(!applied.has(c.command_id)){applied.set(c.command_id,c.digest);remote.menu_items.push(c.payload.changes[0].after);}
 if(lost){lost=false;throw Error('network lost after apply');}return {status:'already-applied',id:c.command_id,digest:c.digest};},pull:async()=>({status:'complete',snapshot:remote})});
 assert.equal((await sync.sync()).state,'unreachable');assert.equal(s.pending().length,1);
 assert.equal((await sync.sync()).state,'synced');assert.equal(s.pending().length,0);assert.equal(remote.menu_items.length,1);
 }finally{s.close()}
});
test('conflict or mismatched acknowledgement preserves local records',async()=>{const s=seed();try{add(s);let pulls=0;
 const conflict=new ReplicaSync(s,{push:async()=>({status:'conflict'}),pull:async()=>{pulls++;}});
 assert.equal((await conflict.sync()).state,'conflict');assert.equal(s.pending().length,1);assert.equal(pulls,0);
 const bad=new ReplicaSync(s,{push:async()=>({status:'applied',id:'one',digest:'incorrect'}),pull:async()=>{pulls++;}});
 assert.equal((await bad.sync()).state,'unreachable');assert.equal(s.pending().length,1);assert.equal(s.get('menu_items','meal').name,'Synthetic meal');
 }finally{s.close()}});
test('new local work during pull cannot be overwritten by an older snapshot',async()=>{const s=seed();try{
 const sync=new ReplicaSync(s,{push:async()=>{throw Error('unexpected push')},pull:async()=>{add(s);return {status:'complete',snapshot}}});
 assert.equal((await sync.sync()).state,'pending');assert.equal(s.pending().length,1);assert.ok(s.get('menu_items','meal'));
 }finally{s.close()}});
