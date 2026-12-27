// Canonical-schema gateway. Deploy to staging first; production enrollment and
// local-authority activation are separate administrative actions.
const response=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const sha=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,"0")).join("");
const conflicts=new Set(["operation-id-collision","record-changed-in-cloud","invalid-operation-shape","invalid-record","invalid-payment","invalid-booking","invalid-checkin","invalid-checkout","invalid-cancellation","invalid-reservation-change","invalid-room-change","payment-ledger-mismatch","room-overlap"]);
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return response(405,{error:"Method not allowed"});
 const token=req.headers.get("x-kanton-device-token")??"";
 if(!/^[A-Za-z0-9_-]{43}$/.test(token))return response(401,{error:"Unauthorised device"});
 if(!/^application\/json(?:;|$)/i.test(req.headers.get("content-type")??""))return response(415,{error:"JSON required"});
 try{
  const reader=req.body?.getReader();if(!reader)return response(400,{error:"Missing body"});
  const decoder=new TextDecoder();let text="",size=0;
  for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>262144){await reader.cancel();return response(413,{error:"Request too large"});}text+=decoder.decode(chunk.value,{stream:true});}
  const body=JSON.parse(text+decoder.decode()),tokenHash=await sha(token);
  let rpc:string,args:Record<string,unknown>;
  if(body.mode==="snapshot"){rpc="kanton_local_snapshot";args={p_token_hash:tokenHash};}
  else if(body.mode==="ready"&&typeof body.ready==="boolean"){rpc="kanton_reception_ready";args={p_token_hash:tokenHash,p_ready:body.ready};}
  else if(body.mode==="apply"&&body.operation&&typeof body.digest==="string"&&await sha(JSON.stringify(body.operation))===body.digest){
   rpc="kanton_local_apply";args={p_token_hash:tokenHash,p_operation:body.operation,p_digest:body.digest};
  }else return response(400,{error:"Invalid envelope"});
  const base=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!base||!key)return response(503,{error:"Backend unavailable"});
  const result=await fetch(base+"/rest/v1/rpc/"+rpc,{method:"POST",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify(args)});
  const data=await result.json();
  if(result.ok)return response(200,data);
  if(data.code==="42501")return response(401,{error:"Unauthorised device"});
  if(data.code==="23505"||conflicts.has(data.message))return response(409,{status:"conflict",reason:data.code==="23505"?"unique-record-conflict":data.message});
  return response(503,{error:"Backend unavailable"});
 }catch{return response(400,{error:"Invalid or unavailable request"});}
});
