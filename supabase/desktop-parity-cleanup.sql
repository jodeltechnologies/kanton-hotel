begin;
create table if not exists public.kanton_test_record_archive(
 id uuid primary key default gen_random_uuid(), booking_id uuid not null unique,
 removed_by uuid not null,reason text not null,removed_at timestamptz not null default now(),
 reservation jsonb not null,payments jsonb not null,room jsonb);
alter table public.kanton_test_record_archive enable row level security;
revoke all on public.kanton_test_record_archive from public,anon,authenticated;
grant select,insert on public.kanton_test_record_archive to service_role;
create or replace function public.kanton_parity_archive_test(p_actor uuid,p_booking uuid,p_code text,p_updated_at timestamptz,p_paid int,p_payment_count int,p_reason text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='5s' as $$
declare r public.reservations%rowtype; rm public.rooms%rowtype; ledger jsonb; ct int;
begin
 if not exists(select 1 from public.staff where id=p_actor and active and role='owner') then raise exception 'owner-required' using errcode='42501';end if;
 if p_reason is null or length(trim(p_reason)) not between 5 and 240 or p_code is null or p_updated_at is null or p_paid is null or p_payment_count is null then raise exception 'confirmation-required';end if;
 if not exists(select 1 from public.kanton_parity_control where id=1 and not enabled) then raise exception 'test-cleanup-preview-only';end if;
 lock table public.staff,public.rooms,public.reservations,public.payments in share row exclusive mode;
 if not exists(select 1 from public.staff where id=p_actor and active and role='owner') then raise exception 'owner-required' using errcode='42501';end if;
 select * into r from public.reservations where id=p_booking for update;
 if not found then
  if exists(select 1 from public.kanton_test_record_archive where booking_id=p_booking and removed_by=p_actor and reservation->>'code'=p_code) then return jsonb_build_object('removed',true,'alreadyArchived',true);end if;
  raise exception 'booking-not-found';
 end if;
 select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]'),count(*)::int into ledger,ct from public.payments p where reservation_id=r.id;
 if r.code<>p_code or r.updated_at is distinct from p_updated_at or r.paid<>p_paid or ct<>p_payment_count then raise exception 'booking-changed-refresh';end if;
 select * into rm from public.rooms where id=r.room_id;
 insert into public.kanton_test_record_archive(booking_id,removed_by,reason,reservation,payments,room) values(r.id,p_actor,trim(p_reason),to_jsonb(r),ledger,to_jsonb(rm));
 delete from public.payments where reservation_id=r.id;
 delete from public.reservations where id=r.id;
 if r.status='checked_in' and rm.status='occupied' and not exists(select 1 from public.reservations where room_id=rm.id and status='checked_in') then update public.rooms set status='cleaning' where id=rm.id;end if;
 return jsonb_build_object('removed',true,'payments',ct);
end $$;
revoke all on function public.kanton_parity_archive_test(uuid,uuid,text,timestamptz,int,int,text) from public,anon,authenticated;
grant execute on function public.kanton_parity_archive_test(uuid,uuid,text,timestamptz,int,int,text) to service_role;
commit;