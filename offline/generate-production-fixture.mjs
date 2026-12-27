import {LocalStore} from './local-store.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {digestOperation} from './sync-worker.mjs';
// Generate SQL fixtures for the isolated production-shaped staging DB.
// Does not connect to a database or include live records.
const qq=s=>"'"+String(s).replaceAll("'","''")+"'";
const room={id:randomUUID(),number:'TEST-'+randomUUID().slice(0,8),name:'Synthetic room',category:'standard',price:12000,floor:1,capacity:2,bed:'1 queen bed',description:'',amenities:[],photos:['bed'],videos:[],status:'available',active:true,created_at:'2026-12-21T09:00:00.000Z'};
const actor=randomUUID(),hash=createHash('sha256').update(randomUUID()).digest('hex');
const local=new LocalStore(':memory:');local.bootstrap({rooms:[room]});local.enroll({id:actor,username:'stage',name:'Synthetic Manager',role:'manager',password:'fake-password-1234'});
const token=local.login('stage','fake-password-1234');
const r=local.execute(token,randomUUID(),'book',{roomId:room.id,checkIn:'2026-12-27',checkOut:'2026-12-28',guestName:'Synthetic test',guestPhone:'600000000',guests:1});
local.execute(token,randomUUID(),'cash',{id:r.id,amount:12000});
local.execute(token,randomUUID(),'checkin',{id:r.id,idNumber:'TEST-ONLY'});
local.execute(token,randomUUID(),'checkout',{id:r.id});
local.execute(token,randomUUID(),'room',{id:room.id,status:'available'});
const ops=local.db.prepare('select * from operations order by seq').all().map(x=>({id:x.id,actor:x.actor,action:x.action,request:JSON.parse(x.request),changes:JSON.parse(x.changes),created_at:x.created_at}));
const call=o=>`public.kanton_local_apply(${qq(hash)},${qq(JSON.stringify(o))}::jsonb,${qq(digestOperation(o))})`;
const sql=`begin;
insert into public.settings(id) values(1) on conflict do nothing;
insert into public.staff(id,username,full_name,role) values(${qq(actor)},${qq('TEST-'+actor)},'Synthetic Manager','manager');
insert into public.rooms select (jsonb_populate_record(null::public.rooms,${qq(JSON.stringify(room))}::jsonb)).*;
insert into public.kanton_local_devices(actor_id,token_hash,expires_at) values(${qq(actor)},${qq(hash)},now()+interval '5 minutes');
update public.kanton_reception_control set enabled=true,ready_at=null where id=1;
do $test$ begin
if public.kanton_booking_available() is distinct from false then raise exception 'offline gate failed';end if;
perform public.kanton_reception_ready(${qq(hash)},true);
if not public.kanton_booking_available() then raise exception 'ready gate failed';end if;
perform public.kanton_reception_ready(${qq(hash)},false);
if public.kanton_booking_available() then raise exception 'not-ready gate failed';end if;
${ops.map(o=>`if ${call(o)}->>'status'<>'committed' then raise exception 'commit failed';end if;`).join('\n')}
if ${call(ops[1])}->>'status'<>'committed' then raise exception 'retry failed';end if;
if (select count(*) from public.payments where reservation_id=${qq(r.id)})<>1 then raise exception 'duplicate payment';end if;
if (select status from public.reservations where id=${qq(r.id)})<>'checked_out' then raise exception 'checkout failed';end if;
if (select status from public.rooms where id=${qq(room.id)})<>'available' then raise exception 'room update failed';end if;
if (public.kanton_local_snapshot(${qq(hash)})->'actor'->>'id')<>${qq(actor)} then raise exception 'snapshot actor mismatch';end if;
end $test$;
select (select count(*) from public.kanton_local_commits where actor_id=${qq(actor)}) as committed,
has_function_privilege('anon','public.kanton_local_snapshot(text)','execute') as public_snapshot,
has_function_privilege('authenticated','public.kanton_local_apply(text,jsonb,text)','execute') as client_apply;
rollback;`;
local.close();process.stdout.write(sql);
