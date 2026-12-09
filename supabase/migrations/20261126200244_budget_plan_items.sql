begin;

alter table budget_private.groups
  alter column data set default '{"entries":[],"plan_items":[],"payments":[],"settlements":[],"goals":[],"contributions":[],"activity":[]}'::jsonb;

update budget_private.groups
set data=jsonb_set(data,'{plan_items}','[]'::jsonb,true)
where jsonb_typeof(data->'plan_items') is distinct from 'array';

create or replace function budget_private.snapshot(gid uuid, actor uuid) returns jsonb
language plpgsql stable set search_path = '' as $snapshot$
declare g budget_private.groups; member uuid; entries jsonb; plan_items jsonb;
begin
  select id into member from budget_private.members where group_id=gid and user_id=actor and status='active';
  if member is null then raise exception 'Kein Zugriff auf diese Gruppe.' using errcode='42501'; end if;
  select * into g from budget_private.groups where id=gid;
  select coalesce(jsonb_agg(case when e->>'visibility'='private' and e->>'owner_member_id'<>member::text
    then e || jsonb_build_object('title',case when e->>'kind'='income' then 'Private Einnahme' else 'Private Ausgabe' end,'category','','notes','') else e end),'[]'::jsonb)
    into entries from jsonb_array_elements(g.data->'entries') e;
  select coalesce(jsonb_agg(case when p->>'visibility'='private' and p->>'owner_member_id'<>member::text
    then p || jsonb_build_object('title',case when p->>'kind'='income' then 'Private Einnahme' else 'Private Ausgabe' end,'category','','notes','') else p end),'[]'::jsonb)
    into plan_items from jsonb_array_elements(coalesce(g.data->'plan_items','[]'::jsonb)) p;
  return jsonb_build_object(
    'group',jsonb_build_object('id',g.id,'name',g.name,'currency',g.currency,'created_by',g.created_by,'created_at',g.created_at),
    'me',member,'revision',g.revision,
    'members',(select coalesce(jsonb_agg(to_jsonb(m)-'group_id' order by case when m.role='owner' then 0 else 1 end,m.name),'[]'::jsonb) from budget_private.members m where group_id=gid),
    'membership_periods',(select coalesce(jsonb_agg(jsonb_build_object('member_id',mp.member_id,'joined_at',mp.joined_at,'left_at',mp.left_at) order by mp.joined_at),'[]'::jsonb) from budget_private.membership_periods mp where mp.group_id=gid),
    'entries',entries,'plan_items',plan_items,'payments',g.data->'payments','settlements',g.data->'settlements','goals',g.data->'goals',
    'contributions',g.data->'contributions','activity',g.data->'activity',
    'invites',(select coalesce(jsonb_agg(to_jsonb(i)-'token_hash'-'group_id'-'created_at'),'[]'::jsonb) from budget_private.invites i where group_id=gid and exists(select 1 from budget_private.members m where m.id=member and m.role='owner'))
  );
end $snapshot$;

