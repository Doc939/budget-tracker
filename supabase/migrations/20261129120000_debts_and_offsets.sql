-- Schulden & Ausgleich: manuelle Schuldposten, Verrechnungen (ohne Geldfluss) und
-- Zahlungen auf einzelne Posten. NICHT angewendet, bis Rami zustimmt.
-- Fachregeln:
--  * Ein Schuldposten ist keine Ausgabe. Verrechnung erzeugt keinen Geldfluss.
--  * Zahlungen zwischen zwei Mitgliedern bleiben Settlements (Geldfluss), optional mit debt_ref.
--  * Zahlungen mit externen Personen (kein Mitglied) liegen in data.debt_payments.
--  * Nur ganze Cent; Historie wird nie gelöscht (archived_at / voided_at).
begin;

alter table budget_private.groups
  alter column data set default '{"entries":[],"plan_items":[],"payments":[],"settlements":[],"goals":[],"contributions":[],"activity":[],"debts":[],"offsets":[],"debt_payments":[]}'::jsonb;

update budget_private.groups set data=data
  || case when jsonb_typeof(data->'debts') is distinct from 'array' then '{"debts":[]}'::jsonb else '{}'::jsonb end
  || case when jsonb_typeof(data->'offsets') is distinct from 'array' then '{"offsets":[]}'::jsonb else '{}'::jsonb end
  || case when jsonb_typeof(data->'debt_payments') is distinct from 'array' then '{"debt_payments":[]}'::jsonb else '{}'::jsonb end;

-- Bereits verwendete Summe (Verrechnungen + Zahlungen) eines Postens.
create or replace function budget_private.debt_ref_used(data jsonb, ref text) returns bigint
language sql stable set search_path = '' as $f$
  select coalesce((select sum((i->>'amount_cents')::bigint) from jsonb_array_elements(coalesce(data->'offsets','[]'::jsonb)) o, jsonb_array_elements(o->'items') i where o->>'voided_at' is null and i->>'ref'=ref),0)
       + coalesce((select sum((s->>'amount_cents')::bigint) from jsonb_array_elements(coalesce(data->'settlements','[]'::jsonb)) s where s->>'voided_at' is null and s->>'debt_ref'=ref),0)
       + coalesce((select sum((p->>'amount_cents')::bigint) from jsonb_array_elements(coalesce(data->'debt_payments','[]'::jsonb)) p where p->>'voided_at' is null and p->>'debt_ref'=ref),0);
$f$;

-- Liefert {debtor, creditor, cap} für einen Postenschlüssel oder Fehler.
-- debt:<uuid>  -> manueller Posten
-- shared:<entry>:<occ>:<creditor>:<debtor> -> Forderung aus gemeinsamer Ausgabe
create or replace function budget_private.debt_ref_info(data jsonb, ref text) returns jsonb
language plpgsql stable set search_path = '' as $f$
declare parts text[]; d jsonb; e jsonb;
begin
  parts:=string_to_array(coalesce(ref,''),':');
  if parts[1]='debt' and array_length(parts,1)=2 then
    select value into d from jsonb_array_elements(coalesce(data->'debts','[]'::jsonb)) where value->>'id'=parts[2];
    if d is null or d->>'archived_at' is not null then raise exception 'Schuldposten nicht gefunden oder archiviert.'; end if;
    return jsonb_build_object('debtor',d->>'debtor_member_id','creditor',d->>'creditor_member_id','cap',(d->>'amount_cents')::bigint);
  elsif parts[1]='shared' and array_length(parts,1)=5 then
    select value into e from jsonb_array_elements(coalesce(data->'entries','[]'::jsonb)) where value->>'id'=parts[2] and value->>'scope'='shared';
    if e is null then raise exception 'Gemeinsame Ausgabe zum Posten nicht gefunden.'; end if;
    if parts[4]=parts[5] then raise exception 'Ungültiger Posten.'; end if;
    -- Obergrenze grob: Gesamtbetrag der Ausgabe. Die exakte Restberechnung erfolgt in lib/debts.ts.
    return jsonb_build_object('debtor',parts[5],'creditor',parts[4],'cap',(e->>'amount_cents')::bigint);
  end if;
  raise exception 'Ungültiger Postenschlüssel.';
end $f$;

