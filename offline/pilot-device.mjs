import {LocalStore} from './local-store.mjs';
import {randomBytes,createHash} from 'node:crypto';
import {writeFileSync,readFileSync,existsSync} from 'node:fs';
import {dirname,join,basename,resolve} from 'node:path';
const path=resolve(process.argv[2]??'');
if(basename(path)!=='kanton-synthetic-pilot.sqlite'||!existsSync(path))throw Error('Initialise synthetic pilot first');
const db=new LocalStore(path);
const secretFile=join(dirname(path),'device-private.json');
const registrationFile=join(dirname(path),'device-registration.json');
try{
  const staff=db.db.prepare("SELECT id,role FROM staff WHERE username='pilot'").get();
  if(!staff||staff.role!=='manager')throw Error('Pilot manager missing');
  const token=existsSync(secretFile)?JSON.parse(readFileSync(secretFile,'utf8')).token:randomBytes(32).toString('base64url');
  if(!existsSync(secretFile))writeFileSync(secretFile,JSON.stringify({token}),{mode:0o600,flag:'wx'});
  if(!existsSync(registrationFile)){
    if(db.list('reservations').length||db.list('payments').length)throw Error('A new registration requires a fresh synthetic pilot');
    const rooms=db.list('rooms');
    const data={mode:'synthetic-staging',actorId:staff.id,role:staff.role,tokenHash:createHash('sha256').update(token).digest('hex'),rooms};
    writeFileSync(registrationFile,JSON.stringify(data,null,2),{mode:0o600,flag:'wx'});
  }
  console.log('Pairing registration: '+registrationFile);
  console.log('Share only device-registration.json with the developer. Never share device-private.json.');
}finally{db.close();}
