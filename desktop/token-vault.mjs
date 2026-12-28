// Windows CurrentUser DPAPI in the bundled native host. Tokens only pass
// over redirected standard streams, not command line arguments or files.
import { spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
function run(operation,input){
 if(process.platform!=='win32')return null;
 if(typeof input!=='string'||!input||input.length>100000)return null;
 const helper=process.env.KANTON_TOKEN_HELPER;
 if(!helper||!isAbsolute(helper))return null;
 const result=spawnSync(helper,[operation],{input,encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:128000});
 if(result.status!==0||result.error){
  if(process.env.KANTON_DESKTOP_FIXTURE==='1')console.warn('Native credential vault diagnostic:',result.status??result.error?.code??'unknown');
  return null;
 }
 return result.stdout.trim()||null;
}
export const protectToken=token=>run('--protect-token',token);
export const revealToken=value=>run('--reveal-token',value);