create or replace function budget_private.snapshot(gid uuid, actor uuid) returns jsonb
language plpgsql stable set search_path = '' as $snapshot$
declare g budget_private.groups; member uuid; entries jsonb; plan_items jsonb; debts jsonb;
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
  -- Private Schuldposten: Anlass/Notiz nur für Schuldner und Gläubiger.
  select coalesce(jsonb_agg(case when d->>'visibility'='private' and coalesce(d->>'debtor_member_id','')<>member::text and coalesce(d->>'creditor_member_id','')<>member::text
    then d || jsonb_build_object('reason','Privater Posten','notes','','debtor_name',case when d->>'debtor_name' is null then null else 'Extern' end,'creditor_name',case when d->>'creditor_name' is null then null else 'Extern' end) else d end),'[]'::jsonb)
    into debts from jsonb_array_elements(coalesce(g.data->'debts','[]'::jsonb)) d;
  return jsonb_build_object(
    'group',jsonb_build_object('id',g.id,'name',g.name,'currency',g.currency,'created_by',g.created_by,'created_at',g.created_at),
    'me',member,'revision',g.revision,
    'members',(select coalesce(jsonb_agg(to_jsonb(m)-'group_id' order by case when m.role='owner' then 0 else 1 end,m.name),'[]'::jsonb) from budget_private.members m where group_id=gid),
    'membership_periods',(select coalesce(jsonb_agg(jsonb_build_object('member_id',mp.member_id,'joined_at',mp.joined_at,'left_at',mp.left_at) order by mp.joined_at),'[]'::jsonb) from budget_private.membership_periods mp where mp.group_id=gid),
    'entries',entries,'plan_items',plan_items,'payments',g.data->'payments','settlements',g.data->'settlements','goals',g.data->'goals',
    'contributions',g.data->'contributions','activity',g.data->'activity',
    'debts',debts,'offsets',coalesce(g.data->'offsets','[]'::jsonb),'debt_payments',coalesce(g.data->'debt_payments','[]'::jsonb),
    'invites',(select coalesce(jsonb_agg(to_jsonb(i)-'token_hash'-'group_id'-'created_at'),'[]'::jsonb) from budget_private.invites i where group_id=gid and exists(select 1 from budget_private.members m where m.id=member and m.role='owner'))
  );
end $snapshot$;

