// Synthetic only: never use the production database or real guest data.
import { getStore, seedCredential } from './runtime.mjs';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
if(process.env.KANTON_DESKTOP_FIXTURE!=='1'||existsSync(process.env.KANTON_DESKTOP_DB??''))throw Error('Fixture must target a fresh database');
const password=process.env.KANTON_FIXTURE_PASSWORD;
if(!password||password.length<14)throw Error('Supply a disposable fixture password');
const s=getStore(),staffId=randomUUID(),now=new Date().toISOString();
const room=(number,price)=>({id:randomUUID(),number,name:'Synthetic room '+number,category:'standard',price,floor:1,capacity:2,bed:'1 queen bed',description:'Test room',amenities:[],photos:['bed'],videos:[],status:'available',active:true,created_at:now});
s.installSnapshot({settings:[{id:1,hotel_name:'KANTON HOTEL V.I.P. (TEST)',tagline:'Synthetic test only',address:'Test address',po_box:'',phone:'000000000',whatsapp:'',email:'',checkout_time:'12:00',currency:'FCFA',momo_number:'',momo_name:'',momo_pattern:'',advance_percent:40,hold_hours:6,arrival_grace_hours:24,cancel_window_hours:24,strike_limit:2,policy_text:'Test policy',owner_name:'Test Owner',owner_phone:'',mail_from:'',updated_at:now}],staff:[{id:staffId,username:'synthetic-owner',full_name:'Synthetic Owner',role:'owner',active:true,phone:'',last_login:null,created_at:now}],rooms:[room('TEST-101',20000),room('TEST-102',25000)],menu_items:[{id:randomUUID(),name:'Test meal',price:1500,category:'Main dishes',description:'',available:true,sort_order:0}],reservations:[],payments:[],blacklist:[]},0);
seedCredential(s,'synthetic-owner@example.invalid',staffId,password);
s.close();
