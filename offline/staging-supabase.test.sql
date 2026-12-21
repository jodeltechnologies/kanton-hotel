-- Run only against KANTON OFFLINE STAGING. Fixtures are rolled back.
begin;
do $test$
declare
  actor uuid:=gen_random_uuid(); room uuid:=gen_random_uuid(); booking uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid();
  op1 uuid:=gen_random_uuid(); op2 uuid:=gen_random_uuid(); op3 uuid:=gen_random_uuid(); pay2 uuid:=gen_random_uuid();
  initial jsonb; settled jsonb; envelope jsonb; payment jsonb;
  result jsonb; caught boolean:=false;
begin
  insert into public.offline_stage_actors(id,role) values(actor,'manager');
  insert into public.offline_stage_records(kind,id,body) values('rooms',room,jsonb_build_object('id',room,'number','TEST-'||room::text));
  initial:=jsonb_build_object('id',booking,'code','TEST-'||booking::text,'room_id',room,'status','held','total',12000,'paid',0,'check_in','2026-12-21','check_out','2026-12-22');
  envelope:=jsonb_build_object('id',op1,'actor',actor,'action','book','changes',
    jsonb_build_array(jsonb_build_object('table','reservations','id',booking,'before',null,'after',initial)));
  result:=public.offline_stage_apply(envelope,repeat('a',64));
  if result->>'status'<>'committed' then raise exception 'first commit failed';end if;
  if public.offline_stage_apply(envelope,repeat('a',64))<>result then raise exception 'idempotency failed';end if;
  payment:=jsonb_build_object('id',pay,'reservation_id',booking,'receipt_no','KH261221-9876','amount',12000,'method','Cash','taken_by',actor);
  settled:=initial||jsonb_build_object('paid',12000,'status','confirmed');
  envelope:=jsonb_build_object('id',op2,'actor',actor,'action','cash','changes',
    jsonb_build_array(
      jsonb_build_object('table','payments','id',pay,'before',null,'after',payment),
      jsonb_build_object('table','reservations','id',booking,'before',initial,'after',settled)));
  result:=public.offline_stage_apply(envelope,repeat('b',64));
  if result->>'status'<>'committed' or public.offline_stage_apply(envelope,repeat('b',64))<>result then raise exception 'payment retry failed';end if;
  if (select count(*) from public.offline_stage_records where kind='payments' and id=pay)<>1 then raise exception 'duplicate payment';end if;
  -- Stale reservation precondition after a payment insert must roll back both.
  begin
    perform public.offline_stage_apply(jsonb_build_object('id',op3,'actor',actor,'action','cash','changes',
      jsonb_build_array(jsonb_build_object('table','payments','id',pay2,'before',null,
      'after',payment||jsonb_build_object('id',pay2,'receipt_no','KH261221-9877')),jsonb_build_object('table','reservations','id',booking,'before',initial,'after',settled))),repeat('c',64));
  exception when others then if sqlerrm<>'record-changed-in-cloud' then raise; end if; caught:=true;
  end;
  if not caught then raise exception 'conflict did not reject';end if;
  if (select count(*) from public.offline_stage_records where kind='payments' and body->>'reservation_id'=booking::text)<>1 then raise exception 'partial write';end if;
end $test$;
select
  has_function_privilege('anon','public.offline_stage_apply(jsonb,text)','execute') as anon_can_execute,
  has_function_privilege('authenticated','public.offline_stage_apply(jsonb,text)','execute') as authenticated_can_execute,
  has_function_privilege('service_role','public.offline_stage_apply(jsonb,text)','execute') as service_can_execute;
rollback;
