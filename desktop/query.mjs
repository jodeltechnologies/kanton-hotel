import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
const ctxKey = Symbol.for("kanton.desktop.query.context");
const ctx = globalThis[ctxKey] ??= new AsyncLocalStorage();
const tables = ['settings','staff','rooms','menu_items','reservations','payments','blacklist'];
const now = () => new Date().toISOString();
const clone = v => structuredClone(v);
function defaults(table, data) {
 const base = {
  reservations:{source:'online',guest_email:'',room_name:'',room_price:0,guests:1,arrival:'afternoon',note:'',food:[],food_total:0,room_total:0,total:0,advance_percent:40,advance_due:0,paid:0,status:'held',payment_status:'unpaid',momo_ref:'',hold_until:null,id_card_type:'',id_card_number:'',checked_in_at:null,checked_in_by:'',checked_out_at:null,confirmation_sent_at:null,history:[],created_at:now(),updated_at:now()},
  payments:{method:'Mobile Money',reference:'',taken_by:null,taken_by_name:'',created_at:now()},
  rooms:{category:'standard',floor:1,capacity:2,bed:'1 queen bed',description:'',amenities:[],photos:['bed'],videos:[],status:'available',active:true,created_at:now()},
  menu_items:{category:'Main dishes',description:'',available:true,sort_order:0},
  blacklist:{name:'',strikes:0,banned:false,reason:'',last_at:now()},
 }[table];
 if(!base)throw Error('Insert is not supported for this table');
 return {...base,id:randomUUID(),...clone(data)};
}
function fail(message){throw Error(message)}
function integer(n,min=0,max=2147483647){return Number.isSafeInteger(n)&&n>=min&&n<=max}
function checkUnique(rows,keys) {for(const key of keys){const vals=rows.map(r=>r[key]);if(new Set(vals).size!==vals.length)fail('Duplicate '+key)}}
function validate(data,changes,action) {
 for(const t of ['rooms','reservations','payments','blacklist'])checkUnique(data[t],{rooms:['id','number'],reservations:['id','code'],payments:['id','receipt_no'],blacklist:['id','phone']}[t]);
 const reservations=data.reservations, rooms=data.rooms;
 const changed=new Set(changes.filter(x=>x.table==='reservations').map(x=>x.rowId));
 for(const c of changes) {
  const r=c.after;
  if(c.table==='rooms'&&r&&(!r.number||!r.name||!integer(r.price)||!integer(r.capacity,1)||!integer(r.floor,0)||!['standard','modern','vip','executive'].includes(r.category)||!['available','occupied','cleaning','maintenance'].includes(r.status)))fail('Invalid room');
  if(c.table==='menu_items'&&r&&(!r.name||!integer(r.price)))fail('Invalid menu item');
  if(c.table==='settings'&&r&&(!integer(r.advance_percent,0,100)||!integer(r.hold_hours,1,168)||!integer(r.strike_limit,1,10)))fail('Invalid hotel settings');
  if(c.table==='payments'&&r&&(!integer(r.amount,1)||!reservations.some(x=>x.id===r.reservation_id)))fail('Invalid payment');
  if(c.table==='rooms'&&c.after===null&&reservations.some(x=>x.room_id===c.rowId))fail('Room has booking history; deactivate it instead');
  if(c.table==='reservations'&&r) {
   const old=c.before;
   if(!r.guest_name||!r.guest_phone||!integer(r.nights,1)||!integer(r.guests,1)||!integer(r.room_price)||!integer(r.total,1)||r.total!==r.room_total+r.food_total||r.room_total!==r.room_price*r.nights||!Array.isArray(r.food)||r.food_total!==r.food.reduce((n,f)=>n+f.price*f.qty,0)||!integer(r.paid)||r.paid>r.total)fail('Invalid booking totals');
   const stay=(Date.parse(r.check_out)-Date.parse(r.check_in))/86400000;if(stay!==r.nights)fail('Invalid booking dates');
   if(r.paid!==data.payments.filter(p=>p.reservation_id===r.id).reduce((sum,p)=>sum+p.amount,0))fail('Payment ledger mismatch');
   if(action==='checkIn'&&(!['held','confirmed'].includes(old?.status)||!r.id_card_number||!rooms.some(x=>x.id===r.room_id&&x.status==='occupied')))fail('Check-in requires a valid reservation and room');
   if(action==='checkOut'&&old?.status!=='checked_in')fail('Guest is not in house');
   if(['markNoShow','cancelBooking'].includes(action)&&!['held','confirmed'].includes(old?.status))fail('Reservation is closed');
  }
 }
 for(const r of reservations.filter(r=>changed.has(r.id)&&['confirmed','checked_in'].includes(r.status))) {
  if(reservations.some(q=>q.id!==r.id&&q.room_id===r.room_id&&['confirmed','checked_in'].includes(q.status)&&q.check_in<r.check_out&&q.check_out>r.check_in)) fail('Room already reserved for those dates');
  if(r.status==='checked_in'&&reservations.some(q=>q.id!==r.id&&q.room_id===r.room_id&&q.status==='checked_in'))fail('Room already occupied');
 }
 if(action==='setRoomStatus')for(const c of changes)if(c.table==='rooms'&&c.after&&reservations.some(r=>r.room_id===c.rowId&&r.status==='checked_in'))fail('Room is occupied');
}
function splitFields(s){return s.split(/,(?![^()]*\))/).map(x=>x.trim())}
function projection(row,fields,read) {
 if(!fields||fields==='*')return clone(row);
 const p={};for(const f of splitFields(fields)){if(f==='*')Object.assign(p,clone(row));else if(f==='reservations(code, guest_name)'||f==='reservations(code,guest_name)'){const r=read('reservations').find(x=>x.id===row.reservation_id);p.reservations=r?{code:r.code,guest_name:r.guest_name}:null;}else if(/^[a-z_]+$/.test(f))p[f]=clone(row[f]);else fail('Unsupported projection');}return p;
}
class Query {
 constructor(store,t){if(!tables.includes(t))fail('Unknown table');this.store=store;this.table=t;this.filters=[];this.orders=[];this.fields='*';this.kind='read';this.max=Infinity;}
 select(s='*',opts={}){this.fields=s;this.opts=opts;this.returning=true;return this}
 eq(k,v){this.filters.push(r=>r[k]===v);return this}
 neq(k,v){this.filters.push(r=>r[k]!==v);return this}
 in(k,v){this.filters.push(r=>v.includes(r[k]));return this}
 lt(k,v){this.filters.push(r=>r[k]<v);return this}
 gt(k,v){this.filters.push(r=>r[k]>v);return this}
 gte(k,v){this.filters.push(r=>r[k]>=v);return this}
 lte(k,v){this.filters.push(r=>r[k]<=v);return this}
 ilike(k,v){const expr=String(v).replace(/[.*+?^|$(){}\[\]\\]/g,'\\$&').replaceAll('%','.*').replaceAll('_','.');const re=new RegExp('^'+expr+'$','i');this.filters.push(r=>re.test(String(r[k]??'')));return this}
 order(k,opts={}){this.orders.push([k,opts.ascending!==false]);return this}
 limit(n){this.max=n;return this}
 single(){this.cardinality='one';return this}
 maybeSingle(){this.cardinality='optional';return this}
 insert(v){this.kind='insert';this.values=v;this.returning=false;return this}
 update(v){this.kind='update';this.values=v;this.returning=false;return this}
 upsert(v,opts={}){this.kind='upsert';this.values=v;this.onConflict=opts.onConflict;this.returning=false;return this}
 delete(){this.kind='delete';this.returning=false;return this}
 then(resolve,reject){return Promise.resolve().then(()=>this.execute()).then(resolve,reject)}
 execute(){
  const c=ctx.getStore();
  const read=t=>c?.store===this.store?c.data[t]:this.store.list(t);
  let selected=read(this.table).filter(r=>this.filters.every(f=>f(r)));
  if(this.kind!=='read'){
   if(!c||c.store!==this.store)fail('A verified local command is required to write');
   const put=(table,row)=>{const a=c.data[table],i=a.findIndex(r=>r.id===row.id);if(i<0)a.push(row);else a[i]=row;};
   if(this.kind==='insert'||this.kind==='upsert'){
    selected=[];for(const val of Array.isArray(this.values)?this.values:[this.values]){
     const old=this.kind==='upsert'?read(this.table).find(r=>r[this.onConflict??'id']===val[this.onConflict??'id']):null;
     const row=old?{...old,...clone(val)}:defaults(this.table,val);put(this.table,row);selected.push(row);
     if(this.table==='payments'){
      const r=read('reservations').find(r=>r.id===row.reservation_id);
      if(!r||row.amount<=0||row.amount>r.total-r.paid||['checked_out','cancelled','no_show'].includes(r.status))fail('Invalid payment');
      const paid=read('payments').filter(p=>p.reservation_id===r.id).reduce((sum,p)=>sum+p.amount,0);
      put('reservations',{...r,paid,status:r.status==='held'&&paid>=r.advance_due?'confirmed':r.status,payment_status:paid>=r.total?'settled':paid>=r.advance_due&&paid>0?'confirmed':paid>0?'part':'unpaid',updated_at:now()});
     }
    }
   }else if(this.kind==='update'){selected=selected.map(r=>({...r,...clone(this.values)}));selected.forEach(r=>put(this.table,r))}
   else if(this.kind==='delete')c.data[this.table]=read(this.table).filter(r=>!selected.some(s=>s.id===r.id));
   if(!this.returning)return {data:null,error:null,count:null};
  }
  const count=selected.length;
  selected.sort((a,b)=>{for(const [key,asc] of this.orders){const x=a[key],y=b[key];if(x!==y)return (x<y?-1:1)*(asc?1:-1);}return 0});
  const out=selected.slice(0,this.max).map(r=>projection(r,this.fields,read));
  if(this.cardinality==='one'||this.cardinality==='optional'){
   if(out.length===1)return {data:out[0],error:null,count:this.opts?.count?count:null};
   if(out.length===0&&this.cardinality==='optional')return {data:null,error:null,count:null};
   return {data:null,error:{message:'Expected one record'},count:null};
  }
  return {data:this.opts?.head?null:out,error:null,count:this.opts?.count?count:null};
 }
}
export const localClient = store => ({
 from:table=>new Query(store,table),
 auth:{admin:new Proxy({}, {get:()=>async()=>({data:{user:null},error:{message:'This account operation requires an online administrator connection.'}})})},
 storage:{from:()=>({upload:async()=>({error:{message:'Media upload requires an internet connection.'}}),remove:async()=>({error:{message:'Media changes require an internet connection.'}}),getPublicUrl:()=>({data:{publicUrl:''}})})}
});
const lockKey=Symbol.for("kanton.desktop.query.lock");
const lock=globalThis[lockKey] ??= {tail:Promise.resolve()};
export async function withLocalLock(fn){
 const previous=lock.tail;let release;lock.tail=new Promise(r=>release=r);await previous;
 try{return await fn()}finally{release()}
}
export async function runLocalCommand(store,actor,action,fn){
 // Commands are serialised; reads outside the action see only committed records.
 return withLocalLock(async()=>{
  const generation=store.generation();
  const original=Object.fromEntries(tables.map(t=>[t,store.list(t)])), data=clone(original);
  let result,redirect;
  try{result=await ctx.run({store,data},async()=>await fn());}catch(e){if(typeof e?.digest==='string'&&e.digest.startsWith('NEXT_REDIRECT;'))redirect=e;else throw e;}
  const changes=[];
  for(const t of tables){
   const before=new Map(original[t].map(r=>[String(r.id),r])),after=new Map(data[t].map(r=>[String(r.id),r]));
   for(const id of new Set([...before.keys(),...after.keys()])){
    const a=before.get(id)??null,b=after.get(id)??null;
    if(JSON.stringify(a)!==JSON.stringify(b))changes.push({table:t,rowId:id,before:a,after:b});
   }
  }
  // An error return or error redirect must not persist a partial action.
  if(changes.length&&!result?.error&&!(redirect&&/(?:paymentError|editError|needid|denied)=/.test(redirect.digest))){
   if(store.generation()!==generation)fail("Hotel records changed during this operation. Please retry.");
   validate(data,changes,action);store.commit({id:randomUUID(),actor,action,changes});
  }
  if(redirect)throw redirect;
  return result;
 });
}
