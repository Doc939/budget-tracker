begin;

create or replace function budget_private.occurrence_amount(e jsonb, period text) returns bigint
language plpgsql immutable set search_path = '' as $$
declare start_date date; due_date date; period_date date; delta integer; cnt integer; amount bigint; interval_months integer; schedule_total bigint;
begin
  if period is null or period !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'Ungültiger Abrechnungsmonat.'; end if;
  if jsonb_typeof(e->'payment_schedule')='array' then
    select coalesce(sum((value->>'amount_cents')::bigint),0) into schedule_total
      from jsonb_array_elements(e->'payment_schedule') where left(value->>'date',7)=period;
    return schedule_total;
  end if;
  start_date := (e->>'date')::date; period_date := (period||'-01')::date;
  delta := (extract(year from period_date)::integer-extract(year from start_date)::integer)*12+extract(month from period_date)::integer-extract(month from start_date)::integer;
  cnt := coalesce((e->>'installment_count')::integer,1); amount := (e->>'amount_cents')::bigint;
  if delta < 0 then return 0; end if;
  if cnt > 1 then if delta >= cnt then return 0; end if;
  elsif e->>'recurrence' = 'once' then if delta <> 0 then return 0; end if;
  else
    interval_months := case e->>'recurrence' when 'monthly' then 1 when 'quarterly' then 3 when 'semiannual' then 6 when 'yearly' then 12 else 1 end;
    if delta % interval_months <> 0 then return 0; end if;
  end if;
  due_date := period_date + (least(extract(day from start_date)::integer,extract(day from period_date+interval '1 month - 1 day')::integer)-1);
  if cnt=1 and ((e->>'end_date' is not null and due_date > (e->>'end_date')::date) or (e->>'recurrence'<>'once' and e->>'archived_at' is not null and due_date > (e->>'archived_at')::timestamptz::date)) then return 0; end if;
  if cnt > 1 then return amount/cnt + case when delta < amount%cnt then 1 else 0 end; end if;
  return amount;
end $$;

create or replace function budget_private.normalize_invoice_schedule(e jsonb, amount bigint) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare due_item jsonb; due_rows jsonb := '[]'::jsonb; due_id uuid; due_date date; due_amount bigint; total bigint := 0; earliest date;
begin
  if not (e ? 'payment_schedule') or jsonb_typeof(e->'payment_schedule')='null' then return null; end if;
  if jsonb_typeof(e->'payment_schedule') is distinct from 'array' or jsonb_array_length(e->'payment_schedule') not between 1 and 360 then raise exception 'Eine Rechnung braucht zwischen 1 und 360 Fälligkeiten.'; end if;
  if e->>'kind'<>'expense' or e->>'recurrence'<>'once' or nullif(e->>'end_date','') is not null or coalesce((e->>'installment_count')::integer,1)<>1 then raise exception 'Individuelle Fälligkeiten sind nur für einmalige Rechnungen zulässig.'; end if;
  for due_item in select value from jsonb_array_elements(e->'payment_schedule') loop
    if jsonb_typeof(due_item) is distinct from 'object' then raise exception 'Ungültige Rechnungsfälligkeit.'; end if;
    due_id:=coalesce(nullif(due_item->>'id','')::uuid,gen_random_uuid());
    due_date:=budget_private.assert_date(due_item->>'date');
    due_amount:=budget_private.assert_cents(due_item->'amount_cents');
    if exists(select 1 from jsonb_array_elements(due_rows) prior where prior->>'id'=due_id::text) then raise exception 'Eine Fälligkeit wurde doppelt angegeben.'; end if;
    total:=total+due_amount;
    due_rows:=due_rows||jsonb_build_array(jsonb_build_object('id',due_id,'date',due_date,'amount_cents',due_amount));
  end loop;
  if total<>amount then raise exception 'Die Fälligkeiten müssen zusammen genau dem Rechnungsbetrag entsprechen.'; end if;
  select min((value->>'date')::date) into earliest from jsonb_array_elements(due_rows);
  select coalesce(jsonb_agg(value order by value->>'date',value->>'id'),'[]'::jsonb) into due_rows from jsonb_array_elements(due_rows);
  return jsonb_build_object('date',earliest,'items',due_rows);
end $$;

revoke all on function budget_private.normalize_invoice_schedule(jsonb,bigint) from public,anon,authenticated;

