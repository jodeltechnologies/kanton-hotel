-- STAGING PROJECT ONLY: do not apply to KANTON VIP production.
-- A transactionally safe replica of the pilot records; not the canonical hotel tables.
begin;
create table if not exists public.offline_stage_records (
  kind text not null check (kind in ('rooms','reservations','payments')),
  id uuid not null,
  body jsonb not null check (jsonb_typeof(body)='object' and body->>'id'=id::text),
  primary key(kind,id)
);
create unique index if not exists offline_stage_room_number 
  on public.offline_stage_records((body->>'number')) where kind='rooms';
create unique index if not exists offline_stage_booking_code
  on public.offline_stage_records((body->>'code')) where kind='reservations';
create unique index if not exists offline_stage_receipt
  on public.offline_stage_records((body->>'receipt_no')) where kind='payments';
create table if not exists public.offline_stage_actors (
  id uuid primary key, role text not null check(role in ('owner','manager','receptionist','cashier','housekeeping')),
  active boolean not null default true
);
create table if not exists public.offline_stage_commits (
  id uuid primary key, digest text not null check(digest ~ '^[0-9a-f]{64}$'),
  operation jsonb not null, received_at timestamptz not null default now()
);
alter table public.offline_stage_records enable row level security;
alter table public.offline_stage_actors enable row level security;
alter table public.offline_stage_commits enable row level security;
revoke all on public.offline_stage_records,public.offline_stage_actors,public.offline_stage_commits from public,anon,authenticated;
grant select,insert,update on public.offline_stage_records to service_role;
grant select on public.offline_stage_actors to service_role;
grant select,insert on public.offline_stage_commits to service_role;
create or replace function public.offline_stage_apply(p_operation jsonb,p_digest text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  op_id uuid; actor_id uuid; actor_role text; action text;
  prior public.offline_stage_commits%rowtype;
  c jsonb; row_kind text; row_id uuid; actual jsonb; after_body jsonb;
  expected_shape text[]; actual_shape text[];
begin
  -- All writes run in one transaction and are serialised during the pilot.
  -- No direct browser access, and no production schema is modified.
  if p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_operation)!='object' then
    raise exception 'invalid-envelope';
  end if;
  op_id := (p_operation->>'id')::uuid;
  actor_id := (p_operation->>'actor')::uuid;
  action := p_operation->>'action';
  lock table public.offline_stage_records,public.offline_stage_commits in share row exclusive mode;
  select * into prior from public.offline_stage_commits where id=op_id;
  if found then
    if prior.digest<>p_digest or prior.operation<>p_operation then raise exception 'operation-id-collision'; end if;
    return jsonb_build_object('status','committed','operationId',op_id,'digest',p_digest);
  end if;
  select role into actor_role from public.offline_stage_actors where id=actor_id and active;
  if actor_role is null then raise exception 'actor-not-authorised'; end if;
  if (action='cancel' and actor_role not in ('owner','manager'))
    or (action in ('book','cash') and actor_role not in ('owner','manager','receptionist','cashier'))
    or (action in ('checkin','checkout') and actor_role not in ('owner','manager','receptionist'))
    or (action='room' and actor_role not in ('owner','manager','receptionist','housekeeping'))
  then raise exception 'actor-not-authorised'; end if;
  expected_shape := case action
    when 'book' then array['reservations']
    when 'cash' then array['payments','reservations']
    when 'checkin' then array['reservations','rooms']
    when 'checkout' then array['reservations','rooms']
    when 'room' then array['rooms']
    when 'cancel' then array['reservations'] else null end;
  if expected_shape is null or jsonb_typeof(p_operation->'changes')!='array' then raise exception 'invalid-operation-shape'; end if;
  select array_agg(x->>'table' order by ord) into actual_shape
    from jsonb_array_elements(p_operation->'changes') with ordinality as changes(x,ord);
  if actual_shape is distinct from expected_shape then raise exception 'invalid-operation-shape'; end if;
  for c in select value from jsonb_array_elements(p_operation->'changes') loop
    row_kind := c->>'table';
    row_id := (c->>'id')::uuid;
    after_body := c->'after';
    select body into actual from public.offline_stage_records r where r.kind=row_kind and r.id=row_id;
    if not (c ? 'before') or coalesce(actual,'null'::jsonb) is distinct from c->'before' then
      raise exception 'record-changed-in-cloud';
    end if;
    if jsonb_typeof(after_body)!='object' or after_body->>'id' is distinct from row_id::text then raise exception 'invalid-record'; end if;
    if row_kind='payments' and (actual is not null or after_body->>'method' is distinct from 'Cash'
      or after_body->>'taken_by' is distinct from actor_id::text
      or coalesce((after_body->>'amount')::bigint,0)<=0
      or coalesce(after_body->>'receipt_no','') !~ '^KH[0-9]{6}-[0-9]{4}$') then
      raise exception 'invalid-payment';
    end if;
    if row_kind='reservations' and (
      coalesce((after_body->>'total')::bigint,0)<=0 or coalesce((after_body->>'paid')::bigint,-1)<0
      or (after_body->>'paid')::bigint>(after_body->>'total')::bigint
      or coalesce((after_body->>'check_out')::date <= (after_body->>'check_in')::date,true))
    then raise exception 'invalid-reservation'; end if;
    insert into public.offline_stage_records(kind,id,body) values(row_kind,row_id,after_body)
      on conflict on constraint offline_stage_records_pkey do update set body=excluded.body;
  end loop;
  if exists(select 1 from public.offline_stage_records p where p.kind='payments'
    and not exists(select 1 from public.offline_stage_records r where r.kind='reservations' and r.id=(p.body->>'reservation_id')::uuid))
    then raise exception 'orphan-payment'; end if;
  if exists(select 1 from public.offline_stage_records r where r.kind='reservations'
    and (r.body->>'paid')::bigint is distinct from
      (select coalesce(sum((p.body->>'amount')::bigint),0) from public.offline_stage_records p
        where p.kind='payments' and p.body->>'reservation_id'=r.id::text))
    then raise exception 'payment-ledger-mismatch'; end if;
  if exists(select 1 from public.offline_stage_records a join public.offline_stage_records b
    on a.id<>b.id and a.body->>'room_id'=b.body->>'room_id'
    where a.kind='reservations' and b.kind='reservations'
    and a.body->>'status' in ('confirmed','checked_in') and b.body->>'status' in ('confirmed','checked_in')
    and (a.body->>'check_in')::date < (b.body->>'check_out')::date
    and (a.body->>'check_out')::date > (b.body->>'check_in')::date)
    then raise exception 'room-overlap'; end if;
  insert into public.offline_stage_commits(id,digest,operation) values(op_id,p_digest,p_operation);
  return jsonb_build_object('status','committed','operationId',op_id,'digest',p_digest);
end $$;
revoke all on function public.offline_stage_apply(jsonb,text) from public,anon,authenticated;
grant execute on function public.offline_stage_apply(jsonb,text) to service_role;
commit;
