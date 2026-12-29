// Password-bound fallback for Windows profiles where CurrentUser DPAPI fails.
// A fresh random salt is stored with the ciphertext. The derived key is kept
// in process memory only and can be recovered only after valid staff sign-in.
import {randomBytes,scryptSync,createCipheriv,createDecipheriv} from 'node:crypto';
const PREFIX='password-v1:';
export const isPasswordVault=value=>typeof value==='string'&&value.startsWith(PREFIX);
export function createPasswordVault(password,actor,prior){
 if(typeof password!=='string'||!password||typeof actor!=='string')throw Error('Invalid credential');
 const parts=isPasswordVault(prior)?prior.split(':'):null;
 const salt=parts&&/^[a-f0-9]{32}$/.test(parts[1])?parts[1]:randomBytes(16).toString('hex');
 const key=scryptSync(password,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
 const aad=Buffer.from('KANTON staged refresh:'+actor);
 return {
  seal(token){
   if(typeof token!=='string'||!token||token.length>16384)throw Error('Invalid token');
   const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(aad);
   const ciphertext=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
   return PREFIX+[salt,nonce.toString('hex'),cipher.getAuthTag().toString('hex'),ciphertext.toString('hex')].join(':');
  },
  open(value){
   const p=String(value).split(':');if(p.length!==5||p[0]!=='password-v1'||p[1]!==salt||!/^[a-f0-9]{24}$/.test(p[2])||!/^[a-f0-9]{32}$/.test(p[3])||!/^(?:[a-f0-9]{2}){1,16384}$/.test(p[4]))return null;
   try{const dec=createDecipheriv('aes-256-gcm',key,Buffer.from(p[2],'hex'));dec.setAAD(aad);dec.setAuthTag(Buffer.from(p[3],'hex'));return Buffer.concat([dec.update(Buffer.from(p[4],'hex')),dec.final()]).toString('utf8');}catch{return null;}
  },
  dispose(){key.fill(0)}
 };
}
