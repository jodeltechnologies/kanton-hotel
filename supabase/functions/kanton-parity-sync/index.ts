// Staging only: authenticates existing Supabase staff, no registered device.
const answer=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function canonical(v:any):any {if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==="object")return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));return v;}
async function digest(v:unknown){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(canonical(v))))),b=>b.toString(16).padStart(2,"0")).join("");}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return answer(405,{error:"Method not allowed"});
 try{
  const authorization=req.headers.get("Authorization")??"";
  if(!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)||authorization.length>8192)return answer(401,{error:"Staff sign-in required"});
  if(Number(req.headers.get("content-length")??0)>550000)return answer(413,{error:"Request too large"});
  const base=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!base||!anon||!service)return answer(503,{error:"Hotel service unavailable"});
  // Verify the user with Supabase Auth rather than trusting client-supplied actor or claims.
  const identity=await fetch(base+"/auth/v1/user",{headers:{apikey:anon,Authorization:authorization},signal:AbortSignal.timeout(8000)});
  if(!identity.ok)return answer(identity.status>=500?503:401,{error:"Staff sign-in required"});
  const user=await identity.json(); if(!uuid.test(user.id??""))return answer(401,{error:"Staff sign-in required"});
  const raw=await req.text(); if(raw.length>550000)return answer(413,{error:"Request too large"});
  const body=JSON.parse(raw);
  const rpc=async(name:string,args:Record<string,unknown>)=>{
   const r=await fetch(base+"/rest/v1/rpc/"+name,{method:"POST",headers:{apikey:service,Authorization:"Bearer "+service,"Content-Type":"application/json"},body:JSON.stringify(args),signal:AbortSignal.timeout(12000)});
   const data=await r.json();return {r,data};
  };
  let result;
  if(body.kind==="identity"){
   result=await rpc("kanton_parity_staff",{p_actor:user.id});
   if(result.r.ok&&!result.data)return answer(403,{error:"No active hotel staff account"});
   if(result.r.ok)return answer(200,{status:"verified",staff:result.data});
  }else if(body.kind==="pull"){
   result=await rpc("kanton_parity_snapshot",{p_actor:user.id});
  }else if(body.kind==="push"){
   const cmd=body.command;
   if(!cmd||!uuid.test(cmd.id??"")||cmd.actor!==user.id||!Array.isArray(cmd.changes)||typeof body.digest!=="string"||await digest(cmd)!==body.digest)return answer(400,{error:"Invalid command envelope"});
   result=await rpc("kanton_parity_apply",{p_actor:user.id,p_command:cmd,p_digest:body.digest});
  }else if(body.kind==="cleanup"){
   if(!uuid.test(body.id??"")||typeof body.code!=="string"||body.code.length>80||
      typeof body.updatedAt!=="string"||!Number.isFinite(Date.parse(body.updatedAt))||
      !Number.isInteger(body.paid)||body.paid<0||!Number.isInteger(body.paymentCount)||body.paymentCount<0||
      typeof body.reason!=="string"||body.reason.trim().length<5||body.reason.length>240)return answer(400,{error:"Invalid test confirmation"});
   result=await rpc("kanton_parity_archive_test",{p_actor:user.id,p_booking:body.id,p_code:body.code,p_updated_at:body.updatedAt,p_paid:body.paid,p_payment_count:body.paymentCount,p_reason:body.reason});
  }else if(body.kind==="ready"&&typeof body.ready==="boolean"){
   result=await rpc("kanton_parity_ready",{p_actor:user.id,p_ready:body.ready});
  }else return answer(400,{error:"Unknown sync request"});
  if(result.r.ok)return answer(200,result.data);
  if(result.data?.code==="42501")return answer(403,{error:"Staff role is not authorized"});
  if(result.data?.code==="55P03"||result.data?.code==="40001"||result.r.status>=500)return answer(503,{error:"Database is busy. Retry safely."});
  // Validation errors and uniqueness violations leave the queued command for review.
  return answer(409,{status:"conflict",error:"Cloud rejected the operation. Local records remain saved."});
 }catch(e){return answer(e instanceof SyntaxError?400:503,{error:"Request could not be completed"});}
});