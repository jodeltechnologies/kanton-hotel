import { LocalStore } from './local-store.mjs';
import { randomUUID,randomBytes } from 'node:crypto';
import { basename,resolve } from 'node:path';
const path=resolve(process.argv[2]??'');
if(basename(path)!=='kanton-synthetic-pilot.sqlite')throw Error('Only a synthetic pilot database is supported');
const store=new LocalStore(path);
try{
 if(!store.db.prepare("SELECT value FROM meta WHERE key='initialised'").get()){
  store.bootstrap({rooms:[101,102,103,104].map((number,i)=>({id:randomUUID(),number:String(number),name:i<2?'Standard':'VIP',active:true,status:'available',price:i<2?12000:20000,capacity:2}))});
 }
 if(!store.db.prepare('SELECT id FROM staff LIMIT 1').get()){
  const password=randomBytes(18).toString('base64url');
  store.enroll({username:'pilot',name:'Synthetic Reception Manager',role:'manager',password});
  console.log('Synthetic test login (save this temporary password):\nUsername: pilot\nPassword: '+password);
 }else{console.log('Synthetic pilot already initialised. Use the existing pilot login.');}
}finally{store.close();}
