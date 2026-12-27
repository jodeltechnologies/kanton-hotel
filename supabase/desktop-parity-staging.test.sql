begin;
do $test$
declare actor uuid; actor_name text; rid uuid:=gen_random_uuid(); rid2 uuid:=gen_random_uuid(); bid uuid:=gen_random_uuid(); pid uuid:=gen_random_uuid(); bid2 uuid:=gen_random_uuid(); room jsonb; room2 jsonb; booking jsonb; payment jsonb; b jsonb; a jsonb; old_room jsonb; new_room jsonb; cfg public.settings%rowtype; cmd jsonb; res jsonb; c jsonb; dig text:=repeat('a',64); ts text:=to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
 select id,full_name into actor,actor_name from public.staff where active and role in ('owner','manager') limit 1;
 if actor is null then raise exception 'missing synthetic manager';end if;
 select * into cfg from public.settings where id=1;
 if (public.kanton_parity_snapshot(actor)->>'status')<>'complete' or (public.kanton_parity_snapshot(actor)->'snapshot'->'settings'->0)?'kiosk_pin' then raise exception 'snapshot invalid';end if;
 if has_function_privilege('authenticated','public.kanton_parity_apply(uuid,jsonb,text)','execute') or has_function_privilege('anon','public.kanton_parity_snapshot(uuid)','execute') then raise exception 'public access';end if;
 room:=jsonb_build_object('id',rid,'number','TEST-'||left(rid::text,8),'name','Synthetic test room','category','standard','price',20000,'floor',1,'capacity',2,'bed','Test bed','description','','amenities','[]'::jsonb,'photos','[]'::jsonb,'videos','[]'::jsonb,'status','available','active',true,'created_at',ts);
 room2:=room||jsonb_build_object('id',rid2,'number','TEST-'||left(rid2::text,8));
 for c in select value from jsonb_array_elements(jsonb_build_array(room,room2)) loop
  cmd:=jsonb_build_object('id',gen_random_uuid(),'actor',actor,'action','saveRoom','changes',jsonb_build_array(jsonb_build_object('table','rooms','rowId',c->>'id','before',null,'after',c)));
  res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'applied' then raise exception 'saveRoom %',res;end if;
 end loop;
 booking:=jsonb_build_object('id',bid,'code','STAGE-'||left(bid::text,8),'source','walk-in','guest_name','Synthetic gateway guest','guest_phone','600000000','guest_email','','room_id',rid,'room_label',room->>'number','room_name',room->>'name','room_price',20000,'check_in',current_date+10,'check_out',current_date+11,'nights',1,'guests',1,'arrival','afternoon','note','','food','[]'::jsonb,'food_total',0,'room_total',20000,'total',20000,'advance_percent',cfg.advance_percent,'advance_due',round(20000::numeric*cfg.advance_percent/100),'paid',0,'status','held','payment_status','unpaid','momo_ref','','hold_until',ts,'id_card_type','','id_card_number','','checked_in_at',null,'checked_in_by','','checked_out_at',null,'confirmation_sent_at',null,'history','[]'::jsonb,'created_at',ts,'updated_at',ts);
 cmd:=jsonb_build_object('id',gen_random_uuid(),'actor',actor,'action','createBooking','changes',jsonb_build_array(jsonb_build_object('table','reservations','rowId',bid,'before',null,'after',booking)));
 res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'applied' then raise exception 'booking %',res;end if;
 res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'already-applied' then raise exception 'idempotence %',res;end if;
 select to_jsonb(r) into b from public.reservations r where id=bid;
 a:=b||jsonb_build_object('paid',20000,'status','confirmed','payment_status','settled','updated_at',ts);
 payment:=jsonb_build_object('id',pid,'reservation_id',bid,'receipt_no','TEST-'||left(pid::text,8),'amount',20000,'method','Cash','reference','','taken_by',actor,'taken_by_name',actor_name,'created_at',ts);
 cmd:=jsonb_build_object('id',gen_random_uuid(),'actor',actor,'action','takePayment','changes',jsonb_build_array(jsonb_build_object('table','reservations','rowId',bid,'before',b,'after',a),jsonb_build_object('table','payments','rowId',pid,'before',null,'after',payment)));
 res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'applied' then raise exception 'payment %',res;end if;
 res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'already-applied' or (select count(*) from public.payments where id=pid)<>1 then raise exception 'duplicate payment';end if;
 select to_jsonb(r) into b from public.reservations r where id=bid;
 select to_jsonb(x) into old_room from public.rooms x where id=rid;
 a:=b||jsonb_build_object('status','checked_in','id_card_type','National ID card','id_card_number','TEST-ONLY','checked_in_at',ts,'checked_in_by',actor_name,'updated_at',ts);
 cmd:=jsonb_build_object('id',gen_random_uuid(),'actor',actor,'action','checkIn','changes',jsonb_build_array(jsonb_build_object('table','reservations','rowId',bid,'before',b,'after',a),jsonb_build_object('table','rooms','rowId',rid,'before',old_room,'after',old_room||'{"status":"occupied"}')));
 res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'applied' then raise exception 'checkin %',res;end if;
 select to_jsonb(r) into b from public.reservations r where id=bid;
 select to_jsonb(x) into old_room from public.rooms x where id=rid;
 select to_jsonb(x) into new_room from public.rooms x where id=rid2;
 a:=b||jsonb_build_object('room_id',rid2,'room_label',new_room->>'number','room_name',new_room->>'name');
 cmd:=jsonb_build_object('id',gen_random_uuid(),'actor',actor,'action','moveRoom','changes',jsonb_build_array(jsonb_build_object('table','reservations','rowId',bid,'before',b,'after',a),jsonb_build_object('table','rooms','rowId',rid,'before',old_room,'after',old_room||'{"status":"cleaning"}'),jsonb_build_object('table','rooms','rowId',rid2,'before',new_room,'after',new_room||'{"status":"occupied"}')));
 res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'applied' then raise exception 'move %',res;end if;
 select to_jsonb(r) into b from public.reservations r where id=bid;
 select to_jsonb(x) into old_room from public.rooms x where id=rid2;
 a:=b||jsonb_build_object('status','checked_out','checked_out_at',ts);
 cmd:=jsonb_build_object('id',gen_random_uuid(),'actor',actor,'action','checkOut','changes',jsonb_build_array(jsonb_build_object('table','reservations','rowId',bid,'before',b,'after',a),jsonb_build_object('table','rooms','rowId',rid2,'before',old_room,'after',old_room||'{"status":"cleaning"}')));
 res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'applied' then raise exception 'checkout %',res;end if;
 cmd:=jsonb_build_object('id',gen_random_uuid(),'actor',actor,'action','setRoomStatus','changes',jsonb_build_array(jsonb_build_object('table','rooms','rowId',rid2,'before',room2,'after',room2||'{"status":"maintenance"}')));
 res:=public.kanton_parity_apply(actor,cmd,dig);if res->>'status'<>'conflict' then raise exception 'stale row accepted %',res;end if;
 update public.kanton_parity_control set enabled=true,ready_at=null,ready_actor=null where id=1;
 perform set_config('kanton.parity_write','no',true);
 if public.kanton_parity_available() then raise exception 'gate should be closed';end if;
 begin
  insert into public.reservations select (jsonb_populate_record(null::public.reservations,booking||jsonb_build_object('id',bid2,'code','STAGE-'||left(bid2::text,8),'source','online'))).*;
  raise exception 'offline insert unexpectedly accepted';
 exception when others then if sqlerrm<>'reception-offline-call-hotel' then raise;end if;end;
 perform public.kanton_parity_ready(actor,true);
 if not public.kanton_parity_available() then raise exception 'fresh heartbeat failed';end if;
 insert into public.reservations select (jsonb_populate_record(null::public.reservations,booking||jsonb_build_object('id',bid2,'code','STAGE-'||left(bid2::text,8),'source','online'))).*;
 begin
  update public.reservations set status='confirmed' where id=bid2;
  raise exception 'cloud staff bypassed authority';
 exception when others then if sqlerrm<>'use-local-reception' then raise;end if;end;
 update public.kanton_parity_control set ready_at=now()-interval '31 seconds' where id=1;
 if public.kanton_parity_available() then raise exception 'stale heartbeat accepted';end if;
end
$test$; rollback;
select 'Staging transactional booking, payment, replay, room move, check-in/out, conflict and heartbeat tests passed' as verified;