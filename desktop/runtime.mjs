import { DesktopStore } from './store.mjs';
import { localClient,withLocalLock } from './query.mjs';
import { ReplicaSync } from './sync.mjs';
import { StageCloud, CloudError } from './stage-cloud.mjs';
import { protectToken,revealToken } from './token-vault.mjs';
import { createPasswordVault,isPasswordVault } from './password-vault.mjs';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';

const key=Symbol.for('kanton.desktop.runtime.v1');
const runtimeKey=Symbol.for('kanton.desktop.stage.v1');
const hash=t=>createHash('sha256').update(t).digest('hex');
const sevenDays=7*86400000;
export function desktopEnabled(){return process.env.NEXT_PUBLIC_KANTON_DESKTOP==='1'&&process.env.KANTON_DESKTOP_RUNTIME==='1'}
export function stagingEnabled(){return desktopEnabled()&&process.env.KANTON_DESKTOP_STAGING==='1'&&process.env.KANTON_DESKTOP_FIXTURE!=='1'}
export function getStore(){
 if(!desktopEnabled())throw Error('Local runtime is not enabled');
 const path=process.env.KANTON_DESKTOP_DB;
 if(!path||!isAbsolute(path))throw Error('A configured local database path is required');
 if(!globalThis[key]){
  const s=new DesktopStore(path);
  s.db.exec(`CREATE TABLE IF NOT EXISTS desktop_credentials(email TEXT PRIMARY KEY, staff_id TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL, verified_until INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS desktop_sessions(token_hash TEXT PRIMARY KEY, staff_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_login_limits(email TEXT PRIMARY KEY, attempts INTEGER NOT NULL, blocked_until INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_cloud_tokens(staff_id TEXT PRIMARY KEY, encrypted TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_context(id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL);`);
  if(!s.db.prepare('PRAGMA table_info(desktop_credentials)').all().some(c=>c.name==='verified_until'))s.db.exec('ALTER TABLE desktop_credentials ADD COLUMN verified_until INTEGER NOT NULL DEFAULT 0');
  const mode=stagingEnabled()?'staging':process.env.KANTON_DESKTOP_FIXTURE==='1'?'fixture':'unconfigured';
  const prior=s.db.prepare('SELECT mode FROM desktop_context WHERE id=1').get();
  if(prior&&prior.mode!==mode){s.close();throw Error('Database belongs to a different environment');}
  s.db.prepare('INSERT OR IGNORE INTO desktop_context VALUES(1,?)').run(mode);
  globalThis[key]=s;
 }
 return globalThis[key];
}
export const desktopAdmin=()=>localClient(getStore());
function cacheCredential(s,email,staffId,password,until){
 const salt=randomBytes(16).toString('hex'),verifier=scryptSync(password,salt,64).toString('hex');
 s.transaction(()=>{s.db.prepare('DELETE FROM desktop_credentials WHERE staff_id=? OR email=?').run(staffId,email);s.db.prepare('INSERT INTO desktop_credentials VALUES(?,?,?,?,?)').run(email,staffId,salt,verifier,until);});
}
export function seedCredential(store,email,staffId,password){
 if(process.env.KANTON_DESKTOP_FIXTURE!=='1')throw Error('Fixture initialization disabled');
 cacheCredential(store,email.toLowerCase(),staffId,password,Date.now()+sevenDays);
}
function nameOf(email){return String(email).trim().toLowerCase()}
function rateLimited(s,name){return (s.db.prepare('SELECT blocked_until FROM desktop_login_limits WHERE email=?').get(name)?.blocked_until??0)>Date.now()}
function recordFailure(s,name){
 const count=(s.db.prepare('SELECT attempts FROM desktop_login_limits WHERE email=?').get(name)?.attempts??0)+1;
 s.db.prepare('INSERT INTO desktop_login_limits VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET attempts=excluded.attempts,blocked_until=excluded.blocked_until').run(name,count>=5?0:count,count>=5?Date.now()+300000:0);
}
function newSession(s,staffId,name){
 s.db.prepare('DELETE FROM desktop_login_limits WHERE email=?').run(name);
 const raw=randomBytes(32).toString('hex');
 s.db.prepare('DELETE FROM desktop_sessions WHERE expires_at<=?').run(Date.now());
 s.db.prepare('INSERT INTO desktop_sessions VALUES(?,?,?)').run(hash(raw),staffId,Date.now()+8*3600000);
 return {token:raw,user:{id:staffId,email:name}};
}
export function authenticate(email,password){
 const s=getStore(),name=nameOf(email);
 if(name.length>254||String(password).length>512||rateLimited(s,name))return null;
 const c=s.db.prepare('SELECT * FROM desktop_credentials WHERE email=?').get(name);
 const actual=scryptSync(password,c?.salt??'invalid-credential-timing',64);
 const expected=Buffer.from(c?.verifier??'00'.repeat(64),'hex');
 if(!timingSafeEqual(actual,expected)||!c||c.verified_until<=Date.now()||!s.get('staff',c.staff_id)?.active){recordFailure(s,name);return null;}
 return newSession(s,c.staff_id,name);
}
function runtime(){
 if(!globalThis[runtimeKey])globalThis[runtimeKey]={currentActor:null,clients:new Map(),vaults:new Map(),sync:null,timer:null,status:{state:'local'}};
 return globalThis[runtimeKey];
}
function unlockVault(actor,password){
 const s=getStore(),r=runtime(),row=s.db.prepare('SELECT encrypted FROM desktop_cloud_tokens WHERE staff_id=?').get(actor);
 const vault=createPasswordVault(password,actor,row?.encrypted);
 r.vaults.get(actor)?.dispose();r.vaults.set(actor,vault);
}
function persistToken(actor,token){
 const s=getStore(),encrypted=protectToken(token)||runtime().vaults.get(actor)?.seal(token);
 if(!encrypted)throw new CloudError('vault-unavailable','The local credential could not be protected.');
 if(encrypted)s.db.prepare('INSERT INTO desktop_cloud_tokens VALUES(?,?) ON CONFLICT(staff_id) DO UPDATE SET encrypted=excluded.encrypted').run(actor,encrypted);
}
function restoreCloud(actor){
 const r=runtime();if(r.clients.has(actor))return r.clients.get(actor);
 const row=getStore().db.prepare('SELECT encrypted FROM desktop_cloud_tokens WHERE staff_id=?').get(actor);
 const token=row?(isPasswordVault(row.encrypted)?r.vaults.get(actor)?.open(row.encrypted):revealToken(row.encrypted)):null;
 if(!token)return null;
 const cloud=new StageCloud({onRefresh:persistToken});cloud.restore(actor,token);r.clients.set(actor,cloud);return cloud;
}
function cloudFor(actor){
 const c=restoreCloud(actor);if(!c)throw new CloudError('auth-required','Sign in to sync queued work.');return c;
}
function invalidateActor(actor){
 const s=getStore(),r=runtime();
 s.transaction(()=>{
  s.db.prepare('DELETE FROM desktop_sessions WHERE staff_id=?').run(actor);
  s.db.prepare('DELETE FROM desktop_credentials WHERE staff_id=?').run(actor);
  s.db.prepare('DELETE FROM desktop_cloud_tokens WHERE staff_id=?').run(actor);
 });
 r.clients.delete(actor);r.vaults.get(actor)?.dispose();r.vaults.delete(actor);
 if(r.currentActor===actor)r.currentActor=null;
 // A revoked account's pending commands remain intact for supervised resolution.
}
function startSync(actor){
 if(!stagingEnabled())return;
 const r=runtime();r.currentActor=actor;
 if(!r.sync)r.sync=new ReplicaSync(getStore(),{
  push:command=>cloudFor(command.actor).push(command),
  pull:()=>cloudFor(runtime().currentActor).pull()
 });
 if(!r.timer){r.timer=setInterval(()=>void syncNow(),8000);r.timer.unref?.()}
}
let running=null;
export async function syncNow(){
 if(!stagingEnabled())return {state:'local'};
 const r=runtime();if(!r.currentActor||!r.sync)return {state:'auth-required'};
 if(running)return running;
 const actor=r.currentActor;
 if(!getStore().db.prepare('SELECT 1 FROM desktop_sessions WHERE staff_id=? AND expires_at>?').get(actor,Date.now())){
  r.currentActor=null;void r.clients.get(actor)?.ready(false).catch(()=>{});r.status={state:'auth-required'};return r.status;
 }
 running=(async()=>{
  try{
   const cloud=cloudFor(actor);const role=getStore().get('staff',actor)?.role;
   let staff;
   try{staff=await cloud.identity();}
   catch(error){
    if(['auth-required','staff-forbidden'].includes(error?.code)){invalidateActor(actor);r.status={state:'auth-required'};return r.status;}
    throw error;
   }
   if(staff.role!==role){await cloud.ready(false).catch(()=>{});invalidateActor(actor);r.status={state:'auth-required'};return r.status;}
   if(['owner','manager','receptionist'].includes(role)&&getStore().pending().length)await cloud.ready(false);
   const status=await r.sync.sync();r.status=status;
   if(status.state==='synced'&&getStore().pending().length===0&&r.currentActor===actor&&['owner','manager','receptionist'].includes(role))await cloud.ready(true);
   if(status.state==='auth-required')r.status={...status,state:'auth-required'};
   return r.status;
  }catch(error){r.status={state:['auth-required','staff-forbidden'].includes(error?.code)?'auth-required':'unreachable'};return r.status}
 })().finally(()=>{running=null});
 return running;
}
export function desktopStatus(){
 const pending=getStore().pending().length;
 if(!stagingEnabled())return {stage:false,state:'local',pending};
 return {stage:true,state:runtime().status.state,pending};
}
export async function authenticateDesktop(email,password){
 if(!stagingEnabled())return authenticate(email,password);
 const s=getStore(),name=nameOf(email);
 if(!name||name.length>254||typeof password!=='string'||password.length>512)return null;
 if(rateLimited(s,name))throw new CloudError('rate-limited','Too many attempts. Wait five minutes before trying again.');
 let staff,cloud;
 try{
  // Existing cloud account, never a new device registration.
  cloud=new StageCloud();staff=await cloud.login(name,password);
  if(!['owner','manager','receptionist','cashier'].includes(staff.role))throw new CloudError('staff-forbidden','This role cannot use local reception.');
  // First connection must download a complete authorised snapshot. Never
  // replace an offline queue just to allow a different account to sign in.
  if(s.pending().length){
   if(!s.get('settings','1')||!s.get('staff',staff.id)?.active||s.pending().some(c=>c.actor!==staff.id&&!restoreCloud(c.actor)))throw new CloudError('local-signin-failed','Pending transactions require the original staff account.');
   // Known cloud privilege revocation takes effect immediately.
   const old=s.get('staff',staff.id);
   if(old.role!==staff.role||!staff.active)throw new CloudError('staff-forbidden','Staff permissions changed.');
  }else{
   const generation=s.generation();
   const snap=await cloud.pull();
   if(snap?.status!=='complete'||!snap.snapshot?.settings?.length||!snap.snapshot?.staff?.some(x=>x.id===staff.id&&x.active))throw new CloudError('local-signin-failed','The hotel snapshot is incomplete.');
   if(s.installSnapshot(snap.snapshot,generation).status!=='applied')throw new CloudError('local-signin-failed','The local records changed during sign-in.');
  }
  unlockVault(staff.id,password);
  cloud.onRefresh=persistToken;persistToken(staff.id,cloud.refreshToken);
  runtime().clients.set(staff.id,cloud);cacheCredential(s,name,staff.id,password,Date.now()+sevenDays);
  const local=newSession(s,staff.id,name);startSync(staff.id);void syncNow();
  return local;
 }catch(error){
  // Only a network outage permits cached sign-in. Explicit wrong password,
  // revoked user and denied role do not fall back.
  if(error?.code!=='unreachable'){
   if(['auth-required','rejected','staff-forbidden'].includes(error?.code)){recordFailure(s,name);return null;}
   throw new CloudError('local-signin-failed','The hotel account was verified, but local sign-in could not be prepared. Please contact support.');
  }
  const local=authenticate(name,password);
  if(local){unlockVault(local.user.id,password);startSync(local.user.id);void syncNow();return local;}
  throw new CloudError('unreachable','The hotel service could not be reached. Connect to the internet for the first sign-in.');
 }
}
export function sessionUser(token){
 if(!token||!/^[a-f0-9]{64}$/.test(token))return null;
 const s=getStore(),r=s.db.prepare('SELECT staff_id,expires_at FROM desktop_sessions WHERE token_hash=?').get(hash(token));
 if(!r||r.expires_at<=Date.now()||!s.get('staff',r.staff_id)?.active)return null;
 if(stagingEnabled()){const saved=s.db.prepare('SELECT encrypted FROM desktop_cloud_tokens WHERE staff_id=?').get(r.staff_id);if(isPasswordVault(saved?.encrypted)&&!runtime().vaults.has(r.staff_id))return null;}
 if(stagingEnabled()&&!runtime().currentActor){startSync(r.staff_id);void syncNow();}
 return {id:r.staff_id};
}
export function revokeSession(token){
 if(token&&/^[a-f0-9]{64}$/.test(token)){
  const s=getStore(),old=s.db.prepare('SELECT staff_id FROM desktop_sessions WHERE token_hash=?').get(hash(token));
  s.db.prepare('DELETE FROM desktop_sessions WHERE token_hash=?').run(hash(token));
  // Cookies can be replaced during an online login. Cloud token lifetime is
  // independent of local browser session so existing work can finish syncing.
  if(stagingEnabled()&&old&&!s.db.prepare('SELECT 1 FROM desktop_sessions WHERE staff_id=? AND expires_at>?').get(old.staff_id,Date.now())){
   const r=runtime();if(r.currentActor===old.staff_id){void r.clients.get(old.staff_id)?.ready(false).catch(()=>{});r.currentActor=null;}
  }
 }
}

export async function archiveTestBooking(actor,details){
 if(!stagingEnabled()||actor.role!=='owner'||runtime().currentActor!==actor.id)return {error:'Owner sign-in to staging is required.'};
 return withLocalLock(async()=>{
  const s=getStore();
  if(s.pending().length)return {error:'Synchronise all local records before removing a test booking.'};
  if((await syncNow()).state!=='synced')return {error:'A connection to staging is required.'};
  const row=s.get('reservations',details.id);
  if(!row||row.code!==details.code||Date.parse(row.updated_at)!==Date.parse(details.updatedAt)||row.paid!==details.paid||s.list('payments').filter(p=>p.reservation_id===row.id).length!==details.paymentCount)return {error:'Booking details changed. Refresh before confirming.'};
  try{
   const result=await cloudFor(actor.id).cleanup(details);
   if(result?.removed!==true)return {error:'The record was not removed. Refresh and review the confirmation.'};
   const status=await syncNow();
   if(status.state!=='synced'||s.get('reservations',row.id))return {error:'The cloud record was archived. Reconnect and refresh to update the local view.'};
   return {removed:true};
  }catch{return {error:'The operation could not be verified. Refresh before retrying.'};}
 });
}
