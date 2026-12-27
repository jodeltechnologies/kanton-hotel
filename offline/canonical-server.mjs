// Canonical reception release candidate. Use the isolated staging endpoint
// until the production cutover is authorised and the device is registered.
import {LocalStore} from './local-store.mjs';
import {createLocalServer} from './local-server.mjs';
import {createCanonicalTransport} from './canonical-transport.mjs';
import {pullCanonical} from './production-pull.mjs';
import {syncPending} from './sync-worker.mjs';
import {readFileSync} from 'node:fs';
import {resolve,basename} from 'node:path';
import {randomBytes} from 'node:crypto';
const [dbArg,configArg]=process.argv.slice(2);
if(!dbArg||!configArg)throw Error('Usage: node canonical-server.mjs <database> <device config>');
const path=resolve(dbArg),config=JSON.parse(readFileSync(configArg,'utf8'));
const expected=config.environment==='production'?'ximnjxyyhxttokzsynzm':'hfpacajltgyemwgsjfcc';
if(!['staging','production'].includes(config.environment)||basename(path)!=='kanton-'+config.environment+'-reception.sqlite')throw Error('Invalid database/environment pairing');
const remote=createCanonicalTransport({url:'https://'+expected+'.supabase.co/functions/v1/kanton-local-sync',token:config.token});
const db=new LocalStore(path);
let state={mode:config.environment==='production'?'production':'canonical-staging',cloudSync:true,state:'initialising'};
let running=false,stopping=false;
const meta=k=>db.db.prepare('select value from meta where key=?').get(k)?.value;
if(!meta('canonical_actor')||!db.db.prepare('select id from staff limit 1').get()){
 const snap=await remote.snapshot();
 await pullCanonical(db,async()=>snap);
 const password=randomBytes(18).toString('base64url');
 db.enroll({...snap.actor,password});
 console.log('Reception login: '+snap.actor.username);
 console.log('Temporary local password (keep privately): '+password);
}
const gate=async()=>{
 if(running||stopping)return;running=true;
 try{
  // Close website bookings while uploading/pulling. Open only after every
  // local operation has been acknowledged and the complete snapshot applied.
  await remote.ready(false);
  const result=await syncPending(db,remote.apply);
  if(result.status!=='idle'){state={...state,state:result.status};if(result.reason==='device-not-authorised')db.db.prepare('update staff set active=0').run();return;}
  const pull=await pullCanonical(db,remote.snapshot);
  if(pull.status!=='pulled'){state={...state,state:'syncing'};return;}
  await remote.ready(true);
  state={...state,state:'idle',lastAttempt:new Date().toISOString()};
 }catch(e){
  state={...state,state:e.code==='DEVICE_NOT_AUTHORISED'?'device-revoked':'unreachable'};
  if(e.code==='DEVICE_NOT_AUTHORISED')db.db.prepare('update staff set active=0').run();
 }finally{running=false;}
};
const expiry=()=>{const t=Date.parse(meta('canonical_expires_at')??'');return Number.isFinite(t)&&t>Date.now();};
const access=db.staff.bind(db);
db.staff=(...args)=>{if(!expiry())throw Error('Authentication required: device authorisation expired');return access(...args);};
const login=db.login.bind(db);
db.login=(...args)=>{if(!expiry())throw Error('Authentication required: device authorisation expired');return login(...args);};
const server=createLocalServer(db,()=>({...state,hotel:JSON.parse(meta('hotel')??'{}')}));
server.listen(3840,'127.0.0.1',()=>console.log('KANTON reception: http://127.0.0.1:3840/'));
const tick=setInterval(gate,10000);void gate();
function close(){stopping=true;clearInterval(tick);server.close(()=>{const finish=async()=>{if(running)return setTimeout(finish,100);try{await remote.ready(false);}catch{}db.close();process.exit(0);};void finish();});}
process.on('SIGINT',close);process.on('SIGTERM',close);
