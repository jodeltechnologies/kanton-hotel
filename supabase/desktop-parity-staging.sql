-- ISOLATED STAGING ONLY. Do not activate on the live hotel database.
-- Existing staff identity is verified by the Edge function. All RPCs accept
-- only the server's service role; no device registration or client secret.
begin;
create table if not exists public.blacklist (
 id uuid primary key default gen_random_uuid(), phone text not null unique,
 name text not null default '', strikes int not null default 0,
 banned boolean not null default false, reason text not null default '',
 last_at timestamptz not null default now());
alter table public.blacklist enable row level security;
revoke all on public.blacklist from public,anon,authenticated;
grant select,insert,update,delete on public.blacklist to service_role;

create table if not exists public.kanton_parity_commits(
 id uuid primary key, actor uuid not null, digest text not null,
 command jsonb not null, applied_at timestamptz not null default now());
alter table public.kanton_parity_commits enable row level security;
revoke all on public.kanton_parity_commits from public,anon,authenticated;
grant select,insert on public.kanton_parity_commits to service_role;

create table if not exists public.kanton_parity_control(
 id int primary key check(id=1), enabled boolean not null default false,
 ready_at timestamptz, ready_actor uuid);
insert into public.kanton_parity_control(id) values(1) on conflict do nothing;
alter table public.kanton_parity_control enable row level security;
revoke all on public.kanton_parity_control from public,anon,authenticated;
grant select,update on public.kanton_parity_control to service_role;

