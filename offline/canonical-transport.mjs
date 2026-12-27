export function createCanonicalTransport({url,token,fetcher=fetch}){
 const u=new URL(url);
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||
   !/^[a-z0-9]+\.supabase\.co$/.test(u.hostname)||u.pathname!=='/functions/v1/kanton-local-sync'||
   !/^[A-Za-z0-9_-]{43}$/.test(token??''))throw Error('Invalid canonical device configuration');
 async function send(body){
  const response=await fetcher(u,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{'Content-Type':'application/json','X-Kanton-Device-Token':token},body:JSON.stringify(body)});
  const result=await response.json();
  if(response.status===401)throw Object.assign(Error('Device not authorised'),{code:'DEVICE_NOT_AUTHORISED'});
  if(response.status===409&&result.status==='conflict')return result;
  if(!response.ok)throw Error('Cloud unavailable');
  return result;
 }
 return {snapshot:()=>send({mode:'snapshot'}),ready:ready=>send({mode:'ready',ready}),
   apply:async envelope=>{try{return await send({mode:'apply',...envelope})}catch(e){if(e.code==='DEVICE_NOT_AUTHORISED')return {status:'conflict',reason:'device-not-authorised'};throw e;}}};
}
