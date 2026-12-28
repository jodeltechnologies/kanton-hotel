import { STAGE_URL,STAGE_KEY } from './staging-config.mjs';
export class CloudError extends Error{constructor(code,message){super(message);this.code=code;}}
const network=()=>new CloudError('unreachable','Hotel service is unavailable.');
const denied=()=>new CloudError('auth-required','Sign in again to the hotel service.');
const forbidden=()=>new CloudError('staff-forbidden','Hotel staff access has been withdrawn.');
const validToken=t=>typeof t==='string'&&t.length>10&&t.length<16384;
export class StageCloud {
 constructor({fetcher=fetch,onRefresh=()=>{},base=STAGE_URL,key=STAGE_KEY}={}){
  if(base!==STAGE_URL)throw Error('This candidate is restricted to staging');
  this.fetcher=fetcher;this.onRefresh=onRefresh;this.base=base;this.key=key;this.actor=null;this.access=null;this.refreshToken=null;this.expires=0;this.refreshing=null;
 }
 async request(path,body,bearer){
  let response;try{
   response=await this.fetcher(this.base+path,{method:'POST',headers:{apikey:this.key,'Content-Type':'application/json',...(bearer?{Authorization:'Bearer '+bearer}:{})},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
  }catch{throw network()}
  if(response.status>=500||response.status===429)throw network();
  if(response.status===401)throw denied();
  if(response.status===403)throw forbidden();
  const value=await response.json().catch(()=>{throw network()});
  if(response.status===409)return {status:'conflict'};
  if(!response.ok)throw new CloudError('rejected','The hotel service rejected the request.');
  return value;
 }
 async acceptAuth(auth,expectedActor){
  if(!validToken(auth?.access_token)||!validToken(auth?.refresh_token)||typeof auth?.user?.id!=='string'||(expectedActor&&auth.user.id!==expectedActor))throw denied();
  this.actor=auth.user.id;this.access=auth.access_token;this.refreshToken=auth.refresh_token;
  this.expires=Date.now()+Math.max(0,Number(auth.expires_in)||3600)*1000;
  await this.onRefresh(this.actor,this.refreshToken);
 }
 async login(email,password){
  const auth=await this.request('/auth/v1/token?grant_type=password',{email,password});
  // Persist no credential before the authenticated staff check below succeeds.
  const persist=this.onRefresh;this.onRefresh=()=>{};
  try{await this.acceptAuth(auth,null);const staff=await this.identity();await persist(this.actor,this.refreshToken);return staff;}
  finally{this.onRefresh=persist}
 }
 restore(actor,refreshToken){if(!actor||!validToken(refreshToken))throw denied();this.actor=actor;this.refreshToken=refreshToken;this.access=null;this.expires=0;}
 async refresh(){
  if(this.refreshing)return this.refreshing;
  this.refreshing=(async()=>{if(!this.refreshToken)throw denied();let auth;try{auth=await this.request('/auth/v1/token?grant_type=refresh_token',{refresh_token:this.refreshToken});}catch(e){if(e.code==='rejected')throw denied();throw e;}await this.acceptAuth(auth,this.actor)})().finally(()=>{this.refreshing=null});
  return this.refreshing;
 }
 async call(body){
  if(!this.access||Date.now()+30000>=this.expires)await this.refresh();
  try{return await this.request('/functions/v1/kanton-parity-sync',body,this.access)}
  catch(error){if(error?.code!=='auth-required')throw error;await this.refresh();return this.request('/functions/v1/kanton-parity-sync',body,this.access)}
 }
 async identity(){
  const result=await this.call({kind:'identity'});
  if(result?.status!=='verified'||result.staff?.id!==this.actor||!result.staff.active)throw denied();
  return result.staff;
 }
 async push(command){
  if(command.actor!==this.actor)throw denied();
  const result=await this.call({kind:'push',command:command.payload,digest:command.digest});
  return result;
 }
 pull(){return this.call({kind:'pull'})}
 ready(ready){return this.call({kind:'ready',ready})}
 cleanup(details){return this.call({kind:'cleanup',...details})}
}
