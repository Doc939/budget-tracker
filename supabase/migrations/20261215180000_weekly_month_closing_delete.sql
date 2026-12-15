-- Neue Funktionen für die vereinfachte Oberfläche (Rami, 15.12.2026):
--  1. Wiederholung „wöchentlich“
--  2. Monatsabschluss: jedes Mitglied trägt den eigenen Rest ein und nimmt ihn in den Folgemonat mit
--     oder legt ihn in ein Sparziel (dann entsteht genau ein Sparbeitrag im abgeschlossenen Monat)
--  3. Irrtümlich angelegte Einträge löschen und wiederherstellen
--  4. Wer Geld vom anderen erhalten hat, darf den Ausgleich selbst eintragen
-- Rein ergänzend: vorhandene Daten werden nicht verändert. Jede Änderung prüft ihren Anker
-- und bricht die gesamte Migration ab, wenn die Ausgangsfassung nicht passt.

-- Wöchentliche Fälligkeiten: Summe aller Termine im Monat.
create or replace function budget_private.weekly_amount(e jsonb, period text) returns bigint
language plpgsql immutable set search_path = '' as $f$
declare start_date date; first_day date; last_day date;
begin
  start_date:=(e->>'date')::date;
  first_day:=(period||'-01')::date;
  last_day:=(first_day+interval '1 month - 1 day')::date;
  if nullif(e->>'end_date','') is not null then last_day:=least(last_day,(e->>'end_date')::date); end if;
  if e->>'archived_at' is not null then last_day:=least(last_day,left(e->>'archived_at',10)::date); end if;
  if start_date>=first_day then first_day:=start_date;
  else first_day:=start_date+((first_day-start_date+6)/7)*7; end if;
  if first_day>last_day then return 0; end if;
  return (e->>'amount_cents')::bigint*((last_day-first_day)/7+1);
end $f$;
revoke all on function budget_private.weekly_amount(jsonb,text) from public,anon,authenticated;

create or replace function pg_temp.budget_patch(fn regprocedure, pairs text[]) returns void
language plpgsql as $f$
declare def text; i integer;
begin
  def:=pg_get_functiondef(fn);
  for i in 1..array_length(pairs,1) loop
    if position(pairs[i][1] in def)=0 then raise exception 'Anker % in % fehlt; Migration abgebrochen.',i,fn; end if;
    def:=replace(def,pairs[i][1],pairs[i][2]);
  end loop;
  execute def;
end $f$;

select pg_temp.budget_patch('budget_private.occurrence_amount(jsonb,text)'::regprocedure, array[array[
  $o$start_date := (e->>'date')::date; period_date := (period||'-01')::date;$o$,
  $n$if e->>'recurrence'='weekly' then return budget_private.weekly_amount(e,period); end if;
  start_date := (e->>'date')::date; period_date := (period||'-01')::date;$n$]]);

select pg_temp.budget_patch('budget_private.stop_personal_templates(jsonb,uuid)'::regprocedure, array[array[
  $o$in ('monthly','quarterly','semiannual','yearly')$o$,
  $n$in ('weekly','monthly','quarterly','semiannual','yearly')$n$]]);

-- Bis zu fünf Wochentermine fallen in einen Monat.
select pg_temp.budget_patch('budget_private.debt_ref_info(jsonb,text)'::regprocedure, array[array[
  $o$'cap',(e->>'amount_cents')::bigint)$o$,
  $n$'cap',(e->>'amount_cents')::bigint*case when e->>'recurrence'='weekly' then 5 else 1 end)$n$]]);

select pg_temp.budget_patch('budget_private.snapshot(uuid,uuid)'::regprocedure, array[array[
  $o$'debts',debts,$o$,
  $n$'month_closings',(select coalesce(jsonb_agg(c),'[]'::jsonb) from jsonb_array_elements(coalesce(g.data->'month_closings','[]'::jsonb)) c where c->>'voided_at' is null),'debts',debts,$n$]]);