do $snapshot_patch$
declare snapshot_def text; old_ref text; new_ref text;
begin
  select pg_get_functiondef('budget_private.snapshot(uuid,uuid)'::regprocedure) into snapshot_def;
  old_ref := $old_ref$'title',case when e->>'kind'='income' then 'Private Einnahme' else 'Private Ausgabe' end,'category','','notes',''$old_ref$;
  new_ref := $new_ref$'title',case when e->>'kind'='income' then 'Private Einnahme' else 'Private Ausgabe' end,'category','','notes','','reference',''$new_ref$;
  if snapshot_def is null or position(old_ref in snapshot_def)=0 then raise exception 'Budget-Tracker-snapshot hat nicht die erwartete Ausgangsfassung; Migration abgebrochen.'; end if;
  execute replace(snapshot_def,old_ref,new_ref);
end
$snapshot_patch$;

do $dispatcher_patch$
declare
  dispatcher_def text; save_start integer; save_marker_end integer; archive_start integer; archive_marker_end integer; pay_start integer; pay_marker_end integer; void_start integer; void_marker_end integer;
  save_branch text; archive_branch text; pay_branch text; void_branch text;
  old_text text; new_text text;
begin
  select pg_get_functiondef('budget_private.dispatch(text,jsonb)'::regprocedure) into dispatcher_def;
  if dispatcher_def is null then raise exception 'Budget-Tracker-dispatch fehlt; Migration abgebrochen.'; end if;

  old_text := $old_decl$goal_item jsonb; goal_updated jsonb; scan_index integer;$old_decl$;
  new_text := $new_decl$goal_item jsonb; goal_updated jsonb; scan_index integer; schedule_data jsonb; occurrence_id uuid;$new_decl$;
  if position(old_text in dispatcher_def)=0 then raise exception 'Dispatcher-Variablenanker fehlt.'; end if;
  dispatcher_def:=replace(dispatcher_def,old_text,new_text);

  save_start:=position($save_mark$elsif p_action='save_entry' then$save_mark$ in dispatcher_def);
  if save_start=0 then raise exception 'save_entry-Anker fehlt.'; end if;
  save_marker_end:=position($save_end$elsif p_action='archive_entry' then$save_end$ in substring(dispatcher_def from save_start));
  if save_marker_end=0 then raise exception 'archive_entry-Anker fehlt.'; end if;
  save_branch:=substring(dispatcher_def from save_start for save_marker_end-1);

  old_text:=$private_old$e:=e||jsonb_build_object('title',old->>'title','category',coalesce(old->>'category',''),'notes',coalesce(old->>'notes',''),'visibility','private'$private_old$;
  new_text:=$private_new$e:=e||jsonb_build_object('title',old->>'title','category',coalesce(old->>'category',''),'notes',coalesce(old->>'notes',''),'reference',coalesce(old->>'reference',''),'visibility','private'$private_new$;
  if position(old_text in save_branch)=0 then raise exception 'Private-Details-Anker fehlt.'; end if;
  save_branch:=replace(save_branch,old_text,new_text);

  old_text:=$lock_old$or coalesce(e->>'installment_count','1') is distinct from old->>'installment_count' or e->>'kind' is distinct from old->>'kind'$lock_old$;
  new_text:=$lock_new$or coalesce(e->>'installment_count','1') is distinct from old->>'installment_count' or e->'payment_schedule' is distinct from old->'payment_schedule' or e->>'kind' is distinct from old->>'kind'$lock_new$;
  if position(old_text in save_branch)=0 then raise exception 'Schedule-Sperranker fehlt.'; end if;
  save_branch:=replace(save_branch,old_text,new_text);

  old_text:=$ref_check_old$length(coalesce(e->>'notes',''))>2000 then$ref_check_old$;
  new_text:=$ref_check_new$length(coalesce(e->>'notes',''))>2000 or length(coalesce(e->>'reference',''))>120 then$ref_check_new$;
  if position(old_text in save_branch)=0 then raise exception 'Referenz-Validierungsanker fehlt.'; end if;
  save_branch:=replace(save_branch,old_text,new_text);

  old_text:=$date_old$payment_date:=budget_private.assert_date(e->>'date');$date_old$;
  new_text:=$date_new$schedule_data:=budget_private.normalize_invoice_schedule(e,amt);
    if schedule_data is not null then e:=e||jsonb_build_object('date',schedule_data->>'date','recurrence','once','end_date',null,'installment_count',1,'payment_schedule',schedule_data->'items'); else e:=e-'payment_schedule'; end if;
    payment_date:=budget_private.assert_date(e->>'date');$date_new$;
  if position(old_text in save_branch)=0 then raise exception 'Schedule-Normalisierungsanker fehlt.'; end if;
  save_branch:=replace(save_branch,old_text,new_text);

  old_text:=$entry_ref_old$'title',btrim(e->>'title'),'category'$entry_ref_old$;
  new_text:=$entry_ref_new$'title',btrim(e->>'title'),'reference',coalesce(e->>'reference',''),'category'$entry_ref_new$;
  if position(old_text in save_branch)=0 then raise exception 'Rechnungsreferenz-Anker fehlt.'; end if;
  save_branch:=replace(save_branch,old_text,new_text);

  old_text:=$entry_end_old$,'created_at',coalesce(old->>'created_at',now()::text));$entry_end_old$;
  new_text:=$entry_end_new$,'created_at',coalesce(old->>'created_at',now()::text));$entry_end_new$ || chr(10) || $entry_schedule_new$    if schedule_data is not null then e:=e||jsonb_build_object('payment_schedule',schedule_data->'items'); end if;$entry_schedule_new$;
  if position(old_text in save_branch)=0 then raise exception 'Schedule-Speicheranker fehlt.'; end if;
  save_branch:=replace(save_branch,old_text,new_text);
  dispatcher_def:=substring(dispatcher_def for save_start-1)||save_branch||substring(dispatcher_def from save_start+save_marker_end-1);

  archive_start:=position($archive_mark$elsif p_action='archive_entry' then$archive_mark$ in dispatcher_def);
  archive_marker_end:=position($archive_end$elsif p_action='add_payment' then$archive_end$ in substring(dispatcher_def from archive_start));
  if archive_start=0 or archive_marker_end=0 then raise exception 'Archivzweig-Anker fehlt.'; end if;
  archive_branch:=substring(dispatcher_def from archive_start for archive_marker_end-1);
  old_text:=$archive_old$e:=old||jsonb_build_object('archived_at',$archive_old$;
  new_text:=$archive_new$e:=old||jsonb_build_object('archive_reason','manual','archived_at',$archive_new$;
  if position(old_text in archive_branch)=0 then raise exception 'Manuelles Archiv-Anker fehlt.'; end if;
  archive_branch:=replace(archive_branch,old_text,new_text);
  dispatcher_def:=substring(dispatcher_def for archive_start-1)||archive_branch||substring(dispatcher_def from archive_start+archive_marker_end-1);

  pay_start:=position($pay_mark$elsif p_action='add_payment' then$pay_mark$ in dispatcher_def);
  pay_marker_end:=position($pay_end$elsif p_action in ('void_payment','void_settlement','void_contribution') then$pay_end$ in substring(dispatcher_def from pay_start));
  if pay_start=0 or pay_marker_end=0 then raise exception 'add_payment-Anker fehlt.'; end if;
  pay_branch:=substring(dispatcher_def from pay_start for pay_marker_end-1);
  old_text:=$pay_total_old$total:=budget_private.occurrence_amount(e,period);$pay_total_old$;
  new_text:=$pay_total_new$occurrence_id:=nullif(p_payload->>'occurrence_id','')::uuid;
    if jsonb_typeof(e->'payment_schedule')='array' then
      if occurrence_id is null then raise exception 'Bitte eine konkrete Rechnungsfälligkeit auswählen.'; end if;
      select value into item from jsonb_array_elements(e->'payment_schedule') where value->>'id'=occurrence_id::text;
      if item is null or left(item->>'date',7)<>period then raise exception 'Diese Fälligkeit gehört nicht zum ausgewählten Budgetmonat.'; end if;
      total:=(item->>'amount_cents')::bigint;
    elsif occurrence_id is not null then raise exception 'Diese Ausgabe hat keine individuelle Rechnungsfälligkeit.';
    else total:=budget_private.occurrence_amount(e,period); end if;$pay_total_new$;
  if position(old_text in pay_branch)=0 then raise exception 'Fälligkeitsanker fehlt.'; end if;
  pay_branch:=replace(pay_branch,old_text,new_text);

  old_text:=$pay_sum_old$and p->>'period'=period and p->>'voided_at' is null;$pay_sum_old$;
  new_text:=$pay_sum_new$and p->>'period'=period and p->>'voided_at' is null and ((occurrence_id is null and coalesce(p->>'occurrence_id','')='') or (occurrence_id is not null and p->>'occurrence_id'=occurrence_id::text));$pay_sum_new$;
  if position(old_text in pay_branch)=0 then raise exception 'Teilzahlungs-Summenanker fehlt.'; end if;
  pay_branch:=replace(pay_branch,old_text,new_text);

  old_text:=$pay_item_old$item:=jsonb_build_object('id',gen_random_uuid(),'entry_id',entity,'member_id',mid,'amount_cents',amt,'date',payment_date,'period',period,'created_at',now(),'voided_at',null);$pay_item_old$;
  new_text:=$pay_item_new$item:=jsonb_build_object('id',gen_random_uuid(),'entry_id',entity,'member_id',mid,'amount_cents',amt,'date',payment_date,'period',period,'created_at',now(),'voided_at',null)||case when occurrence_id is null then '{}'::jsonb else jsonb_build_object('occurrence_id',occurrence_id) end;$pay_item_new$;
  if position(old_text in pay_branch)=0 then raise exception 'Zahlungsdatensatz-Anker fehlt.'; end if;
  pay_branch:=replace(pay_branch,old_text,new_text);

  old_text:=$pay_insert_old$data:=jsonb_set(data,'{payments}',(data->'payments')||jsonb_build_array(item));$pay_insert_old$;
  new_text:=$pay_insert_new$data:=jsonb_set(data,'{payments}',(data->'payments')||jsonb_build_array(item));
    if jsonb_typeof(e->'payment_schedule')='array' then
      select coalesce(sum((p->>'amount_cents')::bigint),0) into paid_amount from jsonb_array_elements(data->'payments') p where p->>'entry_id'=entity::text and p->>'voided_at' is null;
      if paid_amount>=(e->>'amount_cents')::bigint then
        item:=e||jsonb_build_object('archived_at',now(),'archive_reason','paid','version',(e->>'version')::integer+1);
        select jsonb_agg(case when value->>'id'=entity::text then item else value end) into arr from jsonb_array_elements(data->'entries');
        data:=jsonb_set(data,'{entries}',arr);
        e:=item;
      end if;
    end if;$pay_insert_new$;
  if position(old_text in pay_branch)=0 then raise exception 'Auto-Archivierungsanker fehlt.'; end if;
  pay_branch:=replace(pay_branch,old_text,new_text);
  dispatcher_def:=substring(dispatcher_def for pay_start-1)||pay_branch||substring(dispatcher_def from pay_start+pay_marker_end-1);

  void_start:=position($void_mark$elsif p_action in ('void_payment','void_settlement','void_contribution') then$void_mark$ in dispatcher_def);
  void_marker_end:=position($void_end$elsif p_action='add_settlement' then$void_end$ in substring(dispatcher_def from void_start));
  if void_start=0 or void_marker_end=0 then raise exception 'void_payment-Anker fehlt.'; end if;
  void_branch:=substring(dispatcher_def from void_start for void_marker_end-1);
  old_text:=$void_update_old$data:=jsonb_set(data,array[name_value],arr);$void_update_old$;
  new_text:=$void_update_new$data:=jsonb_set(data,array[name_value],arr);
    if p_action='void_payment' then
      select value into e from jsonb_array_elements(data->'entries') where value->>'id'=old->>'entry_id';
      if e->>'archive_reason'='paid' then
        select coalesce(sum((p->>'amount_cents')::bigint),0) into paid_amount from jsonb_array_elements(data->'payments') p where p->>'entry_id'=old->>'entry_id' and p->>'voided_at' is null;
        if paid_amount<(e->>'amount_cents')::bigint then
          item:=(e-'archive_reason')||jsonb_build_object('archived_at',null,'version',(e->>'version')::integer+1);
          select jsonb_agg(case when value->>'id'=old->>'entry_id' then item else value end) into arr from jsonb_array_elements(data->'entries');
          data:=jsonb_set(data,'{entries}',arr);
        end if;
      end if;
    end if;$void_update_new$;
  if position(old_text in void_branch)=0 then raise exception 'Wiederöffnungsanker fehlt.'; end if;
  void_branch:=replace(void_branch,old_text,new_text);
  dispatcher_def:=substring(dispatcher_def for void_start-1)||void_branch||substring(dispatcher_def from void_start+void_marker_end-1);

  execute dispatcher_def;
end
$dispatcher_patch$;

commit;
