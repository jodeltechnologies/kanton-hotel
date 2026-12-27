import {randomBytes,createHash} from 'node:crypto';
import {mkdirSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
const [dirArg,environment]=process.argv.slice(2);
if(!dirArg||!['staging','production'].includes(environment))throw Error('Invalid device environment');
const dir=resolve(dirArg);mkdirSync(dir,{recursive:true});
const config=join(dir,'device-private.json'),manifest=join(dir,'device-registration.json');
let token;
if(existsSync(config)){const c=JSON.parse(readFileSync(config,'utf8'));if(c.environment!==environment)throw Error('Device environment mismatch');token=c.token;}
else{token=randomBytes(32).toString('base64url');writeFileSync(config,JSON.stringify({environment,token}),{mode:0o600,flag:'wx'});}
if(!existsSync(manifest))writeFileSync(manifest,JSON.stringify({mode:'canonical-'+environment,tokenHash:createHash('sha256').update(token).digest('hex')},null,2),{flag:'wx',mode:0o600});
console.log('Registration file: '+manifest);
console.log('Share ONLY device-registration.json. Keep device-private.json private.');
