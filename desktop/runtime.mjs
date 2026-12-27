import { DesktopStore } from './store.mjs';
import { localClient } from './query.mjs';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';

const key=Symbol.for('kanton.desktop.runtime.v1');
const hash=t=>createHash('sha256').update(t).digest('hex');
export function desktopEnabled(){return process.env.NEXT_PUBLIC_KANTON_DESKTOP==='1'&&process.env.KANTON_DESKTOP_RUNTIME==='1'}
export function getStore(){
 if(!desktopEnabled())throw Error('Local runtime is not enabled');
 const path=process.env.KANTON_DESKTOP_DB;
 if(!path||!isAbsolute(path))throw Error('A configured local database path is required');
 if(!globalThis[key]){
  const s=new DesktopStore(path);
  s.db.exec(`CREATE TABLE IF NOT EXISTS desktop_credentials(email TEXT PRIMARY KEY, staff_id TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_sessions(token_hash TEXT PRIMARY KEY, staff_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_login_limits(email TEXT PRIMARY KEY, attempts INTEGER NOT NULL, blocked_until INTEGER NOT NULL);`);
  globalThis[key]=s;
 }
 return globalThis[key];
}
export const desktopAdmin=()=>localClient(getStore());
export function seedCredential(store,email,staffId,password){
 if(process.env.KANTON_DESKTOP_FIXTURE!=='1')throw Error('Fixture initialization disabled');
 const salt=randomBytes(16).toString('hex'),verifier=scryptSync(password,salt,64).toString('hex');
 store.db.prepare('INSERT INTO desktop_credentials VALUES(?,?,?,?)').run(email.toLowerCase(),staffId,salt,verifier);
}
export function authenticate(email,password){
 const s=getStore(),name=String(email).trim().toLowerCase();
 if(name.length>254||String(password).length>512)return null;
 const limit=s.db.prepare('SELECT * FROM desktop_login_limits WHERE email=?').get(name);
 if(limit?.blocked_until>Date.now())return null;
 const c=s.db.prepare('SELECT * FROM desktop_credentials WHERE email=?').get(name);
 const actual=scryptSync(password,c?.salt??'invalid-credential-timing',64);
 const expected=Buffer.from(c?.verifier??'00'.repeat(64),'hex');
 if(!timingSafeEqual(actual,expected)||!c||!s.get('staff',c.staff_id)?.active){
  const attempts=(limit?.attempts??0)+1;
  s.db.prepare('INSERT INTO desktop_login_limits VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET attempts=excluded.attempts,blocked_until=excluded.blocked_until').run(name,attempts>=5?0:attempts,attempts>=5?Date.now()+300000:0);
  return null;
 }
 s.db.prepare('DELETE FROM desktop_login_limits WHERE email=?').run(name);
 const raw=randomBytes(32).toString('hex');
 s.db.prepare('DELETE FROM desktop_sessions WHERE expires_at<=?').run(Date.now());
 s.db.prepare('INSERT INTO desktop_sessions VALUES(?,?,?)').run(hash(raw),c.staff_id,Date.now()+8*3600000);
 return {token:raw,user:{id:c.staff_id,email:name}};
}
export function sessionUser(token){
 if(!token||!/^[a-f0-9]{64}$/.test(token))return null;
 const s=getStore(),r=s.db.prepare('SELECT staff_id,expires_at FROM desktop_sessions WHERE token_hash=?').get(hash(token));
 if(!r||r.expires_at<=Date.now()||!s.get('staff',r.staff_id)?.active)return null;
 return {id:r.staff_id};
}
export function revokeSession(token){
 if(token&&/^[a-f0-9]{64}$/.test(token))getStore().db.prepare('DELETE FROM desktop_sessions WHERE token_hash=?').run(hash(token));
}