select pg_temp.budget_patch('budget_private.dispatch(text,jsonb)'::regprocedure, array[
  array[$o$not in ('once','monthly','quarterly','semiannual','yearly')$o$, $n$not in ('once','weekly','monthly','quarterly','semiannual','yearly')$n$],
  array[$o$linked_entry->>'recurrence'='once'$o$, $n$linked_entry->>'recurrence' in ('once','weekly')$n$],
  array[$o$'save_debt','add_debt_payment','add_offset')$o$, $n$'save_debt','add_debt_payment','add_offset','close_month')$n$],
  array[$o$if old is null or coalesce(old->>'member_id',old->>'from_member_id')<>mid::text then$o$,
        $n$if old is null or (coalesce(old->>'member_id',old->>'from_member_id')<>mid::text and not (p_action='void_settlement' and coalesce(old->>'recorded_by','')=mid::text)) then$n$],
  array[$o$elsif p_action='add_settlement' then$o$,
        $n$elsif p_action='add_settlement' and coalesce(p_payload->>'from_member_id',mid::text)<>mid::text then
    -- Empfänger bestätigt erhaltenes Geld. Nur an sich selbst, nie zwischen zwei anderen.
    target_member:=(p_payload->>'from_member_id')::uuid;
    if p_payload->>'to_member_id' is distinct from mid::text then raise exception 'Du kannst nur Geld bestätigen, das du selbst erhalten hast.' using errcode='42501'; end if;
    if not exists(select 1 from budget_private.members where id=target_member and group_id=gid and user_id is not null) then raise exception 'Bitte ein anderes Gruppenmitglied auswählen.'; end if;
    amt:=budget_private.assert_cents(p_payload->'amount_cents'); payment_date:=budget_private.assert_date(p_payload->>'date');
    entity:=gen_random_uuid();
    data:=jsonb_set(data,'{settlements}',(data->'settlements')||jsonb_build_array(jsonb_build_object('id',entity,'from_member_id',target_member,'to_member_id',mid,'amount_cents',amt,'date',payment_date,'recorded_by',mid,'created_at',now(),'voided_at',null)));
  elsif p_action='close_month' then
    period:=p_payload->>'month';
    if period is null or period !~ '^20\d{2}-(0[1-9]|1[0-2])$' then raise exception 'Ungültiger Monat.'; end if;
    if period>to_char(now() at time zone 'Europe/Berlin','YYYY-MM') then raise exception 'Ein künftiger Monat kann noch nicht abgeschlossen werden.'; end if;
    if jsonb_typeof(p_payload->'rest_cents') is distinct from 'number' or (p_payload->>'rest_cents')::numeric<>trunc((p_payload->>'rest_cents')::numeric) or abs((p_payload->>'rest_cents')::numeric)>100000000000 then raise exception 'Ungültiger Restbetrag.'; end if;
    total:=(p_payload->>'rest_cents')::bigint;
    if jsonb_array_length(coalesce(data->'month_closings','[]'::jsonb))>=10000 then raise exception 'Zu viele Monatsabschlüsse.'; end if;
    -- Ein neuer Abschluss ersetzt den eigenen bisherigen samt dessen Sparbeitrag.
    select value into old from jsonb_array_elements(coalesce(data->'month_closings','[]'::jsonb)) where value->>'member_id'=mid::text and value->>'month'=period and value->>'voided_at' is null;
    if old is not null then data:=budget_private.void_closing(data,old); end if;
    entity:=gen_random_uuid(); id_value:=null;
    if nullif(p_payload->>'goal_id','') is not null then
      if total<=0 then raise exception 'In ein Sparziel kann nur ein übriger Betrag gehen.'; end if;
      select value into e from jsonb_array_elements(data->'goals') where value->>'id'=p_payload->>'goal_id' and value->>'archived_at' is null;
      if e is null or coalesce(e->>'cycle_finished','false')='true' then raise exception 'Aktives Sparziel nicht gefunden.'; end if;
      id_value:=gen_random_uuid();
      payment_date:=least(((period||'-01')::date+interval '1 month - 1 day')::date,(now() at time zone 'Europe/Berlin')::date);
      data:=jsonb_set(data,'{contributions}',(data->'contributions')||jsonb_build_array(jsonb_build_object('id',id_value,'goal_id',e->>'id','member_id',mid,'amount_cents',total,'date',payment_date,'type','special','cycle_period',e->>'cycle_period','created_at',now(),'voided_at',null)));
    end if;
    data:=jsonb_set(data,'{month_closings}',coalesce(data->'month_closings','[]'::jsonb)||jsonb_build_array(jsonb_build_object('id',entity,'member_id',mid,'month',period,'rest_cents',case when id_value is null then total else 0 end,'contribution_id',id_value,'created_at',now(),'voided_at',null)),true);
  elsif p_action='void_month_closing' then
    entity:=(p_payload->>'closing_id')::uuid;
    select value into old from jsonb_array_elements(coalesce(data->'month_closings','[]'::jsonb)) where value->>'id'=entity::text and value->>'voided_at' is null;
    if old is null or old->>'member_id'<>mid::text then raise exception 'Du kannst nur deinen eigenen Monatsabschluss zurücknehmen.' using errcode='42501'; end if;
    data:=budget_private.void_closing(data,old);
  elsif p_action='delete_entry' then
    entity:=(p_payload->>'entry_id')::uuid;
    select value into old from jsonb_array_elements(data->'entries') where value->>'id'=entity::text;
    if old is null or (old->>'owner_member_id'<>mid::text and not (role_name in ('owner','manager') and old->>'scope'='shared')) then raise exception 'Diesen Eintrag darfst du nicht löschen.' using errcode='42501'; end if;
    if (p_payload->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Eintrag wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
    if exists(select 1 from jsonb_array_elements(data->'payments') p where p->>'entry_id'=entity::text and p->>'voided_at' is null) then raise exception 'Einträge mit Zahlungen bleiben erhalten. Nimm zuerst die Zahlung zurück oder beende den Eintrag.'; end if;
    if exists(select 1 from jsonb_array_elements(data->'goals') gl where gl->>'linked_entry_id'=entity::text and gl->>'archived_at' is null) or exists(select 1 from jsonb_array_elements(coalesce(data->'debts','[]'::jsonb)) d where d->>'linked_entry_id'=entity::text and d->>'archived_at' is null) then raise exception 'Dieser Eintrag ist mit einem Sparplan oder einer Schuld verknüpft.'; end if;
    if (old->>'recurrence'<>'once' or coalesce((old->>'installment_count')::integer,1)>1) and (old->>'date')::date<date_trunc('month',now() at time zone 'Europe/Berlin')::date then raise exception 'Dieser Eintrag läuft schon länger. Beende ihn, dann bleiben frühere Monate richtig.'; end if;
    select coalesce(jsonb_agg(value),'[]'::jsonb) into arr from jsonb_array_elements(data->'entries') where value->>'id'<>entity::text;
    data:=jsonb_set(data,'{entries}',arr);
    select coalesce(jsonb_agg(value order by ord),'[]'::jsonb) into arr from (select value,ord from jsonb_array_elements(coalesce(data->'deleted_entries','[]'::jsonb)) with ordinality x(value,ord) order by ord desc limit 199) recent;
    data:=jsonb_set(data,'{deleted_entries}',arr||jsonb_build_array(old||jsonb_build_object('deleted_at',now())),true);
  elsif p_action='restore_entry' then
    -- Gelöschte Einträge zurückholen oder ein noch nicht wirksames Beenden aufheben.
    entity:=(p_payload->>'entry_id')::uuid;
    select value into old from jsonb_array_elements(coalesce(data->'deleted_entries','[]'::jsonb)) where value->>'id'=entity::text;
    if old is null then select value into old from jsonb_array_elements(data->'entries') where value->>'id'=entity::text and value->>'archive_reason'='manual' and (value->>'archived_at')::timestamptz>now(); end if;
    if old is null or (old->>'owner_member_id'<>mid::text and not (role_name in ('owner','manager') and old->>'scope'='shared')) then raise exception 'Dieser Eintrag kann nicht wiederhergestellt werden.' using errcode='42501'; end if;
    if exists(select 1 from jsonb_array_elements(data->'goals') gl where gl->>'linked_entry_id'=entity::text and gl->>'cycle_finished'='true' and gl->>'archived_at' is null) then raise exception 'Der verknüpfte Sparplan wurde bereits beendet.'; end if;
    e:=(old-'deleted_at')||jsonb_build_object('version',(old->>'version')::integer+1);
    if not old ? 'deleted_at' then e:=(e-'archive_reason')||jsonb_build_object('archived_at',null); end if;
    select coalesce(jsonb_agg(value),'[]'::jsonb) into arr from jsonb_array_elements(data->'entries') where value->>'id'<>entity::text;
    data:=jsonb_set(data,'{entries}',arr||jsonb_build_array(e));
    select coalesce(jsonb_agg(value),'[]'::jsonb) into arr from jsonb_array_elements(coalesce(data->'deleted_entries','[]'::jsonb)) where value->>'id'<>entity::text;
    data:=jsonb_set(data,'{deleted_entries}',arr,true);
  elsif p_action='add_settlement' then$n$]
]);

