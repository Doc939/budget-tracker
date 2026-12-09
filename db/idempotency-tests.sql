-- Run only against dedicated Budget Tracker project. Every synthetic row rolls back.
-- No passwords, session secrets, invitation links or real account data are printed.
begin;
do $$
declare
  owner_uid uuid:=gen_random_uuid(); member_uid uuid:=gen_random_uuid(); outsider_uid uuid:=gen_random_uuid();
  gid uuid; second_gid uuid; owner_mid uuid; member_mid uuid; eid uuid; goal_id uuid;
  payment_request uuid:=gen_random_uuid(); settlement_request uuid:=gen_random_uuid(); contribution_request uuid:=gen_random_uuid();
  payload jsonb; e jsonb; s jsonb; r jsonb; token text; revision integer; failed boolean;
begin
  insert into auth.users(id,email) values(owner_uid,owner_uid::text||'@example.invalid'),(member_uid,member_uid::text||'@example.invalid'),(outsider_uid,outsider_uid::text||'@example.invalid');
  if has_table_privilege('authenticated','budget_private.financial_requests','select') or has_table_privilege('authenticated','budget_private.financial_requests','insert') or has_table_privilege('anon','budget_private.financial_requests','select') then raise exception 'FAIL: deduplication table exposed'; end if;
  perform set_config('request.jwt.claim.sub',owner_uid::text,true);
  s:=public.budget_rpc('create_group','{"name":"Synthetic idempotency","member_name":"Owner"}');
  gid:=(s#>>'{group,id}')::uuid; owner_mid:=(s->>'me')::uuid;
  r:=public.budget_rpc('invite_member',jsonb_build_object('group_id',gid,'name','Member')); token:=r->>'token';
  perform set_config('request.jwt.claim.sub',member_uid::text,true);
  s:=public.budget_rpc('accept_invite',jsonb_build_object('token',token)); member_mid:=(s->>'me')::uuid;
  perform set_config('request.jwt.claim.sub',owner_uid::text,true);
  e:=jsonb_build_object('kind','expense','scope','shared','title','Synthetic invoice','category','','notes','','visibility','group','amount_cents',10000,'date','2026-11-09','recurrence','once','end_date',null,'installment_count',1,'shares',jsonb_build_array(jsonb_build_object('member_id',owner_mid,'amount_cents',5000),jsonb_build_object('member_id',member_mid,'amount_cents',5000)));
  s:=public.budget_rpc('save_entry',jsonb_build_object('group_id',gid,'entry',e)); eid:=(s#>>'{entries,0,id}')::uuid;

  payload:=jsonb_build_object('group_id',gid,'request_id',payment_request,'entry_id',eid,'amount_cents',1000,'date','2026-11-09','period','2026-11');
  s:=public.budget_rpc('add_payment',payload); revision:=(s->>'revision')::integer;
  s:=public.budget_rpc('add_payment',payload);
  if jsonb_array_length(s->'payments')<>1 or (s->>'revision')::integer<>revision then raise exception 'FAIL: duplicate supplier payment or revision'; end if;
  failed:=false; begin perform public.budget_rpc('add_payment',payload||jsonb_build_object('amount_cents',2000)); exception when others then failed:=true; end;
  if not failed then raise exception 'FAIL: same request ID accepted different amount'; end if;
  failed:=false; begin perform public.budget_rpc('add_payment',payload||jsonb_build_object('request_id','not-a-uuid')); exception when others then failed:=true; end;
  if not failed then raise exception 'FAIL: invalid request UUID accepted'; end if;
  -- A retry returns current state, not a stale cached or privileged response.
  perform public.budget_rpc('update_group',jsonb_build_object('group_id',gid,'name','Updated between retries'));
  s:=public.budget_rpc('add_payment',payload);
  if s#>>'{group,name}'<>'Updated between retries' or jsonb_array_length(s->'payments')<>1 then raise exception 'FAIL: replay snapshot stale'; end if;

  payload:=jsonb_build_object('group_id',gid,'request_id',settlement_request,'to_member_id',member_mid,'amount_cents',250,'date','2026-11-09');
  s:=public.budget_rpc('add_settlement',payload); s:=public.budget_rpc('add_settlement',payload);
  if jsonb_array_length(s->'settlements')<>1 then raise exception 'FAIL: duplicate member settlement'; end if;
  s:=public.budget_rpc('save_goal',jsonb_build_object('group_id',gid,'goal',jsonb_build_object('name','Synthetic reserve','target_cents',50000)));
  goal_id:=(s#>>'{goals,0,id}')::uuid;
  payload:=jsonb_build_object('group_id',gid,'request_id',contribution_request,'goal_id',goal_id,'amount_cents',500,'date','2026-11-09');
  s:=public.budget_rpc('add_contribution',payload); s:=public.budget_rpc('add_contribution',payload);
  if jsonb_array_length(s->'contributions')<>1 then raise exception 'FAIL: duplicate reserve contribution'; end if;
  failed:=false; begin perform public.budget_rpc('add_settlement',jsonb_build_object('group_id',gid,'request_id',contribution_request,'to_member_id',member_mid,'amount_cents',500,'date','2026-11-09')); exception when others then failed:=true; end;
  if not failed then raise exception 'FAIL: same request ID accepted different financial action'; end if;

  -- Same request ID in another member namespace must not swallow their own booking.
  perform set_config('request.jwt.claim.sub',member_uid::text,true);
  payload:=jsonb_build_object('group_id',gid,'request_id',payment_request,'entry_id',eid,'amount_cents',500,'date','2026-11-09','period','2026-11');
  s:=public.budget_rpc('add_payment',payload); s:=public.budget_rpc('add_payment',payload);
  if jsonb_array_length(s->'payments')<>2 or not exists(select 1 from jsonb_array_elements(s->'payments') p where p->>'member_id'=member_mid::text and (p->>'amount_cents')::integer=500) then raise exception 'FAIL: request ID not isolated per member'; end if;
  perform public.budget_rpc('leave_group',jsonb_build_object('group_id',gid));
  failed:=false; begin perform public.budget_rpc('add_payment',payload); exception when insufficient_privilege then failed:=true; end;
  if not failed then raise exception 'FAIL: replay bypassed revoked membership'; end if;

  -- No group membership means no response, even with a known request UUID.
  perform set_config('request.jwt.claim.sub',outsider_uid::text,true);
  failed:=false; begin perform public.budget_rpc('add_payment',payload); exception when insufficient_privilege then failed:=true; end;
  if not failed then raise exception 'FAIL: cross-user replay leaked group'; end if;
  perform set_config('request.jwt.claim.sub',owner_uid::text,true);
  s:=public.budget_rpc('create_group','{"name":"Second synthetic namespace","member_name":"Owner"}'); second_gid:=(s#>>'{group,id}')::uuid;
  e:=e||jsonb_build_object('scope','personal','shares','[]'::jsonb);
  s:=public.budget_rpc('save_entry',jsonb_build_object('group_id',second_gid,'entry',e)); eid:=(s#>>'{entries,0,id}')::uuid;
  payload:=jsonb_build_object('group_id',second_gid,'request_id',payment_request,'entry_id',eid,'amount_cents',1000,'date','2026-11-09','period','2026-11');
  s:=public.budget_rpc('add_payment',payload); s:=public.budget_rpc('add_payment',payload);
  if s#>>'{group,id}'<>second_gid::text or jsonb_array_length(s->'payments')<>1 then raise exception 'FAIL: request namespace leaked across groups'; end if;
  if (select count(*) from budget_private.financial_requests where group_id=gid)<>4 then raise exception 'FAIL: wrong successful receipt count'; end if;
  raise notice 'PASS: payments, settlements, reserves idempotent; UUID and fingerprint validation; current redacted snapshots; actor/group namespace isolation; revoked membership enforcement';
end $$;
rollback;