do $migration$
declare
  dispatcher_def text;
  branch text := $branch$
  elsif p_action='save_debt' then
    e:=p_payload->'debt';
    if jsonb_typeof(e) is distinct from 'object' then raise exception 'Ungültiger Schuldposten.'; end if;
    entity:=coalesce(nullif(e->>'id','')::uuid,gen_random_uuid());
    select value into old from jsonb_array_elements(coalesce(data->'debts','[]'::jsonb)) where value->>'id'=entity::text;
    amt:=budget_private.assert_cents(e->'amount_cents');
    payment_date:=budget_private.assert_date(e->>'date');
    if nullif(e->>'due_date','') is not null then perform budget_private.assert_date(e->>'due_date'); end if;
    if coalesce(length(btrim(e->>'reason')),0) not between 1 and 160 or length(coalesce(e->>'notes',''))>2000 then raise exception 'Bitte einen Anlass angeben (max. 160 Zeichen).'; end if;
    if coalesce(e->>'visibility','group') not in ('group','private') then raise exception 'Ungültige Sichtbarkeit.'; end if;
    -- Seiten: jeweils Mitglied ODER externer Name, mindestens eine Seite Mitglied.
    if (nullif(e->>'debtor_member_id','') is null) = (nullif(btrim(e->>'debtor_name'),'') is null) or (nullif(e->>'creditor_member_id','') is null) = (nullif(btrim(e->>'creditor_name'),'') is null) then raise exception 'Schuldner und Gläubiger jeweils als Mitglied oder externe Person angeben.'; end if;
    if nullif(e->>'debtor_member_id','') is null and nullif(e->>'creditor_member_id','') is null then raise exception 'Mindestens eine Seite muss ein Gruppenmitglied sein.'; end if;
    if e->>'debtor_member_id'=e->>'creditor_member_id' then raise exception 'Schuldner und Gläubiger müssen verschieden sein.'; end if;
    if nullif(e->>'debtor_member_id','') is not null and not exists(select 1 from budget_private.members where id=(e->>'debtor_member_id')::uuid and group_id=gid) then raise exception 'Schuldner ist kein Gruppenmitglied.'; end if;
    if nullif(e->>'creditor_member_id','') is not null and not exists(select 1 from budget_private.members where id=(e->>'creditor_member_id')::uuid and group_id=gid) then raise exception 'Gläubiger ist kein Gruppenmitglied.'; end if;
    if coalesce(e->>'debtor_member_id','')<>mid::text and coalesce(e->>'creditor_member_id','')<>mid::text and role_name not in ('owner','manager') then raise exception 'Du kannst nur eigene Schuldposten erfassen.' using errcode='42501'; end if;
    if nullif(e->>'linked_entry_id','') is not null and not exists(select 1 from jsonb_array_elements(data->'entries') x where x->>'id'=e->>'linked_entry_id') then raise exception 'Verknüpfte Buchung nicht gefunden.'; end if;
    if old is null then
      if jsonb_array_length(coalesce(data->'debts','[]'::jsonb))>=10000 then raise exception 'Zu viele Schuldposten.'; end if;
      if nullif(e->>'linked_entry_id','') is not null and nullif(e->>'debtor_member_id','') is not null and nullif(e->>'creditor_member_id','') is not null and exists(select 1 from jsonb_array_elements(coalesce(data->'debts','[]'::jsonb)) x where x->>'archived_at' is null and x->>'linked_entry_id'=e->>'linked_entry_id' and x->>'debtor_member_id'=e->>'debtor_member_id' and x->>'creditor_member_id'=e->>'creditor_member_id') then raise exception 'Für diese Buchung und diese zwei Personen gibt es bereits einen Schuldposten.'; end if;
      item:=jsonb_build_object('id',entity,'version',1,'created_at',now(),'created_by',mid,'archived_at',null);
    else
      if (e->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Schuldposten wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
      if old->>'archived_at' is not null then raise exception 'Archivierte Schuldposten können nicht geändert werden.'; end if;
      if coalesce(old->>'debtor_member_id','')<>mid::text and coalesce(old->>'creditor_member_id','')<>mid::text and role_name not in ('owner','manager') then raise exception 'Diesen Schuldposten darfst du nicht ändern.' using errcode='42501'; end if;
      if old->>'debtor_member_id' is distinct from e->>'debtor_member_id' or old->>'creditor_member_id' is distinct from e->>'creditor_member_id' then raise exception 'Schuldner/Gläubiger können nicht geändert werden; bitte neuen Posten anlegen.'; end if;
      if amt<budget_private.debt_ref_used(data,'debt:'||entity) then raise exception 'Der Betrag darf nicht unter den bereits beglichenen/verrechneten Betrag sinken.'; end if;
      item:=jsonb_build_object('id',entity,'version',(old->>'version')::integer+1,'created_at',old->'created_at','created_by',old->'created_by','archived_at',null);
    end if;
    e:=item||jsonb_build_object('debtor_member_id',nullif(e->>'debtor_member_id',''),'debtor_name',nullif(btrim(e->>'debtor_name'),''),'creditor_member_id',nullif(e->>'creditor_member_id',''),'creditor_name',nullif(btrim(e->>'creditor_name'),''),
      'amount_cents',amt,'date',payment_date,'due_date',nullif(e->>'due_date',''),'reason',btrim(e->>'reason'),'notes',coalesce(e->>'notes',''),'visibility',coalesce(e->>'visibility','group'),'linked_entry_id',nullif(e->>'linked_entry_id',''),'updated_at',now());
    if old is null then
      data:=jsonb_set(data,'{debts}',coalesce(data->'debts','[]'::jsonb)||jsonb_build_array(e),true);
    else
      select jsonb_agg(case when value->>'id'=entity::text then e else value end) into arr from jsonb_array_elements(data->'debts');
      data:=jsonb_set(data,'{debts}',arr,true);
    end if;
  elsif p_action='archive_debt' then
    entity:=(p_payload->>'debt_id')::uuid;
    select value into old from jsonb_array_elements(coalesce(data->'debts','[]'::jsonb)) where value->>'id'=entity::text;
    if old is null or (coalesce(old->>'debtor_member_id','')<>mid::text and coalesce(old->>'creditor_member_id','')<>mid::text and role_name not in ('owner','manager')) then raise exception 'Diesen Schuldposten darfst du nicht archivieren.' using errcode='42501'; end if;
    if (p_payload->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Schuldposten wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
    if budget_private.debt_ref_used(data,'debt:'||entity)>0 then raise exception 'Posten mit Zahlungen oder Verrechnungen bleiben erhalten; bitte zuerst stornieren.'; end if;
    e:=old||jsonb_build_object('archived_at',now(),'version',(old->>'version')::integer+1);
    select jsonb_agg(case when value->>'id'=entity::text then e else value end) into arr from jsonb_array_elements(data->'debts');
    data:=jsonb_set(data,'{debts}',arr,true);
  elsif p_action='add_debt_payment' then
    -- Tatsächliche Zahlung auf genau einen Posten. Schuldner oder Gläubiger darf erfassen.
    name_value:=p_payload->>'debt_ref';
    item:=budget_private.debt_ref_info(data,name_value);
    if coalesce(item->>'debtor','')<>mid::text and coalesce(item->>'creditor','')<>mid::text then raise exception 'Nur Schuldner oder Gläubiger können eine Zahlung erfassen.' using errcode='42501'; end if;
    amt:=budget_private.assert_cents(p_payload->'amount_cents'); payment_date:=budget_private.assert_date(p_payload->>'date');
    if budget_private.debt_ref_used(data,name_value)+amt>(item->>'cap')::bigint then raise exception 'Die Zahlung übersteigt den offenen Betrag.'; end if;
    entity:=gen_random_uuid();
    if item->>'debtor' is not null and item->>'creditor' is not null then
      data:=jsonb_set(data,'{settlements}',(data->'settlements')||jsonb_build_array(jsonb_build_object('id',entity,'from_member_id',item->>'debtor','to_member_id',item->>'creditor','amount_cents',amt,'date',payment_date,'debt_ref',name_value,'recorded_by',mid,'created_at',now(),'voided_at',null)));
    else
      data:=jsonb_set(data,'{debt_payments}',coalesce(data->'debt_payments','[]'::jsonb)||jsonb_build_array(jsonb_build_object('id',entity,'debt_ref',name_value,'amount_cents',amt,'date',payment_date,'recorded_by',mid,'created_at',now(),'voided_at',null)),true);
    end if;
  elsif p_action='void_debt_payment' then
    entity:=coalesce(p_payload->>'id',p_payload->>'payment_id')::uuid;
    select value into old from jsonb_array_elements(coalesce(data->'debt_payments','[]'::jsonb)) where value->>'id'=entity::text;
    if old is null then
      select value into old from jsonb_array_elements(data->'settlements') where value->>'id'=entity::text and value->>'debt_ref' is not null;
      if old is null or (old->>'recorded_by'<>mid::text and old->>'from_member_id'<>mid::text) then raise exception 'Diese Zahlung darfst du nicht stornieren.' using errcode='42501'; end if;
      if old->>'voided_at' is not null then raise exception 'Bereits storniert.'; end if;
      select jsonb_agg(case when value->>'id'=entity::text then value||jsonb_build_object('voided_at',now()) else value end) into arr from jsonb_array_elements(data->'settlements');
      data:=jsonb_set(data,'{settlements}',arr,true);
    else
      if old->>'recorded_by'<>mid::text then raise exception 'Nur wer die Zahlung erfasst hat, kann sie stornieren.' using errcode='42501'; end if;
      if old->>'voided_at' is not null then raise exception 'Bereits storniert.'; end if;
      select jsonb_agg(case when value->>'id'=entity::text then value||jsonb_build_object('voided_at',now()) else value end) into arr from jsonb_array_elements(data->'debt_payments');
      data:=jsonb_set(data,'{debt_payments}',arr,true);
    end if;
  elsif p_action='add_offset' then
    -- Verrechnung gegenseitiger Posten zwischen genau zwei Mitgliedern; kein Geldfluss.
    if mid::text not in (p_payload->>'member_a',p_payload->>'member_b') or p_payload->>'member_a'=p_payload->>'member_b' then raise exception 'Verrechnen kannst du nur eigene gegenseitige Posten.' using errcode='42501'; end if;
    if (select count(*) from budget_private.members where group_id=gid and id::text in (p_payload->>'member_a',p_payload->>'member_b'))<>2 then raise exception 'Beide Personen müssen Gruppenmitglieder sein.'; end if;
    if jsonb_typeof(p_payload->'items') is distinct from 'array' or jsonb_array_length(p_payload->'items') not between 2 and 100 then raise exception 'Bitte mindestens einen Posten je Richtung angeben.'; end if;
    payment_date:=budget_private.assert_date(p_payload->>'date');
    total:=0; shares_total:=0; arr:='[]'::jsonb;
    for item in select value from jsonb_array_elements(p_payload->'items') loop
      e:=budget_private.debt_ref_info(data,item->>'ref');
      amt:=budget_private.assert_cents(item->'amount_cents');
      if exists(select 1 from jsonb_array_elements(arr) x where x->>'ref'=item->>'ref') then raise exception 'Posten doppelt angegeben.'; end if;
      if budget_private.debt_ref_used(data,item->>'ref')+amt>(e->>'cap')::bigint then raise exception 'Verrechnung übersteigt den offenen Betrag eines Postens.'; end if;
      if e->>'debtor'=p_payload->>'member_a' and e->>'creditor'=p_payload->>'member_b' then total:=total+amt;
      elsif e->>'debtor'=p_payload->>'member_b' and e->>'creditor'=p_payload->>'member_a' then shares_total:=shares_total+amt;
      else raise exception 'Ein Posten gehört nicht zu diesen zwei Personen.'; end if;
      arr:=arr||jsonb_build_array(jsonb_build_object('ref',item->>'ref','amount_cents',amt));
    end loop;
    if total<>shares_total or total<=0 then raise exception 'Beide Richtungen müssen um denselben Betrag reduziert werden.'; end if;
    entity:=gen_random_uuid();
    data:=jsonb_set(data,'{offsets}',coalesce(data->'offsets','[]'::jsonb)||jsonb_build_array(jsonb_build_object('id',entity,'member_a',p_payload->>'member_a','member_b',p_payload->>'member_b','amount_cents',total,'date',payment_date,'items',arr,'created_by',mid,'created_at',now(),'voided_at',null)),true);
  elsif p_action='void_offset' then
    entity:=(p_payload->>'offset_id')::uuid;
    select value into old from jsonb_array_elements(coalesce(data->'offsets','[]'::jsonb)) where value->>'id'=entity::text;
    if old is null or mid::text not in (old->>'member_a',old->>'member_b') then raise exception 'Diese Verrechnung darfst du nicht stornieren.' using errcode='42501'; end if;
    if old->>'voided_at' is not null then raise exception 'Bereits storniert.'; end if;
    select jsonb_agg(case when value->>'id'=entity::text then value||jsonb_build_object('voided_at',now()) else value end) into arr from jsonb_array_elements(data->'offsets');
    data:=jsonb_set(data,'{offsets}',arr,true);
$branch$;
  old_idempotency text := $o$if p_action in ('add_payment','add_settlement','add_contribution','save_plan_item','archive_plan_item','activate_plan_item') then$o$;
  new_idempotency text := $n$if p_action in ('add_payment','add_settlement','add_contribution','save_plan_item','archive_plan_item','activate_plan_item','save_debt','add_debt_payment','add_offset') then$n$;
  save_marker text := $m$elsif p_action='save_entry' then$m$;
begin
  select pg_get_functiondef('budget_private.dispatch(text,jsonb)'::regprocedure) into dispatcher_def;
  if dispatcher_def is null or position(old_idempotency in dispatcher_def)=0 or position(save_marker in dispatcher_def)=0 then
    raise exception 'Budget-Tracker-dispatch hat nicht die erwartete Ausgangsfassung; Migration abgebrochen.';
  end if;
  dispatcher_def:=replace(dispatcher_def,old_idempotency,new_idempotency);
  dispatcher_def:=replace(dispatcher_def,save_marker,branch||save_marker);
  execute dispatcher_def;
end $migration$;

revoke all on function budget_private.debt_ref_used(jsonb,text) from public,anon,authenticated;
revoke all on function budget_private.debt_ref_info(jsonb,text) from public,anon,authenticated;

commit;
