-- Candidate policy; disabled by default. Enable only after a supervised cutover.
begin;
create table if not exists public.kanton_reception_control(
 id int primary key check(id=1), enabled boolean not null default false,
 ready_at timestamptz, ready_device uuid references public.kanton_local_devices(id)
);
insert into public.kanton_reception_control(id) values(1) on conflict do nothing;
alter table public.kanton_reception_control enable row level security;
revoke all on public.kanton_reception_control from public,anon,authenticated;
grant select,update on public.kanton_reception_control to service_role;
create or replace function public.kanton_booking_available()
returns boolean language sql stable security invoker set search_path='' as $$
 select not c.enabled or coalesce(c.ready_at>now()-interval '30 seconds' and exists(
 select 1 from public.kanton_local_devices d join public.staff s on s.id=d.actor_id
 where d.id=c.ready_device and d.active and d.expires_at>now() and s.active),false)
 from public.kanton_reception_control c where c.id=1
$$;
create or replace function public.kanton_reception_ready(p_token_hash text,p_ready boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
declare dev uuid;
begin
 select d.id into dev from public.kanton_local_devices d join public.staff s on s.id=d.actor_id
 where d.token_hash=p_token_hash and d.active and d.expires_at>now() and s.active and s.role in ('owner','manager');
 if dev is null then raise exception 'device-not-authorised' using errcode='42501';end if;
 update public.kanton_reception_control set ready_at=case when p_ready then now() else null end, ready_device=dev where id=1;
 update public.kanton_local_devices set last_seen=now() where id=dev;
 return true;
end $$;
-- Website bookings are only unpaid requests. When authority is enabled,
-- cloud-side payment confirmation and operational changes must go through
-- the authenticated reception RPC, preventing simultaneous confirmations.
create or replace function public.kanton_local_write_guard()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.kanton_reception_control where id=1 and enabled) or current_setting('kanton.local_write',true)='yes' then
  if tg_op='DELETE' then return old;else return new;end if;
 end if;
 if tg_table_name='reservations' and tg_op='INSERT' then
  if new.source not in ('online','kiosk') or new.status<>'held' or new.paid<>0 or not coalesce(public.kanton_booking_available(),false) then
    raise exception 'reception-offline-call-hotel';
  end if;
  return new;
 end if;
 if tg_table_name='reservations' and tg_op='UPDATE' and old.source in ('online','kiosk') and old.paid=0
 and new.status in ('held','cancelled') and old.status='held' and new.payment_status in ('unpaid','reported')
 and (to_jsonb(new)-array['payment_status','momo_ref','updated_at','history','confirmation_sent_at','status']) =
     (to_jsonb(old)-array['payment_status','momo_ref','updated_at','history','confirmation_sent_at','status'])
 then return new;end if;
 -- All other direct writes are refused once reception is the authority. The website
 -- can read records; reporting payment is held for reception reconciliation.
 raise exception 'use-local-reception';
end $$;
revoke all on function public.kanton_booking_available(),public.kanton_reception_ready(text,boolean),public.kanton_local_write_guard() from public,anon,authenticated;
grant execute on function public.kanton_booking_available(),public.kanton_reception_ready(text,boolean) to service_role;
-- Triggers are installed only after review; they are inert while enabled=false.
create trigger kanton_reception_reservation_guard before insert or update or delete on public.reservations for each row execute function public.kanton_local_write_guard();
create trigger kanton_reception_payment_guard before insert or update or delete on public.payments for each row execute function public.kanton_local_write_guard();
create trigger kanton_reception_room_guard before update or delete on public.rooms for each row execute function public.kanton_local_write_guard();
commit;
