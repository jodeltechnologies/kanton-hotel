'use strict';
const $=id=>document.getElementById(id);let current=null,busy=false,serverMode='local-staging',hotel={};
const message=t=>{$('message').textContent=t};
const cash=n=>Number(n).toLocaleString('en-GB')+' FCFA';
const day=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Africa/Douala',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e};
async function api(path,body){
 const res=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const result=await res.json();if(!res.ok)throw Error(result.error??'Request failed');return result;
}
function button(text,fn){const b=el('button',text);b.type='button';b.addEventListener('click',fn);return b}
async function operate(action,input){
 if(busy)return;busy=true;message('');
 try{
   const result=await api('/operations',{id:crypto.randomUUID(),action,input});await load();
   if(action==='cash')await showReceipt(result.id);
   message(serverMode==='production'?'Saved locally.':'Saved locally. This is a test record.');
 }catch(e){message(e.message+' If the connection was interrupted, refresh and inspect the record before retrying.');}
 finally{busy=false;}
}
async function showReceipt(id){
 const r=await api('/receipt/'+id),p=r.payment,b=r.reservation,d=$('receiptDetails');d.replaceChildren();
 const header=el('header',undefined,'receipt-header');
 const logo=el('img');logo.src='/logo.png';logo.alt='KANTON';logo.className='receipt-logo';
 header.append(logo,el('h1',hotel.name??'KANTON HOTEL V.I.P.'),el('div',hotel.address??'Krammer Avenue, Kumba'),el('h2',serverMode==='production'?'PAYMENT RECEIPT':'TEST PAYMENT RECEIPT'),el('div','No. '+p.receipt_no),el('div',new Date(p.created_at).toLocaleString('en-GB',{timeZone:'Africa/Douala'})));
 const details=el('section',undefined,'receipt-details');
 for(const [k,v] of Object.entries({'Guest':b.guest_name,'Phone':b.guest_phone,'Booking':b.code,'Room':b.room_label+' ('+b.room_name+')','Arrival':b.check_in,'Departure':b.check_out,'Stay':b.nights+' night(s)','Booked':'At the desk'}))details.append(el('div',k+': '+v));
 const charges=el('section',undefined,'receipt-items'),item=el('div',undefined,'receipt-item');
 charges.append(el('h3','Charges'));item.append(el('b','Room '+b.room_label),el('div',b.nights+' night(s) × '+cash(b.room_price)),el('b',cash(b.room_total),'receipt-value'));charges.append(item);
 const totals=el('section',undefined,'receipt-totals');
 for(const [k,v] of Object.entries({'Total stay':b.total,'Received now':p.amount,'Total received':b.paid,'Balance due':b.total-b.paid})){const row=el('div',undefined,'receipt-line strong');row.append(el('span',k),el('b',cash(v),'receipt-value'));totals.append(row)}
 totals.append(el('div','Method: '+p.method));
 const footer=el('footer',undefined,'receipt-footer');footer.append(el('p','Served by '+p.taken_by_name),el('p',serverMode==='production'?'': 'TEST ONLY · NOT VALID FOR PAYMENT'),el('p','Thank you for choosing KANTON HOTEL V.I.P.'));
 d.append(header,details,charges,totals,footer);
 $('receipt').hidden=false;$('receipt').scrollIntoView();
}

