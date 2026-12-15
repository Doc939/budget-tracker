-- Nur für eine Testdatenbank. Erfundene Personen und Beträge; alles wird zurückgerollt.
begin;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); gid uuid; am uuid; bm uuid; s jsonb; r jsonb; e jsonb; eid uuid; goal uuid; sid uuid; cid uuid; failed boolean;
  cur text:=to_char(now() at time zone 'Europe/Berlin','YYYY-MM'); prev text:=to_char((now() at time zone 'Europe/Berlin')-interval '1 month','YYYY-MM'); nxt text:=to_char((now() at time zone 'Europe/Berlin')+interval '1 month','YYYY-MM');
begin
  -- Wochentermine: 2026-12-01 ist Dienstag.
  e:='{"recurrence":"weekly","amount_cents":1000,"date":"2026-12-01","installment_count":1,"end_date":null,"archived_at":null}';
  if budget_private.occurrence_amount(e,'2026-11')<>0 or budget_private.occurrence_amount(e,'2026-12')<>5000 or budget_private.occurrence_amount(e,'2027-01')<>4000 or budget_private.occurrence_amount(e||'{"end_date":"2026-12-15"}','2026-12')<>3000 or budget_private.occurrence_amount(e||'{"archived_at":"2026-12-31T22:59:59+00:00"}','2027-01')<>0 then raise exception 'FAIL: weekly amounts'; end if;
  insert into auth.users(id,email) values(a,a||'@example.invalid'),(b,b||'@example.invalid');
  perform set_config('request.jwt.claim.sub',a::text,true);
  s:=public.budget_rpc('create_group','{"name":"Test","member_name":"A"}'); gid:=(s#>>'{group,id}')::uuid; am:=(s->>'me')::uuid;
  r:=public.budget_rpc('invite_member',jsonb_build_object('group_id',gid,'name','B'));
  perform set_config('request.jwt.claim.sub',b::text,true);
  s:=public.budget_rpc('accept_invite',jsonb_build_object('token',r->>'token')); bm:=(s->>'me')::uuid;
  perform set_config('request.jwt.claim.sub',a::text,true);
  s:=public.budget_rpc('save_goal',jsonb_build_object('group_id',gid,'goal','{"name":"Ziel","target_cents":10000,"due_date":null}'::jsonb)); goal:=(s#>>'{goals,0,id}')::uuid;
  s:=public.budget_rpc('save_goal',jsonb_build_object('group_id',gid,'goal',jsonb_build_object('id',goal,'version',1,'name','Ziel','target_cents',10000,'due_date','2027-06-30')));
  if s#>>'{goals,0,due_date}'<>'2027-06-30' then raise exception 'FAIL: goal date'; end if;
  -- Abschluss, Wiederholung derselben Anfrage, Ersetzen, Sparziel, Überzogen
  r:=jsonb_build_object('group_id',gid,'month',prev,'rest_cents',8000,'request_id',gen_random_uuid());
  s:=public.budget_rpc('close_month',r); s:=public.budget_rpc('close_month',r);
  if jsonb_array_length(s->'month_closings')<>1 or (s#>>'{month_closings,0,rest_cents}')::int<>8000 then raise exception 'FAIL: closing'; end if;
  s:=public.budget_rpc('close_month',jsonb_build_object('group_id',gid,'month',prev,'rest_cents',5000,'goal_id',goal));
  if jsonb_array_length(s->'month_closings')<>1 or (s#>>'{month_closings,0,rest_cents}')::int<>0 or (s#>>'{contributions,0,amount_cents}')::int<>5000 or left(s#>>'{contributions,0,date}',7)<>prev then raise exception 'FAIL: closing into goal'; end if;
  s:=public.budget_rpc('close_month',jsonb_build_object('group_id',gid,'month',prev,'rest_cents',-2500));
  if (s#>>'{month_closings,0,rest_cents}')::int<>-2500 or s#>>'{contributions,0,voided_at}' is null then raise exception 'FAIL: replacing must void contribution'; end if;
  cid:=(s#>>'{month_closings,0,id}')::uuid;
  failed:=false; begin perform public.budget_rpc('close_month',jsonb_build_object('group_id',gid,'month',nxt,'rest_cents',1)); exception when others then failed:=true; end; if not failed then raise exception 'FAIL: future month'; end if;
  failed:=false; begin perform public.budget_rpc('close_month',jsonb_build_object('group_id',gid,'month',prev,'rest_cents',1.5)); exception when others then failed:=true; end; if not failed then raise exception 'FAIL: fraction'; end if;
  perform set_config('request.jwt.claim.sub',b::text,true);
  failed:=false; begin perform public.budget_rpc('void_month_closing',jsonb_build_object('group_id',gid,'closing_id',cid)); exception when insufficient_privilege then failed:=true; end; if not failed then raise exception 'FAIL: foreign closing voided'; end if;
  s:=public.budget_rpc('close_month',jsonb_build_object('group_id',gid,'month',prev,'rest_cents',100));
  if jsonb_array_length(s->'month_closings')<>2 then raise exception 'FAIL: closings are per member'; end if;
  -- Empfänger bestätigt Geld; nicht zwischen anderen
  s:=public.budget_rpc('add_settlement',jsonb_build_object('group_id',gid,'from_member_id',am,'to_member_id',bm,'amount_cents',700,'date',cur||'-01')); sid:=(s#>>'{settlements,0,id}')::uuid;
  if s#>>'{settlements,0,from_member_id}'<>am::text then raise exception 'FAIL: receipt'; end if;
  failed:=false; begin perform public.budget_rpc('add_settlement',jsonb_build_object('group_id',gid,'from_member_id',am,'to_member_id',am,'amount_cents',700,'date',cur||'-01')); exception when others then failed:=true; end; if not failed then raise exception 'FAIL: receipt for others'; end if;
  s:=public.budget_rpc('void_settlement',jsonb_build_object('group_id',gid,'settlement_id',sid));
  -- Löschen und Wiederherstellen; fremde Einträge geschützt
  perform set_config('request.jwt.claim.sub',a::text,true);
  s:=public.budget_rpc('void_month_closing',jsonb_build_object('group_id',gid,'closing_id',cid));
  if jsonb_array_length(s->'month_closings')<>1 then raise exception 'FAIL: void closing'; end if;
  eid:=gen_random_uuid();
  e:=jsonb_build_object('id',eid,'kind','expense','scope','personal','title','GEHEIM','visibility','private','amount_cents',1000,'date',cur||'-01','recurrence','weekly','installment_count',1,'shares','[]'::jsonb);
  s:=public.budget_rpc('save_entry',jsonb_build_object('group_id',gid,'entry',e));
  perform set_config('request.jwt.claim.sub',b::text,true);
  failed:=false; begin perform public.budget_rpc('delete_entry',jsonb_build_object('group_id',gid,'entry_id',eid,'version',1)); exception when insufficient_privilege then failed:=true; end; if not failed then raise exception 'FAIL: foreign delete'; end if;
  perform set_config('request.jwt.claim.sub',a::text,true);
  s:=public.budget_rpc('add_payment',jsonb_build_object('group_id',gid,'entry_id',eid,'amount_cents',1000,'date',cur||'-01','period',cur));
  failed:=false; begin perform public.budget_rpc('delete_entry',jsonb_build_object('group_id',gid,'entry_id',eid,'version',1)); exception when others then failed:=true; end; if not failed then raise exception 'FAIL: paid entry deleted'; end if;
  s:=public.budget_rpc('void_payment',jsonb_build_object('group_id',gid,'payment_id',s#>>'{payments,0,id}'));
  s:=public.budget_rpc('delete_entry',jsonb_build_object('group_id',gid,'entry_id',eid,'version',1));
  if jsonb_array_length(s->'entries')<>0 or position('GEHEIM' in s::text)>0 then raise exception 'FAIL: delete'; end if;
  perform set_config('request.jwt.claim.sub',b::text,true);
  failed:=false; begin perform public.budget_rpc('restore_entry',jsonb_build_object('group_id',gid,'entry_id',eid)); exception when insufficient_privilege then failed:=true; end; if not failed then raise exception 'FAIL: foreign restore'; end if;
  perform set_config('request.jwt.claim.sub',a::text,true);
  s:=public.budget_rpc('restore_entry',jsonb_build_object('group_id',gid,'entry_id',eid));
  if s#>>'{entries,0,title}'<>'GEHEIM' or (s#>>'{entries,0,version}')::int<>2 or (s#>'{entries,0}') ? 'deleted_at' then raise exception 'FAIL: restore'; end if;
  s:=public.budget_rpc('archive_entry',jsonb_build_object('group_id',gid,'entry_id',eid,'version',2));
  s:=public.budget_rpc('restore_entry',jsonb_build_object('group_id',gid,'entry_id',eid));
  if s#>>'{entries,0,archived_at}' is not null then raise exception 'FAIL: un-archive'; end if;
  if (select data::text from budget_private.groups where id=gid) like '%"deleted_entries": [{%' then raise exception 'FAIL: deleted list'; end if;
end $$;
rollback;
