-- D05 revidiert (Rami, 01.12.2026): Gruppenverwaltung (owner) und Verwalter (manager)
-- sehen und bearbeiten private Details (Titel, Kategorie, Notiz, Referenz) persönlicher
-- Einträge und Planungsposten anderer Mitglieder. Für normale Mitglieder bleiben
-- fremde private Details verborgen; Beträge bleiben wie bisher für alle sichtbar.

create or replace function budget_private.snapshot(gid uuid, actor uuid) returns jsonb
language plpgsql stable set search_path = '' as $snapshot$
declare g budget_private.groups; member uuid; member_role text; can_see_private boolean; entries jsonb; plan_items jsonb; debts jsonb;
begin
  select id,role into member,member_role from budget_private.members where group_id=gid and user_id=actor and status='active';
  if member is null then raise exception 'Kein Zugriff auf diese Gruppe.' using errcode='42501'; end if;
  can_see_private := member_role in ('owner','manager');
  select * into g from budget_private.groups where id=gid;
  select coalesce(jsonb_agg(case when not can_see_private and e->>'visibility'='private' and e->>'owner_member_id'<>member::text
    then e || jsonb_build_object('title',case when e->>'kind'='income' then 'Private Einnahme' else 'Private Ausgabe' end,'category','','notes','','reference','') else e end),'[]'::jsonb)
    into entries from jsonb_array_elements(g.data->'entries') e;
  select coalesce(jsonb_agg(case when not can_see_private and p->>'visibility'='private' and p->>'owner_member_id'<>member::text
    then p || jsonb_build_object('title',case when p->>'kind'='income' then 'Private Einnahme' else 'Private Ausgabe' end,'category','','notes','') else p end),'[]'::jsonb)
    into plan_items from jsonb_array_elements(coalesce(g.data->'plan_items','[]'::jsonb)) p;
  -- Private Schuldposten: Anlass/Notiz nur für Schuldner, Gläubiger, Gruppenverwaltung und Verwalter.
  select coalesce(jsonb_agg(case when not can_see_private and d->>'visibility'='private' and coalesce(d->>'debtor_member_id','')<>member::text and coalesce(d->>'creditor_member_id','')<>member::text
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

-- save_entry: Private Details fremder persönlicher Einträge nicht mehr still überschreiben.
-- Fremde Einträge dürfen ohnehin nur owner/manager bearbeiten; Art und Zuordnung bleiben geschützt.
do $dispatcher_patch$
declare dispatcher_def text; old_text text; new_text text;
begin
  select pg_get_functiondef('budget_private.dispatch(text,jsonb)'::regprocedure) into dispatcher_def;
  if dispatcher_def is null then raise exception 'Budget-Tracker-dispatch fehlt; Migration abgebrochen.'; end if;
  old_text := $old$e:=e||jsonb_build_object('title',old->>'title','category',coalesce(old->>'category',''),'notes',coalesce(old->>'notes',''),'reference',coalesce(old->>'reference',''),'visibility','private','kind',old->>'kind','scope','personal');$old$;
  new_text := $new$e:=e||jsonb_build_object('kind',old->>'kind','scope','personal');$new$;
  if position(old_text in dispatcher_def)=0 then raise exception 'Anker für geschützte private Details fehlt; Migration abgebrochen.'; end if;
  execute replace(dispatcher_def,old_text,new_text);
end
$dispatcher_patch$;