async function load(){
 const data=await api('/desk');current=data;
 const health=await api('/health');serverMode=health.mode;hotel=health.hotel??{};const live=serverMode==='production';$('mode').textContent=(live?'KANTON · ':'Test records only · ')+(health.cloudSync?(health.state==='idle'?'Online · synchronised':health.state==='unreachable'?'Local mode · pending sync':health.state):'Local only');const role=data.actor.role;
 $('login').hidden=true;$('desk').hidden=false;$('logout').hidden=false;
 $('staff').textContent=data.actor.name+' · '+role;
 $('bookingSection').hidden=role==='housekeeping';
 $('roomsCount').textContent=data.rooms.length;
 $('availableCount').textContent=data.rooms.filter(r=>r.status==='available').length;
 $('inHouseCount').textContent=data.rooms.filter(r=>r.status==='occupied').length;
 try{$('pendingCount').textContent=(await api('/pending')).length}catch{$('pendingCount').textContent='—'}
 const select=$('bookForm').elements.roomId,previous=select.value;select.replaceChildren();
 for(const r of data.rooms.filter(r=>r.active&&['available','occupied'].includes(r.status))){const opt=el('option',r.number+' · '+cash(r.price));opt.value=r.id;select.append(opt)}
 if([...select.options].some(o=>o.value===previous))select.value=previous;
 const list=$('reservations');list.replaceChildren();
 if(!data.reservations.length)list.append(el('p','No reservations yet.'));
 for(const r of [...data.reservations].reverse()){
  const item=el('article',undefined,'booking');
  item.append(el('strong',r.guest_name+' · Room '+r.room_label),el('div',r.code+' · '+r.status,'muted'),el('div',r.check_in+' to '+r.check_out,'muted'),el('div','Total '+cash(r.total)+' · Balance '+cash(r.total-r.paid)));
  const actions=el('div',undefined,'actions');
  if(!['checked_out','cancelled','no_show'].includes(r.status)&&r.total>r.paid)actions.append(button('Record cash',()=>{const value=prompt('Amount received in FCFA',String(r.total-r.paid));if(value!==null)operate('cash',{id:r.id,amount:Number(value)})}));
  if(r.status==='confirmed'&&role!=='cashier')actions.append(button('Check in',()=>{const idNumber=prompt(serverMode==='production'?'Enter the identification number':'Enter a fictitious identification number for this test');if(idNumber)operate('checkin',{id:r.id,idNumber})}));
  if(r.status==='checked_in'&&role!=='cashier')actions.append(button('Check out',()=>operate('checkout',{id:r.id})));
  if(['manager','owner'].includes(role)&&r.status==='held'&&!r.paid)actions.append(button('Cancel',()=>{if(confirm(serverMode==='production'?'Cancel this reservation?':'Cancel this test reservation?'))operate('cancel',{id:r.id})}));
  item.append(actions);list.append(item);
 }
 const rooms=$('rooms');rooms.replaceChildren();
 for(const r of data.rooms){const item=el('article',undefined,'room');item.append(el('strong','Room '+r.number),el('p',r.status,'muted'),el('div',cash(r.price)));
 if(role!=='cashier'&&r.status!=='occupied'){const s=el('select');for(const state of ['available','cleaning','maintenance']){let o=el('option',state);o.value=state;s.append(o)}s.value=r.status;s.addEventListener('change',()=>operate('room',{id:r.id,status:s.value}));item.append(s)}
 rooms.append(item);}
}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();message('');try{await api('/login',Object.fromEntries(new FormData(e.target)));e.target.reset();await load()}catch(err){message(err.message)}});
$('bookForm').addEventListener('submit',e=>{e.preventDefault();const input=Object.fromEntries(new FormData(e.target));input.guests=Number(input.guests);if(input.roomRate==='')delete input.roomRate;else input.roomRate=Number(input.roomRate);operate('book',input)});
$('refresh').addEventListener('click',()=>load().catch(e=>message(e.message)));
$('logout').addEventListener('click',async()=>{await api('/logout',{});$ ('receipt').hidden=true;$('desk').hidden=true;$('logout').hidden=true;$('login').hidden=false;message('');});
$('paper').addEventListener('change',()=>{$('receipt').dataset.paper=$('paper').value;});
$('print').addEventListener('click',async()=>{try{await $('receiptDetails').querySelector('img')?.decode()}catch{}await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));window.print()});$('closeReceipt').addEventListener('click',()=>$('receipt').hidden=true);
$('bookForm').elements.checkIn.value=day();$('bookForm').elements.checkOut.value=new Date(Date.parse(day()+'T00:00:00Z')+86400000).toISOString().slice(0,10);
load().catch(()=>{});