create or replace function public.kanton_parity_staff(p_actor uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 select to_jsonb(s) from public.staff s where s.id=p_actor and s.active
$$;

create or replace function public.kanton_parity_snapshot(p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare role_name text;
begin
 select role into role_name from public.staff where id=p_actor and active;
 -- Housekeeping must not download hotel-wide guest and payment data.
 if role_name is null or role_name not in ('owner','manager','receptionist','cashier') then
  raise exception 'staff-snapshot-denied' using errcode='42501';
 end if;
 return jsonb_build_object('status','complete','snapshot',jsonb_build_object(
  'settings',(select coalesce(jsonb_agg(to_jsonb(s)-'kiosk_pin'),'[]') from public.settings s),
  'rooms',(select coalesce(jsonb_agg(to_jsonb(r)),'[]') from public.rooms r),
  'menu_items',(select coalesce(jsonb_agg(to_jsonb(m)),'[]') from public.menu_items m),
  'reservations',(select coalesce(jsonb_agg(to_jsonb(r)),'[]') from public.reservations r),
  'payments',(select coalesce(jsonb_agg(to_jsonb(p)),'[]') from public.payments p),
  'staff',(select coalesce(jsonb_agg(to_jsonb(s)),'[]') from public.staff s),
  'blacklist',(select coalesce(jsonb_agg(to_jsonb(b)),'[]') from public.blacklist b)
 ));
end $$;

create or replace function public.kanton_parity_available()
returns boolean language sql stable security invoker set search_path='' as $$
 select coalesce((select not c.enabled or (coalesce(c.ready_at>now()-interval '30 seconds',false) and exists(
 select 1 from public.staff s where s.id=c.ready_actor and s.active and s.role in ('owner','manager','receptionist'))) from public.kanton_parity_control c where c.id=1),false)
$$;
create or replace function public.kanton_parity_ready(p_actor uuid,p_ready boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.staff where id=p_actor and active and role in ('owner','manager','receptionist')) then
  raise exception 'staff-heartbeat-denied' using errcode='42501';
 end if;
 update public.kanton_parity_control set ready_at=case when p_ready then clock_timestamp() else null end,ready_actor=p_actor where id=1;
 return true;
end $$;

-- Allows public unpaid booking holds only when reception is ready. Once
-- activated, the local command gateway is the only writer of money and
-- operational room/reservation state. Gate is inert until a supervised cutover.
create or replace function public.kanton_parity_write_guard()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.kanton_parity_control where id=1 and enabled)
    or current_setting('kanton.parity_write',true)='yes' then
   if tg_op='DELETE' then return old; else return new; end if;
 end if;
 if tg_table_name='reservations' and tg_op='INSERT' then
  if new.source in ('online','kiosk') and new.status='held' and new.paid=0
     and new.payment_status='unpaid' and public.kanton_parity_available() then return new; end if;
  raise exception 'reception-offline-call-hotel';
 end if;
 if tg_table_name='reservations' and tg_op='UPDATE' and old.source in ('online','kiosk')
   and old.status='held' and old.paid=0 and new.status in ('held','cancelled')
   and new.payment_status in ('unpaid','reported')
   and (to_jsonb(new)-array['status','payment_status','momo_ref','updated_at','history','confirmation_sent_at'])
     =(to_jsonb(old)-array['status','payment_status','momo_ref','updated_at','history','confirmation_sent_at']) then
  return new;
 end if;
 raise exception 'use-local-reception';
end $$;

-- The command gateway first locks and compares every affected row, then
-- validates transitions/permissions/ledger against the original schema. Any
-- exception rolls back the entire transaction including the idempotency record.
create or replace function public.kanton_parity_apply(p_actor uuid,p_command jsonb,p_digest text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='5s' as $$
declare
 id_arg uuid; act text; changes jsonb; role_name text; full_name_arg text;
 c jsonb; t text; rid text; b jsonb; a jsonb; db_row jsonb; norm_b jsonb; norm_a jsonb;
 normalized jsonb:='[]'; seen text[]:='{}'; allowed text[]; cols text;
 previous public.kanton_parity_commits%rowtype;
 r public.reservations%rowtype; nr public.reservations%rowtype;
 pay public.payments%rowtype; rm public.rooms%rowtype; nrm public.rooms%rowtype;
 cfg public.settings%rowtype; blk public.blacklist%rowtype; nblk public.blacklist%rowtype;
 rc jsonb; pc jsonb; bc jsonb; dc jsonb; n int; room_count int;
 target_status text; expected_paid int; expected_status text; expected_payment text;
 food_sum bigint; line jsonb; phone_norm text; old_strikes int;
begin
 if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>500000
    or p_digest is null or p_digest !~ '^[a-f0-9]{64}$' then raise exception 'invalid-command';end if;
 id_arg:=(p_command->>'id')::uuid; act:=p_command->>'action'; changes:=p_command->'changes';
 if id_arg is null or (p_command->>'actor')::uuid is distinct from p_actor or jsonb_typeof(changes) is distinct from 'array'
    or jsonb_array_length(changes) not between 1 and 4 then raise exception 'invalid-command';end if;
 select role,full_name into role_name,full_name_arg from public.staff where id=p_actor and active;
 if role_name is null or not (
  role_name='owner' or
  (role_name='manager' and act in ('createBooking','takePayment','checkIn','checkOut','moveRoom','markNoShow','cancelBooking','setRoomStatus','saveRoom','deleteRoom','saveFood','deleteFood','updateBlacklist','saveProfile')) or
  (role_name='receptionist' and act in ('createBooking','takePayment','checkIn','checkOut','moveRoom','setRoomStatus','saveRoom','deleteRoom','saveProfile')) or
  (role_name='cashier' and act in ('createBooking','takePayment','moveRoom','saveProfile')) or
  (role_name='housekeeping' and act in ('setRoomStatus','saveRoom','deleteRoom','saveProfile'))
 ) then raise exception 'permission-denied' using errcode='42501';end if;
 allowed:=case act
  when 'createBooking' then array['reservations'] when 'takePayment' then array['reservations','payments']
  when 'checkIn' then array['reservations','rooms'] when 'checkOut' then array['reservations','rooms']
  when 'moveRoom' then array['reservations','rooms'] when 'markNoShow' then array['reservations','blacklist']
  when 'cancelBooking' then array['reservations'] when 'setRoomStatus' then array['rooms']
  when 'saveRoom' then array['rooms'] when 'deleteRoom' then array['rooms']
  when 'saveFood' then array['menu_items'] when 'deleteFood' then array['menu_items']
  when 'updateBlacklist' then array['blacklist'] when 'saveSettings' then array['settings']
  when 'saveProfile' then array['staff'] else null end;
 if allowed is null then raise exception 'unsupported-command';end if;
 lock table public.staff,public.settings,public.rooms,public.reservations,public.payments,public.menu_items,public.blacklist,public.kanton_parity_commits in share row exclusive mode;
 -- re-check after obtaining lock (revocation could have happened meanwhile).
 if not exists(select 1 from public.staff where id=p_actor and active and role=role_name) then raise exception 'permission-denied' using errcode='42501';end if;
 select * into previous from public.kanton_parity_commits where id=id_arg;
 if found then
  if previous.actor<>p_actor or previous.digest<>p_digest or previous.command<>p_command then raise exception 'operation-id-collision';end if;
  return jsonb_build_object('status','already-applied','id',id_arg,'digest',p_digest);
 end if;
 for c in select value from jsonb_array_elements(changes) loop
  t:=c->>'table';rid:=c->>'rowId';b:=nullif(c->'before','null');a:=nullif(c->'after','null');
  if t is null or not(t=any(allowed)) or rid is null or (t||':'||rid)=any(seen)
   or not(c?'before' and c?'after') or (b is null and a is null) then raise exception 'invalid-change';end if;
  if t='settings' then
   if rid<>'1' or (a?'kiosk_pin') or (b?'kiosk_pin') then raise exception 'invalid-settings';end if;
  else perform rid::uuid;end if;
  seen:=array_append(seen,t||':'||rid);
  if (a is not null and a->>'id' is distinct from rid) or (b is not null and b->>'id' is distinct from rid) then raise exception 'row-id-mismatch';end if;
  execute format('select to_jsonb(x) from public.%I x where x.id::text=$1',t) into db_row using rid;
  if t='settings' then db_row:=db_row-'kiosk_pin';end if;
  norm_b:=null;norm_a:=null;
  if b is not null then
   execute format('select to_jsonb(jsonb_populate_record(null::public.%I,$1))',t) into norm_b using b;
   if t='settings' then norm_b:=norm_b-'kiosk_pin';end if;
  end if;
  if db_row is distinct from norm_b then return jsonb_build_object('status','conflict','id',id_arg,'reason','row-changed');end if;
  if a is not null then
   execute format('select to_jsonb(jsonb_populate_record(null::public.%I,$1))',t) into norm_a using a;
   if t='settings' then norm_a:=norm_a-'kiosk_pin';end if;
   if (select array_agg(key order by key) from jsonb_object_keys(a) key) is distinct from
      (select array_agg(key order by key) from jsonb_object_keys(norm_a) key) then raise exception 'incomplete-or-unknown-fields';end if;
  end if;
  normalized:=normalized||jsonb_build_array(jsonb_build_object('table',t,'rowId',rid,'before',norm_b,'after',norm_a));
 end loop;
 select * into cfg from public.settings where id=1;
 select value into rc from jsonb_array_elements(normalized) where value->>'table'='reservations';
 select value into pc from jsonb_array_elements(normalized) where value->>'table'='payments';
 select value into bc from jsonb_array_elements(normalized) where value->>'table'='blacklist';
 select count(*) into room_count from jsonb_array_elements(normalized) where value->>'table'='rooms';
 n:=jsonb_array_length(normalized);
 if rc is not null then
  if (select count(*) from jsonb_array_elements(normalized) where value->>'table'='reservations')<>1 or rc->'after'='null' then raise exception 'invalid-reservation-change';end if;
  r:=jsonb_populate_record(null::public.reservations,nullif(rc->'before','null'));
  nr:=jsonb_populate_record(null::public.reservations,rc->'after');
  if nr.guest_name is null or length(trim(nr.guest_name))=0 or length(regexp_replace(nr.guest_phone,'[^0-9]','','g'))<8
    or nr.nights<>nr.check_out-nr.check_in or nr.nights<1 or nr.guests<1 or nr.room_price<0
    or nr.room_total<>nr.room_price::bigint*nr.nights or nr.total<>nr.room_total::bigint+nr.food_total or nr.total<=0
    or nr.paid<0 or nr.paid>nr.total or nr.advance_percent not between 0 and 100
    or nr.advance_due<>round(nr.total::numeric*nr.advance_percent/100) or jsonb_typeof(nr.food)<>'array'
    or jsonb_typeof(nr.history)<>'array' then raise exception 'invalid-reservation-totals';end if;
  select coalesce(sum((v->>'price')::bigint*(v->>'qty')::int),0) into food_sum from jsonb_array_elements(nr.food) v;
  if food_sum<>nr.food_total or exists(select 1 from jsonb_array_elements(nr.food) v where (v->>'qty')::int not between 1 and 100 or (v->>'price')::int<0) then raise exception 'invalid-food-totals';end if;
  select * into rm from public.rooms where id=nr.room_id;
  if nr.status in ('confirmed','checked_in') and exists(select 1 from public.reservations q where q.id<>nr.id and q.room_id=nr.room_id and q.status in ('confirmed','checked_in') and q.check_in<nr.check_out and q.check_out>nr.check_in) then
   return jsonb_build_object('status','conflict','id',id_arg,'reason','room-overlap');
  end if;
  if nr.status='checked_in' and exists(select 1 from public.reservations q where q.id<>nr.id and q.room_id=nr.room_id and q.status='checked_in') then return jsonb_build_object('status','conflict','id',id_arg,'reason','room-occupied');end if;
  select coalesce(sum(amount),0) into expected_paid from public.payments where reservation_id=nr.id;
  if act<>'takePayment' and nr.paid<>expected_paid then raise exception 'ledger-mismatch';end if;
 end if;
 if act='createBooking' then
  if n<>1 or rc is null or rc->'before'<>'null' or nr.source not in ('walk-in','kiosk') or nr.status<>'held'
   or nr.paid<>0 or nr.payment_status<>'unpaid' or nr.confirmation_sent_at is not null or nr.checked_in_at is not null or nr.checked_out_at is not null
   or rm.id is null or not rm.active or rm.status in ('cleaning','maintenance') or nr.guests>rm.capacity
   or nr.room_label<>rm.number or nr.room_name<>rm.name or nr.advance_percent<>cfg.advance_percent
   or (nr.source='kiosk' and nr.room_price<>rm.price)
   or exists(select 1 from public.reservations q where q.room_id=nr.room_id and q.status in ('confirmed','checked_in') and q.check_in<nr.check_out and q.check_out>nr.check_in)
   or exists(select 1 from jsonb_array_elements(nr.food) v where not exists(select 1 from public.menu_items m where m.id=(v->>'id')::uuid and m.available and m.price=(v->>'price')::int and m.name=v->>'name'))
   then raise exception 'invalid-new-booking';end if;
 elsif act='takePayment' then
  if n<>2 or rc is null or pc is null or rc->'before'='null' or pc->'before'<>'null' or pc->'after'='null' then raise exception 'invalid-payment-command';end if;
  pay:=jsonb_populate_record(null::public.payments,pc->'after');
  if pay.reservation_id<>r.id or pay.taken_by is distinct from p_actor or pay.taken_by_name<>full_name_arg or pay.amount<=0
   or r.status in ('cancelled','no_show','checked_out') or r.paid<>expected_paid or pay.amount>r.total-r.paid
   or (r.status='held' and exists(select 1 from public.reservations q where q.id<>r.id and q.room_id=r.room_id and q.status in ('confirmed','checked_in') and q.check_in<r.check_out and q.check_out>r.check_in))
   then raise exception 'invalid-payment';end if;
  expected_paid:=expected_paid+pay.amount;
  expected_status:=case when r.status='held' and expected_paid>=r.advance_due then 'confirmed' else r.status end;
  expected_payment:=case when expected_paid>=r.total then 'settled' when expected_paid>=r.advance_due then 'confirmed' else 'part' end;
  if nr.paid<>expected_paid or nr.status<>expected_status or nr.payment_status<>expected_payment or
    ((rc->'after')-array['paid','status','payment_status','updated_at','history'])<>((rc->'before')-array['paid','status','payment_status','updated_at','history']) then raise exception 'invalid-payment-transition';end if;
 elsif act in ('checkIn','checkOut','cancelBooking','markNoShow') then
  if rc is null or rc->'before'='null' then raise exception 'missing-reservation';end if;
  target_status:=case act when 'checkIn' then 'checked_in' when 'checkOut' then 'checked_out' when 'cancelBooking' then 'cancelled' else 'no_show' end;
  if nr.status<>target_status or (act='checkOut' and r.status<>'checked_in') or (act<>'checkOut' and r.status not in ('held','confirmed')) then raise exception 'invalid-status-transition';end if;
  allowed:=case act when 'checkIn' then array['status','id_card_type','id_card_number','checked_in_at','checked_in_by','updated_at','history']
    when 'checkOut' then array['status','checked_out_at','updated_at','history'] else array['status','updated_at','history'] end;
  if ((rc->'after')-allowed)<>((rc->'before')-allowed) then raise exception 'unrelated-reservation-change';end if;
  if act='checkIn' and (length(trim(nr.id_card_number))=0 or nr.checked_in_by<>full_name_arg or nr.checked_in_at is null) then raise exception 'checkin-id-required';end if;
  if act='checkOut' and nr.checked_out_at is null then raise exception 'checkout-time-required';end if;
  if act in ('checkIn','checkOut') then
   if rm.id is null or bc is not null or n<>1+room_count or room_count>1 then raise exception 'invalid-room-transition';end if;
   target_status:=case act when 'checkIn' then 'occupied' else 'cleaning' end;
   if room_count=0 and rm.status<>target_status then raise exception 'missing-room-transition';end if;
   for dc in select value from jsonb_array_elements(normalized) where value->>'table'='rooms' loop
    if dc->>'rowId'<>rm.id::text or dc->'after'->>'status'<>target_status or dc->'before'='null' or dc->'after'='null' or ((dc->'after')-'status')<>((dc->'before')-'status') then raise exception 'invalid-room-transition';end if;
   end loop;
  elsif act='markNoShow' then
   if n<>2 or bc is null or bc->'after'='null' then raise exception 'missing-blacklist-transition';end if;
   blk:=jsonb_populate_record(null::public.blacklist,nullif(bc->'before','null'));nblk:=jsonb_populate_record(null::public.blacklist,bc->'after');
   phone_norm:=regexp_replace(regexp_replace(r.guest_phone,'[^0-9]','','g'),'^237','');
   old_strikes:=coalesce(blk.strikes,0);
   if nblk.phone<>phone_norm or nblk.name<>r.guest_name or nblk.strikes<>old_strikes+1
    or nblk.banned is distinct from (coalesce(blk.banned,false) or old_strikes+1>=cfg.strike_limit)
    or (blk.id is not null and blk.phone<>nblk.phone) then raise exception 'invalid-blacklist-transition';end if;
  elsif n<>1 then raise exception 'invalid-cancel-change';end if;
 elsif act='moveRoom' then
  if rc is null or rc->'before'='null' or r.status not in ('held','confirmed','checked_in') or rm.id is null or room_count>2 or n<>room_count+1 then raise exception 'invalid-room-move';end if;
  expected_status:=case when r.status='held' and r.paid>0 and r.paid>=nr.advance_due then 'confirmed' else r.status end;
  expected_payment:=case when r.paid>=nr.total then 'settled' when r.paid>0 and r.paid>=nr.advance_due then 'confirmed' when r.paid>0 then 'part' when r.payment_status='reported' then 'reported' else 'unpaid' end;
  if nr.status<>expected_status or nr.payment_status<>expected_payment or nr.room_label<>rm.number or nr.room_name<>rm.name or
   (nr.room_id<>r.room_id and (not rm.active or rm.status in ('cleaning','maintenance') or nr.guests>rm.capacity))
   or ((rc->'after')-array['room_id','room_label','room_name','room_price','room_total','total','advance_due','status','payment_status','history','updated_at'])<>((rc->'before')-array['room_id','room_label','room_name','room_price','room_total','total','advance_due','status','payment_status','history','updated_at'])
   or exists(select 1 from public.reservations q where q.id<>r.id and q.room_id=nr.room_id and q.status in ('confirmed','checked_in') and q.check_in<nr.check_out and q.check_out>nr.check_in) then raise exception 'invalid-room-move';end if;
  if r.status='checked_in' and nr.room_id<>r.room_id then
   for dc in select value from jsonb_array_elements(normalized) where value->>'table'='rooms' loop
    if dc->'before'='null' or dc->'after'='null' or ((dc->'after')-'status')<>((dc->'before')-'status') or not (
     (dc->>'rowId'=r.room_id::text and dc->'after'->>'status'='cleaning') or (dc->>'rowId'=nr.room_id::text and dc->'after'->>'status'='occupied')) then raise exception 'invalid-room-move-status';end if;
   end loop;
   if not exists(select 1 from jsonb_array_elements(normalized) v where v->>'table'='rooms' and v->>'rowId'=nr.room_id::text and v->'after'->>'status'='occupied') and rm.status<>'occupied' then raise exception 'missing-new-room-transition';end if;
   if not exists(select 1 from jsonb_array_elements(normalized) v where v->>'table'='rooms' and v->>'rowId'=r.room_id::text and v->'after'->>'status'='cleaning') and exists(select 1 from public.rooms where id=r.room_id and status<>'cleaning') then raise exception 'missing-old-room-transition';end if;
  elsif room_count<>0 then raise exception 'unexpected-room-change';end if;
 else
  if n<>1 then raise exception 'one-record-required';end if;
  dc:=normalized->0;b:=nullif(dc->'before','null');a:=nullif(dc->'after','null');t:=dc->>'table';rid:=dc->>'rowId';
  if act in ('deleteRoom','deleteFood') then
   if b is null or a is not null or (act='deleteRoom' and exists(select 1 from public.reservations where room_id=rid::uuid)) then raise exception 'invalid-delete';end if;
  elsif a is null then raise exception 'unexpected-delete';end if;
  if act='setRoomStatus' then
   if b is null or (a-'status')<>(b-'status') or exists(select 1 from public.reservations where room_id=rid::uuid and status='checked_in') then raise exception 'invalid-room-status';end if;
  elsif act='saveRoom' then
   nrm:=jsonb_populate_record(null::public.rooms,a);
   if nrm.capacity<1 or nrm.floor<0 or length(trim(nrm.number))=0 or length(trim(nrm.name))=0 or
      (b is not null and (a->'created_at')<>(b->'created_at')) or
      (nrm.status<>'occupied' and exists(select 1 from public.reservations where room_id=nrm.id and status='checked_in')) then raise exception 'invalid-room';end if;
  elsif act='saveFood' then
   if length(trim(a->>'name'))=0 or (a->>'price')::int<0 then raise exception 'invalid-menu-item';end if;
  elsif act='saveProfile' then
   if b is null or rid<>p_actor::text or (a-array['full_name','phone'])<>(b-array['full_name','phone']) then raise exception 'invalid-profile-change';end if;
  elsif act='saveSettings' then
   if b is null or (a->>'currency')<>(b->>'currency') then raise exception 'invalid-settings-change';end if;
  elsif act='updateBlacklist' then
   if b is null or (a-array['strikes','banned'])<>(b-array['strikes','banned']) or not (
    ((a->>'strikes')::int=0 and (a->>'banned')::boolean=false) or
    ((a->>'strikes')::int=(b->>'strikes')::int and (a->>'banned')::boolean is distinct from (b->>'banned')::boolean)) then raise exception 'invalid-blacklist-change';end if;
  end if;
 end if;
 perform set_config('kanton.parity_write','yes',true);
 -- Payment INSERT fires the original trigger; the validated reservation
 -- update then restores the precisely agreed status/timestamp/history.
 for c in select value from jsonb_array_elements(normalized) order by case value->>'table' when 'payments' then 0 when 'reservations' then 1 else 2 end loop
  t:=c->>'table';rid:=c->>'rowId';b:=nullif(c->'before','null');a:=nullif(c->'after','null');
  if a is null then execute format('delete from public.%I where id::text=$1',t) using rid;
  elsif b is null then execute format('insert into public.%I select (jsonb_populate_record(null::public.%I,$1)).*',t,t) using a;
  else
   select string_agg(format('%I = x.%I',key,key),',') into cols from jsonb_object_keys(a) key where key not in ('id','kiosk_pin');
   execute format('update public.%I q set %s from jsonb_populate_record(null::public.%I,$1) x where q.id::text=$2',t,cols,t) using a,rid;
  end if;
 end loop;
 insert into public.kanton_parity_commits(id,actor,digest,command) values(id_arg,p_actor,p_digest,p_command);
 return jsonb_build_object('status','applied','id',id_arg,'digest',p_digest);
end $$;

revoke all on function public.kanton_parity_staff(uuid),public.kanton_parity_snapshot(uuid),public.kanton_parity_available(),public.kanton_parity_ready(uuid,boolean),public.kanton_parity_apply(uuid,jsonb,text),public.kanton_parity_write_guard() from public,anon,authenticated;
grant execute on function public.kanton_parity_staff(uuid),public.kanton_parity_snapshot(uuid),public.kanton_parity_available(),public.kanton_parity_ready(uuid,boolean),public.kanton_parity_apply(uuid,jsonb,text) to service_role;
drop trigger if exists kanton_parity_reservations_guard on public.reservations;
create trigger kanton_parity_reservations_guard before insert or update or delete on public.reservations for each row execute function public.kanton_parity_write_guard();
drop trigger if exists kanton_parity_payments_guard on public.payments;
create trigger kanton_parity_payments_guard before insert or update or delete on public.payments for each row execute function public.kanton_parity_write_guard();
drop trigger if exists kanton_parity_rooms_guard on public.rooms;
create trigger kanton_parity_rooms_guard before insert or update or delete on public.rooms for each row execute function public.kanton_parity_write_guard();
commit;