do $migration$
declare
  dispatcher_def text;
  save_branch text := $branch$
  elsif p_action='save_plan_item' then
    e:=p_payload->'plan_item';
    if jsonb_typeof(e) is distinct from 'object' then raise exception 'Ungültiger Planungsposten.'; end if;
    entity:=coalesce(nullif(e->>'id','')::uuid,gen_random_uuid());
    select value into old from jsonb_array_elements(coalesce(data->'plan_items','[]'::jsonb)) where value->>'id'=entity::text;
    entry_owner:=coalesce(nullif(e->>'owner_member_id','')::uuid,coalesce(nullif(old->>'owner_member_id','')::uuid,mid));
    if old is null then
      if entry_owner<>mid then raise exception 'Neue Planungsposten müssen dir zugeordnet sein.' using errcode='42501'; end if;
      if jsonb_array_length(coalesce(data->'plan_items','[]'::jsonb))>=10000 then raise exception 'Die Gruppe hat zu viele optionale Planungsposten.'; end if;
    else
      if old->>'owner_member_id'<>mid::text and not (role_name in ('owner','manager') and old->>'scope'='shared') then raise exception 'Diesen Planungsposten darfst du nicht bearbeiten.' using errcode='42501'; end if;
      if entry_owner<>(old->>'owner_member_id')::uuid then raise exception 'Ein Planungsposten kann nicht einem anderen Mitglied zugeordnet werden.'; end if;
      if old->>'owner_member_id'<>mid::text and e->>'scope' is distinct from old->>'scope' then raise exception 'Ein Planungsposten kann nicht zwischen persönlich und gemeinsam umgewandelt werden.'; end if;
      if (e->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Planungsposten wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
      if old->>'archived_at' is not null then raise exception 'Archivierte Planungsposten können nicht geändert werden.'; end if;
    end if;
    amt:=budget_private.assert_cents(e->'amount_cents');
    if e->>'kind' is null or e->>'kind' not in ('income','expense') or e->>'scope' is null or e->>'scope' not in ('personal','shared') or e->>'recurrence' is null or e->>'recurrence' not in ('once','monthly','quarterly','semiannual','yearly') or e->>'visibility' is null or e->>'visibility' not in ('private','group') then raise exception 'Ungültiger Planungspostentyp.'; end if;
    if coalesce(length(btrim(e->>'title')),0) not between 1 and 160 or length(coalesce(e->>'category',''))>80 or length(coalesce(e->>'notes',''))>2000 then raise exception 'Bitte einen gültigen Namen angeben; Notizen maximal 2000 Zeichen.'; end if;
    payment_date:=budget_private.assert_date(e->>'date');
    cnt:=coalesce((e->>'installment_count')::integer,1);
    allocation_mode:=coalesce(e->>'allocation_mode','selected');
    if cnt<1 or cnt>360 or cnt>amt or (cnt>1 and (e->>'kind'<>'expense' or e->>'recurrence'<>'once')) then raise exception 'Raten: 2 bis 360 Teilbeträge; nur für einmalige Ausgaben.'; end if;
    if allocation_mode not in ('selected','all') or (e->>'scope'='personal' and allocation_mode<>'selected') then raise exception 'Ungültige Aufteilungsregel.'; end if;
    if e->>'scope'='shared' then
      if e->>'kind'<>'expense' or e->>'visibility'<>'group' then raise exception 'Gemeinsame Planungsposten müssen Ausgaben und für die Gruppe sichtbar sein.'; end if;
      if allocation_mode='all' then
        if jsonb_typeof(e->'shares') is distinct from 'array' or jsonb_array_length(e->'shares')<>0 then raise exception 'Bei „Alle Mitglieder“ dürfen keine festen Anteile gespeichert werden.'; end if;
        arr:='[]'::jsonb;
      else
        if jsonb_typeof(e->'shares') is distinct from 'array' or jsonb_array_length(e->'shares')=0 or jsonb_array_length(e->'shares')>50 then raise exception 'Bitte Mitglieder und Anteile auswählen.'; end if;
        shares_total:=0; arr:='[]'::jsonb;
        for item in select value from jsonb_array_elements(e->'shares') loop
          target_member:=(item->>'member_id')::uuid;
          if not exists(select 1 from budget_private.members where id=target_member and group_id=gid and (status='active' or (old is not null and old->'shares'=e->'shares'))) then raise exception 'Neue Aufteilungen dürfen nur aktive Mitglieder enthalten.'; end if;
          if exists(select 1 from jsonb_array_elements(arr) s where s->>'member_id'=target_member::text) then raise exception 'Mitglied doppelt ausgewählt.'; end if;
          if jsonb_typeof(item->'amount_cents') is distinct from 'number' or (item->>'amount_cents')::numeric<>trunc((item->>'amount_cents')::numeric) or (item->>'amount_cents')::numeric<0 or (item->>'amount_cents')::numeric>amt then raise exception 'Ungültiger Kostenanteil.'; end if;
          total:=(item->>'amount_cents')::bigint; shares_total:=shares_total+total;
          arr:=arr||jsonb_build_array(jsonb_build_object('member_id',target_member,'amount_cents',total));
        end loop;
        if shares_total<>amt then raise exception 'Die Anteile müssen genau dem Gesamtbetrag entsprechen.'; end if;
      end if;
    else
      arr:='[]'::jsonb;
    end if;
    e:=jsonb_build_object('id',entity,'owner_member_id',entry_owner,'kind',e->>'kind','scope',e->>'scope','title',btrim(e->>'title'),'category',coalesce(e->>'category',''),'notes',coalesce(e->>'notes',''),'visibility',e->>'visibility','amount_cents',amt,'date',payment_date,'recurrence',e->>'recurrence','end_date',null,'installment_count',cnt,'allocation_mode',allocation_mode,'shares',arr,'archived_at',null,'version',coalesce((old->>'version')::integer,0)+1,'created_at',coalesce(old->>'created_at',now()::text),'updated_at',now());
    select coalesce(jsonb_agg(value),'[]'::jsonb) into arr from jsonb_array_elements(coalesce(data->'plan_items','[]'::jsonb)) where value->>'id'<>entity::text;
    data:=jsonb_set(data,'{plan_items}',arr||jsonb_build_array(e),true);
  elsif p_action='archive_plan_item' then
    entity:=(p_payload->>'plan_item_id')::uuid;
    select value into old from jsonb_array_elements(coalesce(data->'plan_items','[]'::jsonb)) where value->>'id'=entity::text;
    if old is null or (old->>'owner_member_id'<>mid::text and not (role_name in ('owner','manager') and old->>'scope'='shared')) then raise exception 'Diesen Planungsposten darfst du nicht archivieren.' using errcode='42501'; end if;
    if (p_payload->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Planungsposten wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
    if old->>'archived_at' is not null then raise exception 'Dieser Planungsposten ist bereits archiviert.'; end if;
    entity:=(old->>'id')::uuid;
    e:=old||jsonb_build_object('archived_at',now(),'version',(old->>'version')::integer+1,'updated_at',now());
    select jsonb_agg(case when value->>'id'=entity::text then e else value end) into arr from jsonb_array_elements(coalesce(data->'plan_items','[]'::jsonb));
    data:=jsonb_set(data,'{plan_items}',coalesce(arr,'[]'::jsonb),true);
  elsif p_action='activate_plan_item' then
    entity:=(p_payload->>'plan_item_id')::uuid;
    select value into old from jsonb_array_elements(coalesce(data->'plan_items','[]'::jsonb)) where value->>'id'=entity::text;
    if old is null then raise exception 'Planungsposten nicht gefunden.'; end if;
    entry_owner:=nullif(old->>'owner_member_id','')::uuid;
    if entry_owner is null or not exists(select 1 from budget_private.members where id=entry_owner and group_id=gid) then raise exception 'Ungültiger Eigentümer des Planungspostens.'; end if;
    if entry_owner<>mid and not (role_name in ('owner','manager') and old->>'scope'='shared') then raise exception 'Diesen Planungsposten darfst du nicht aktivieren.' using errcode='42501'; end if;
    if (p_payload->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Planungsposten wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
    if old->>'archived_at' is not null then raise exception 'Dieser Planungsposten ist bereits archiviert.'; end if;
    if jsonb_array_length(coalesce(data->'entries','[]'::jsonb))>=10000 then raise exception 'Die Gruppe hat zu viele Einträge.'; end if;
    amt:=budget_private.assert_cents(old->'amount_cents');
    payment_date:=budget_private.assert_date(old->>'date');
    cnt:=coalesce((old->>'installment_count')::integer,1);
    allocation_mode:=coalesce(old->>'allocation_mode','selected');
    if old->>'kind' is null or old->>'kind' not in ('income','expense') or old->>'scope' is null or old->>'scope' not in ('personal','shared') or old->>'recurrence' is null or old->>'recurrence' not in ('once','monthly','quarterly','semiannual','yearly') or old->>'visibility' is null or old->>'visibility' not in ('private','group') then raise exception 'Ungültiger Planungspostentyp.'; end if;
    if coalesce(length(btrim(old->>'title')),0) not between 1 and 160 or length(coalesce(old->>'category',''))>80 or length(coalesce(old->>'notes',''))>2000 then raise exception 'Bitte einen gültigen Namen angeben; Notizen maximal 2000 Zeichen.'; end if;
    if cnt<1 or cnt>360 or cnt>amt or (cnt>1 and (old->>'kind'<>'expense' or old->>'recurrence'<>'once')) then raise exception 'Raten: 2 bis 360 monatliche Teilbeträge; Typ einmalige Ausgabe.'; end if;
    if allocation_mode not in ('selected','all') or (old->>'scope'='personal' and allocation_mode<>'selected') then raise exception 'Ungültige Aufteilungsregel.'; end if;
    if old->>'scope'='shared' then
      if old->>'kind'<>'expense' or old->>'visibility'<>'group' then raise exception 'Gemeinsame Planungsposten müssen Ausgaben und für die Gruppe sichtbar sein.'; end if;
      if allocation_mode='all' then
        if jsonb_typeof(old->'shares') is distinct from 'array' or jsonb_array_length(old->'shares')<>0 then raise exception 'Bei „Alle Mitglieder“ dürfen keine festen Anteile gespeichert werden.'; end if;
        arr:='[]'::jsonb;
      else
        if jsonb_typeof(old->'shares') is distinct from 'array' or jsonb_array_length(old->'shares')=0 or jsonb_array_length(old->'shares')>50 then raise exception 'Bitte Mitglieder und Anteile auswählen.'; end if;
        shares_total:=0; arr:='[]'::jsonb;
        for item in select value from jsonb_array_elements(old->'shares') loop
          target_member:=(item->>'member_id')::uuid;
          if not exists(select 1 from budget_private.members where id=target_member and group_id=gid) then raise exception 'Ein Anteil verweist auf kein Gruppenmitglied.'; end if;
          if exists(select 1 from jsonb_array_elements(arr) s where s->>'member_id'=target_member::text) then raise exception 'Mitglied doppelt ausgewählt.'; end if;
          if jsonb_typeof(item->'amount_cents') is distinct from 'number' or (item->>'amount_cents')::numeric<>trunc((item->>'amount_cents')::numeric) or (item->>'amount_cents')::numeric<0 or (item->>'amount_cents')::numeric>amt then raise exception 'Ungültiger Kostenanteil.'; end if;
          total:=(item->>'amount_cents')::bigint; shares_total:=shares_total+total;
          arr:=arr||jsonb_build_array(jsonb_build_object('member_id',target_member,'amount_cents',total));
        end loop;
        if shares_total<>amt then raise exception 'Die Anteile müssen genau dem Gesamtbetrag entsprechen.'; end if;
      end if;
    else
      arr:='[]'::jsonb;
    end if;
    e:=jsonb_build_object('id',gen_random_uuid(),'owner_member_id',entry_owner,'kind',old->>'kind','scope',old->>'scope','title',btrim(old->>'title'),'category',coalesce(old->>'category',''),'notes',coalesce(old->>'notes',''),'visibility',old->>'visibility','amount_cents',amt,'date',payment_date,'recurrence',old->>'recurrence','end_date',null,'installment_count',cnt,'allocation_mode',allocation_mode,'shares',arr,'archived_at',null,'version',1,'created_at',now());
    select coalesce(jsonb_agg(value),'[]'::jsonb) into arr from jsonb_array_elements(coalesce(data->'entries','[]'::jsonb));
    data:=jsonb_set(data,'{entries}',arr||jsonb_build_array(e),true);
    item:=old||jsonb_build_object('archived_at',now(),'version',(old->>'version')::integer+1,'updated_at',now());
    select coalesce(jsonb_agg(case when value->>'id'=old->>'id' then item else value end),'[]'::jsonb) into arr from jsonb_array_elements(coalesce(data->'plan_items','[]'::jsonb));
    data:=jsonb_set(data,'{plan_items}',arr,true);
    entity:=(e->>'id')::uuid;
$branch$;
  old_idempotency text := $old_idempotency$if p_action in ('add_payment','add_settlement','add_contribution') then$old_idempotency$;
  new_idempotency text := $new_idempotency$if p_action in ('add_payment','add_settlement','add_contribution','save_plan_item','archive_plan_item','activate_plan_item') then$new_idempotency$;
  old_activity text := $old_activity$if p_action in ('save_entry','save_goal') then$old_activity$;
  new_activity text := $new_activity$if p_action in ('save_entry','save_goal','save_plan_item','activate_plan_item') then$new_activity$;
  save_marker text := $save_marker$elsif p_action='save_entry' then$save_marker$;
begin
  select pg_get_functiondef('budget_private.dispatch(text,jsonb)'::regprocedure) into dispatcher_def;
  if dispatcher_def is null
     or position(old_idempotency in dispatcher_def)=0
     or position(old_activity in dispatcher_def)=0
     or position(save_marker in dispatcher_def)=0 then
    raise exception 'Budget-Tracker-dispatch hat nicht die erwartete Ausgangsfassung; Migration abgebrochen.';
  end if;
  dispatcher_def:=replace(dispatcher_def,old_idempotency,new_idempotency);
  dispatcher_def:=replace(dispatcher_def,old_activity,new_activity);
  dispatcher_def:=replace(dispatcher_def,save_marker,save_branch||save_marker);
  execute dispatcher_def;
end $migration$;

commit;
