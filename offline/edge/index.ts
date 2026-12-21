// STAGING ONLY. Custom device-token authentication is enforced atomically in SQL.
const response = (status:number, data:unknown) => new Response(JSON.stringify(data), {
  status, headers: {"Content-Type":"application/json","Cache-Control":"no-store"}
});
const sha = async (input:string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))), b=>b.toString(16).padStart(2,"0")).join("");
const safeConflicts = new Set(["operation-id-collision","actor-not-authorised","invalid-operation-shape",
  "record-changed-in-cloud","invalid-record","invalid-payment","invalid-reservation","orphan-payment",
  "payment-ledger-mismatch","room-overlap"]);
Deno.serve(async (req:Request) => {
  if(req.method!=="POST") return response(405,{error:"Method not allowed"});
  const token=req.headers.get("x-kanton-device-token")??"";
  if(!/^[A-Za-z0-9_-]{43}$/.test(token))return response(401,{error:"Unauthorised device"});
  if(!/^application\/json(?:;|$)/i.test(req.headers.get("content-type")??""))return response(415,{error:"JSON required"});
  if(Number(req.headers.get("content-length")??0)>131072)return response(413,{error:"Request too large"});
  try{
    // Bound the streaming request before allocating the complete text.
    const reader=req.body?.getReader(); if(!reader)return response(400,{error:"Missing body"});
    const decoder=new TextDecoder();let text="",bytes=0;
    for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;
      if(bytes>131072){await reader.cancel();return response(413,{error:"Request too large"});}
      text+=decoder.decode(chunk.value,{stream:true});
    }
    text+=decoder.decode();
    const envelope=JSON.parse(text);
    if(!envelope?.operation||typeof envelope.digest!=="string"||await sha(JSON.stringify(envelope.operation))!==envelope.digest)
      return response(400,{error:"Invalid envelope"});
    const base=Deno.env.get("SUPABASE_URL");
    const secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if(!base||!secret)return response(503,{error:"Staging backend unavailable"});
    const db=await fetch(base+"/rest/v1/rpc/offline_stage_device_apply",{
      method:"POST",headers:{"Content-Type":"application/json",apikey:secret,Authorization:"Bearer "+secret},
      body:JSON.stringify({p_operation:envelope.operation,p_digest:envelope.digest,p_token_hash:await sha(token)})
    });
    const result=await db.json();
    if(db.ok)return response(200,result);
    if(result.code==="42501")return response(401,{error:"Unauthorised device"});
    if(result.code==="23505"||safeConflicts.has(result.message))
      return response(409,{status:"conflict",reason:result.code==="23505"?"unique-record-conflict":result.message});
    return response(503,{error:"Staging backend unavailable"});
  }catch{return response(400,{error:"Invalid or unavailable request"});}
});
