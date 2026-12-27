-- Production-shaped integration candidate. Test in isolated staging first.
-- Installation does not enable local authority or issue any device credentials.
begin;
create table if not exists public.kanton_local_devices(
 id uuid primary key default gen_random_uuid(), actor_id uuid not null references public.staff(id),
 token_hash text unique not null check(token_hash ~ '^[0-9a-f]{64}$'),
 active boolean not null default true, expires_at timestamptz not null, last_seen timestamptz
);
create table if not exists public.kanton_local_commits(
 id uuid primary key, actor_id uuid not null references public.staff(id),
 digest text not null check(digest ~ '^[0-9a-f]{64}$'), received_at timestamptz not null default now()
);
alter table public.kanton_local_devices enable row level security;
alter table public.kanton_local_commits enable row level security;
revoke all on public.kanton_local_devices,public.kanton_local_commits from public,anon,authenticated;
grant select,update on public.kanton_local_devices to service_role;
grant select,insert on public.kanton_local_commits to service_role;

create or replace function public.kanton_local_snapshot(p_token_hash text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare d public.kanton_local_devices%rowtype; s public.staff%rowtype;
begin
 select * into d from public.kanton_local_devices where token_hash=p_token_hash and active and expires_at>now();
 select * into s from public.staff where id=d.actor_id and active and role in ('manager','owner');
 if s.id is null then raise exception 'device-not-authorised' using errcode='42501';end if;
 -- Single statement gives a consistent MVCC snapshot. No passwords, kiosk PIN,
 -- Auth tokens or service credentials are included.
 return (select jsonb_build_object(
 'actor',jsonb_build_object('id',s.id,'username',s.username,'name',s.full_name,'role',s.role),
 'expiresAt',d.expires_at,'advancePercent',(select advance_percent from public.settings where id=1),
 'hotel',(select jsonb_build_object('name',hotel_name,'address',address,'phone',phone,'checkout',checkout_time) from public.settings where id=1),
 'rooms',(select coalesce(jsonb_agg(to_jsonb(r) order by id),'[]') from public.rooms r),
 'reservations',(select coalesce(jsonb_agg(to_jsonb(r) order by id),'[]') from public.reservations r),
 'payments',(select coalesce(jsonb_agg(to_jsonb(p) order by id),'[]') from public.payments p)));
end $$;

create or replace function public.kanton_local_apply(p_token_hash text,p_operation jsonb,p_digest text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare d public.kanton_local_devices%rowtype; s public.staff%rowtype; prior public.kanton_local_commits%rowtype;
 opid uuid; action text; changes jsonb; c jsonb; p public.payments%rowtype;
 r public.reservations%rowtype; nr public.reservations%rowtype;
 rm public.rooms%rowtype; nrm public.rooms%rowtype; expected text[]; actual text[];
 permitted text[]; ledger int; new_status text; new_pay_status text;
begin
 select * into d from public.kanton_local_devices where token_hash=p_token_hash and active and expires_at>now() for update;
 select * into s from public.staff where id=d.actor_id and active and role in ('manager','owner');
 if s.id is null or p_operation->>'actor' is distinct from s.id::text then raise exception 'device-not-authorised' using errcode='42501';end if;
 if p_digest is null or p_digest !~ '^[a-f0-9]{64}$' then raise exception 'invalid-envelope';end if;
 opid:=(p_operation->>'id')::uuid; action:=p_operation->>'action'; changes:=p_operation->'changes';
 select * into prior from public.kanton_local_commits where id=opid;
 if found then
  if prior.digest<>p_digest or prior.actor_id<>s.id then raise exception 'operation-id-collision';end if;
  return jsonb_build_object('status','committed','operationId',opid,'digest',p_digest);
 end if;
 expected:=case action when 'book' then array['reservations'] when 'cash' then array['payments','reservations']
 when 'checkin' then array['reservations','rooms'] when 'checkout' then array['reservations','rooms']
 when 'room' then array['rooms'] when 'cancel' then array['reservations'] else null end;
 if expected is null or jsonb_typeof(changes)<>'array' then raise exception 'invalid-operation-shape';end if;
 select array_agg(x->>'table' order by ord) into actual from jsonb_array_elements(changes) with ordinality v(x,ord);
 if actual is distinct from expected then raise exception 'invalid-operation-shape';end if;
 perform set_config('kanton.local_write','yes',true);
 -- Serialize writes against the existing online system, and validate all
 -- preconditions before any changes. No partial payment/check-in writes.
 lock table public.rooms,public.reservations,public.payments in share row exclusive mode;
 for c in select value from jsonb_array_elements(changes) loop
  if c->>'table'='reservations' then
   nr:=jsonb_populate_record(null::public.reservations,c->'after');
   if nr.id::text is distinct from c->>'id' then raise exception 'invalid-record';end if;
   select * into r from public.reservations where id=nr.id;
   if r.id is null then
    if c->'before' is distinct from 'null'::jsonb then raise exception 'record-changed-in-cloud';end if;
   elsif to_jsonb(r) is distinct from to_jsonb(jsonb_populate_record(null::public.reservations,c->'before')) then
    raise exception 'record-changed-in-cloud';
   end if;
  elsif c->>'table'='rooms' then
   nrm:=jsonb_populate_record(null::public.rooms,c->'after');
   select * into rm from public.rooms where id=nrm.id;
   if rm.id is null or nrm.id::text is distinct from c->>'id' or to_jsonb(rm) is distinct from to_jsonb(jsonb_populate_record(null::public.rooms,c->'before')) then raise exception 'record-changed-in-cloud';end if;
   if (to_jsonb(rm)-'status') is distinct from (to_jsonb(nrm)-'status') then raise exception 'invalid-room-change';end if;
  elsif c->>'table'='payments' then
   p:=jsonb_populate_record(null::public.payments,c->'after');
   if p.id::text is distinct from c->>'id' or c->'before' is distinct from 'null'::jsonb or p.taken_by is distinct from s.id or p.method is distinct from 'Cash' or p.amount is null or p.amount<=0 or p.receipt_no !~ '^KH[0-9]{6}-[0-9]{4}$' then raise exception 'invalid-payment';end if;
  end if;
 end loop;
 if action='book' then
  select * into rm from public.rooms where id=nr.room_id;
  if r.id is not null or rm.id is null or not rm.active or rm.status in ('cleaning','maintenance')
  or nr.status is distinct from 'held' or nr.source is distinct from 'walk-in' or nr.paid is distinct from 0 or nr.payment_status is distinct from 'unpaid'
  or coalesce(nr.nights,0)<=0 or nr.nights is distinct from nr.check_out-nr.check_in or coalesce(nr.guests,0)<1 or nr.guests>rm.capacity
  or coalesce(nr.room_price,-1)<0 or nr.room_total is distinct from nr.room_price*nr.nights
  or nr.food_total is distinct from 0 or nr.total is distinct from nr.room_total or coalesce(nr.total,0)<=0
  or nr.advance_percent is distinct from (select advance_percent from public.settings where id=1)
  or nr.advance_due is distinct from round(nr.total::numeric*nr.advance_percent/100)::int
  or nr.room_label is distinct from rm.number or nr.room_name is distinct from rm.name
  or nr.checked_in_at is not null or nr.checked_out_at is not null or coalesce(nr.food,'null')<>'[]'::jsonb
  then raise exception 'invalid-booking';end if;
  -- These defaulted columns were not present in the older pilot payload.
  nr.checked_in_by:=coalesce(nr.checked_in_by,'');
  insert into public.reservations select (nr).*;
 elsif action='cash' then
  if r.id is null or r.status in ('checked_out','cancelled','no_show') or p.reservation_id is distinct from r.id
   or p.amount>r.total-r.paid then raise exception 'invalid-payment';end if;
  new_status:=case when r.status='held' and r.paid+p.amount>=r.advance_due then 'confirmed' else r.status end;
  new_pay_status:=case when r.paid+p.amount=r.total then 'settled' when r.paid+p.amount>=r.advance_due then 'confirmed' else 'part' end;
  if nr.paid is distinct from r.paid+p.amount or nr.status is distinct from new_status or nr.payment_status is distinct from new_pay_status
  or (to_jsonb(r)-array['paid','status','payment_status','updated_at','history']) is distinct from (to_jsonb(nr)-array['paid','status','payment_status','updated_at','history'])
  then raise exception 'invalid-payment';end if;
  insert into public.payments select (p).*;
  -- Existing payments_sync trigger computes ledger totals. Verify its output.
  if not exists(select 1 from public.reservations where id=r.id and paid=nr.paid and status=nr.status and payment_status=nr.payment_status) then raise exception 'payment-ledger-mismatch';end if;
  update public.reservations set history=nr.history,updated_at=nr.updated_at where id=r.id;
 elsif action in ('checkin','checkout','cancel') then
  if r.id is null then raise exception 'invalid-reservation';end if;
  if action='checkin' then
   permitted:=array['status','id_card_type','id_card_number','checked_in_at','checked_in_by','updated_at','history'];
   if r.status<>'confirmed' or nr.status is distinct from 'checked_in' or nullif(nr.id_card_number,'') is null
     or rm.id is distinct from r.room_id or rm.status<>'available' or nrm.status is distinct from 'occupied'
     or nr.checked_in_at is null or nr.checked_in_by is distinct from s.full_name then raise exception 'invalid-checkin';end if;
  elsif action='checkout' then
   permitted:=array['status','checked_out_at','updated_at','history'];
   if r.status<>'checked_in' or r.paid<>r.total or nr.status is distinct from 'checked_out' or nr.checked_out_at is null
     or rm.id is distinct from r.room_id or nrm.status is distinct from 'cleaning' then raise exception 'invalid-checkout';end if;
  else
   permitted:=array['status','updated_at','history'];
   if r.status not in ('held','confirmed') or r.paid<>0 or nr.status is distinct from 'cancelled' then raise exception 'invalid-cancellation';end if;
  end if;
  if (to_jsonb(r)-permitted) is distinct from (to_jsonb(nr)-permitted) then raise exception 'invalid-reservation-change';end if;
  update public.reservations set status=nr.status, id_card_type=nr.id_card_type,id_card_number=nr.id_card_number,
   checked_in_at=nr.checked_in_at,checked_in_by=nr.checked_in_by,checked_out_at=nr.checked_out_at,
   updated_at=nr.updated_at,history=nr.history where id=r.id;
  if action in ('checkin','checkout') then update public.rooms set status=nrm.status where id=rm.id;end if;
 elsif action='room' then
  if rm.status='occupied' or nrm.status not in ('available','cleaning','maintenance') or exists(select 1 from public.reservations where room_id=rm.id and status='checked_in') then raise exception 'invalid-room-change';end if;
  update public.rooms set status=nrm.status where id=rm.id;
 end if;
 if nr.id is not null and nr.status in ('confirmed','checked_in') and exists(
  select 1 from public.reservations b where b.id<>nr.id and b.room_id=nr.room_id and b.status in ('confirmed','checked_in')
  and nr.check_in<b.check_out and nr.check_out>b.check_in) then raise exception 'room-overlap';end if;
 if nr.id is not null then
  select coalesce(sum(amount),0) into ledger from public.payments where reservation_id=nr.id;
  if ledger is distinct from nr.paid then raise exception 'payment-ledger-mismatch';end if;
 end if;
 insert into public.kanton_local_commits(id,actor_id,digest) values(opid,s.id,p_digest);
 update public.kanton_local_devices set last_seen=now() where id=d.id;
 return jsonb_build_object('status','committed','operationId',opid,'digest',p_digest);
end $$;
revoke all on function public.kanton_local_snapshot(text),public.kanton_local_apply(text,jsonb,text) from public,anon,authenticated;
grant execute on function public.kanton_local_snapshot(text),public.kanton_local_apply(text,jsonb,text) to service_role;
commit;
