// Management policy: when reception is disconnected, disable website booking
// and offer a telephone contact. Never trust a heartbeat supplied by a guest.
export function onlineBookingState(serverHeartbeat, now=Date.now(), maxAgeMs=30_000){
  if(!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0)throw Error('Invalid clock configuration');
  const lastSeen=typeof serverHeartbeat?.receivedAt==='string'?Date.parse(serverHeartbeat.receivedAt):NaN;
  const age=now-lastSeen;
  const enabled=serverHeartbeat?.state==='ready'&&serverHeartbeat?.pending===0&&Number.isFinite(age)&&age>=0&&age<=maxAgeMs;
  return enabled?{enabled:true}:{enabled:false,message:'Online booking is temporarily unavailable. Please call the hotel to make a reservation.'};
}
// UI status is only advisory. The future cloud booking transaction must also
// check a fresh authenticated reception lease before accepting any request.