-- Nimmt einen Monatsabschluss samt zugehörigem Sparbeitrag zurück; Verlauf bleibt erhalten.
create or replace function budget_private.void_closing(state_data jsonb, closing jsonb) returns jsonb
language plpgsql stable set search_path = '' as $f$
declare contribution jsonb; arr jsonb;
begin
  if closing->>'contribution_id' is not null then
    select value into contribution from jsonb_array_elements(state_data->'contributions') where value->>'id'=closing->>'contribution_id' and value->>'voided_at' is null;
    if contribution is not null then
      if exists(select 1 from jsonb_array_elements(state_data->'goals') gl where gl->>'id'=contribution->>'goal_id' and gl->>'linked_entry_id' is not null and gl->>'cycle_period' is distinct from contribution->>'cycle_period') then raise exception 'Der zugehörige Sparplan ist schon im nächsten Zeitraum. Dieser Abschluss bleibt bestehen.'; end if;
      select jsonb_agg(case when value->>'id'=contribution->>'id' then value||jsonb_build_object('voided_at',now()) else value end) into arr from jsonb_array_elements(state_data->'contributions');
      state_data:=jsonb_set(state_data,'{contributions}',arr);
    end if;
  end if;
  select jsonb_agg(case when value->>'id'=closing->>'id' then value||jsonb_build_object('voided_at',now()) else value end) into arr from jsonb_array_elements(state_data->'month_closings');
  return jsonb_set(state_data,'{month_closings}',arr);
end $f$;
revoke all on function budget_private.void_closing(jsonb,jsonb) from public,anon,authenticated;

-- Fehlerkorrektur: Datum und Text im selben CASE ließen das Speichern jedes Sparziels scheitern.
do $fix$
declare def text; old_text text:=$o$then cycle_due_date else nullif(e->>'due_date','') end$o$;
begin
  def:=pg_get_functiondef('budget_private.dispatch(text,jsonb)'::regprocedure);
  if position(old_text in def)>0 then execute replace(def,old_text,$n$then cycle_due_date else nullif(e->>'due_date','')::date end$n$); end if;
end $fix$;
