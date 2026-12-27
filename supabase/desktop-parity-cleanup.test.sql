begin;
do $test$
declare owner_id uuid; b uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); sample jsonb; res public.reservations%rowtype; result jsonb; receipt text:='QA-ARCHIVE-'||left(p::text,8);
begin
 select id into owner_id from public.staff where active and role='manager' limit 1;
 select to_jsonb(r) into sample from public.reservations r limit 1;
 if owner_id is null or sample is null then raise exception 'test fixture unavailable';end if;
 insert into public.reservations select (jsonb_populate_record(null::public.reservations,sample||jsonb_build_object('id',b,'code','QA-ARCHIVE-'||left(b::text,8),'source','walk-in','guest_name','Synthetic cleanup test','guest_phone','600000000','guest_email','','id_card_number','','status','held','paid',0,'payment_status','unpaid','checked_in_at',null,'checked_out_at',null))).*;
 insert into public.payments(id,reservation_id,receipt_no,amount,taken_by,taken_by_name) values(p,b,receipt,100,owner_id,'Synthetic manager');
 select * into res from public.reservations where id=b;
 begin
  perform public.kanton_parity_archive_test(owner_id,b,res.code,res.updated_at,res.paid,1,'Synthetic test removal');
  raise exception 'manager incorrectly permitted';
 exception when insufficient_privilege then null;end;
 update public.staff set role='owner' where id=owner_id;
 begin
  perform public.kanton_parity_archive_test(owner_id,b,'WRONG-CODE',res.updated_at,res.paid,1,'Synthetic test removal');
  raise exception 'wrong code accepted';
 exception when others then if sqlerrm<>'booking-changed-refresh' then raise;end if;end;
 result:=public.kanton_parity_archive_test(owner_id,b,res.code,res.updated_at,res.paid,1,'Synthetic test removal');
 if result->>'removed'<>'true' or exists(select 1 from public.reservations where id=b) or exists(select 1 from public.payments where id=p) or not exists(select 1 from public.kanton_test_record_archive where booking_id=b and jsonb_array_length(payments)=1) then raise exception 'archive verification failed';end if;
 result:=public.kanton_parity_archive_test(owner_id,b,res.code,res.updated_at,res.paid,1,'Synthetic test removal');
 if result->>'alreadyArchived'<>'true' then raise exception 'archive retry failed';end if;
end $test$;
rollback;
select 'Owner-only archive, wrong-code refusal, payment preservation and repeat request verified' as verified;