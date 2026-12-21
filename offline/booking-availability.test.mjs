import test from 'node:test';
import assert from 'node:assert/strict';
import {onlineBookingState} from './booking-availability.mjs';
const now=Date.parse('2026-12-21T09:00:00Z');
const ready={state:'ready',pending:0,receivedAt:'2026-12-21T08:59:50Z'};
test('healthy synchronised local server enables booking',()=>assert.equal(onlineBookingState(ready,now).enabled,true));
test('missing, stale or future heartbeat disables online booking',()=>{
 for(const input of [null,{...ready,receivedAt:'2026-12-21T08:59:00Z'},{...ready,receivedAt:'2026-12-21T09:00:10Z'}]){
  const result=onlineBookingState(input,now);assert.equal(result.enabled,false);assert.match(result.message,/call the hotel/);
 }
});
test('pending and conflict states disable website booking',()=>{
 assert.equal(onlineBookingState({...ready,pending:1},now).enabled,false);
 assert.equal(onlineBookingState({...ready,state:'conflict'},now).enabled,false);
});
