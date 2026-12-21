-- Staging only. Each device token is scoped to a single synthetic pilot actor.
begin;
create table if not exists public.offline_stage_devices (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references public.offline_stage_actors(id),
  token_hash text unique not null check(token_hash ~ '^[0-9a-f]{64}$'),
  active boolean not null default true,
  expires_at timestamptz not null,
  last_seen timestamptz
);
alter table public.offline_stage_devices enable row level security;
revoke all on public.offline_stage_devices from public,anon,authenticated;
grant select,update on public.offline_stage_devices to service_role;
create or replace function public.offline_stage_device_apply(p_operation jsonb,p_digest text,p_token_hash text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare device public.offline_stage_devices%rowtype; result jsonb;
begin
  select * into device from public.offline_stage_devices where token_hash=p_token_hash
    and active and expires_at>now() for update;
  if not found or (p_operation->>'actor') is distinct from device.actor_id::text then
    raise exception 'device-not-authorised' using errcode='42501';
  end if;
  result:=public.offline_stage_apply(p_operation,p_digest);
  update public.offline_stage_devices set last_seen=now() where id=device.id;
  return result;
end $$;
revoke all on function public.offline_stage_device_apply(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.offline_stage_device_apply(jsonb,text,text) to service_role;
commit;
