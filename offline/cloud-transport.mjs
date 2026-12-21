// HTTPS-only local-to-staging transport. No Supabase service key on laptop.
export function createCloudTransport({url,token,fetcher=fetch}){
  const endpoint=new URL(url);
  if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||
    !/^[a-z0-9]+\.supabase\.co$/.test(endpoint.hostname)||endpoint.pathname!=='/functions/v1/kanton-offline-sync')
    throw Error('Invalid staging endpoint');
  if(!/^[A-Za-z0-9_-]{43}$/.test(token??''))throw Error('Invalid device token');
  return async envelope=>{
    const response=await fetcher(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{'Content-Type':'application/json','X-Kanton-Device-Token':token},
      body:JSON.stringify(envelope)});
    const data=await response.json();
    if(response.status===409&&data?.status==='conflict')return data;
    if(response.status===401)return {status:'conflict',reason:'device-not-authorised'};
    if(!response.ok)throw Error('Cloud unavailable');
    return data;
  };
}
