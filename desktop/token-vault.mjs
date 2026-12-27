// Windows CurrentUser DPAPI wraps refresh tokens. No passwords or plaintext
// tokens are written to disk, and no token is passed through a shell argument.
import { spawnSync } from 'node:child_process';
const protectScript='$v=[Console]::In.ReadToEnd();$s=ConvertTo-SecureString $v -AsPlainText -Force;[Console]::Write((ConvertFrom-SecureString $s))';
const revealScript='$v=[Console]::In.ReadToEnd();$s=ConvertTo-SecureString $v;$p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s);try{[Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($p))}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p)}';
function run(script,input){
 if(process.platform!=='win32')return null;
 if(typeof input!=='string'||!input||input.length>100000)return null;
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{input,encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:128000});
 if(result.status!==0||result.error)return null;
 return result.stdout.trim()||null;
}
export const protectToken=token=>run(protectScript,token);
export const revealToken=value=>run(revealScript,value);
