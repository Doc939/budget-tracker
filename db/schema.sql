-- Apply only to the dedicated Budget Tracker Supabase project.
-- No application records are reachable through direct table grants or the Data API.
create schema if not exists budget_private;
create extension if not exists pgcrypto with schema extensions;
revoke all on schema budget_private from public, anon, authenticated;

create table if not exists budget_private.groups (
  id uuid primary key default gen_random_uuid(), name text not null, currency text not null default 'EUR',
  created_by uuid not null references auth.users(id), created_at timestamptz not null default now(),
  revision integer not null default 0,
  data jsonb not null default '{"entries":[],"plan_items":[],"payments":[],"settlements":[],"goals":[],"contributions":[],"activity":[]}'::jsonb
);
create index if not exists budget_groups_creator on budget_private.groups(created_by);
create table if not exists budget_private.members (
  id uuid primary key default gen_random_uuid(), group_id uuid not null references budget_private.groups(id),
  user_id uuid references auth.users(id), name text not null, role text not null check (role in ('owner','manager','member')),
  status text not null check (status in ('invited','active','inactive')), joined_at timestamptz, left_at timestamptz,
  unique(group_id,user_id)
);
create index if not exists budget_members_user on budget_private.members(user_id, status);
create index if not exists budget_members_group on budget_private.members(group_id);
create table if not exists budget_private.membership_periods (
  group_id uuid not null references budget_private.groups(id) on delete cascade,
  member_id uuid not null references budget_private.members(id) on delete cascade,
  joined_at timestamptz not null,
  left_at timestamptz,
  primary key(member_id, joined_at),
  check (left_at is null or left_at >= joined_at)
);
create index if not exists budget_membership_periods_group on budget_private.membership_periods(group_id, member_id, joined_at);
create table if not exists budget_private.invites (
  id uuid primary key default gen_random_uuid(), group_id uuid not null references budget_private.groups(id),
  member_id uuid not null references budget_private.members(id), token_hash text not null unique,
  created_at timestamptz not null default now(), expires_at timestamptz not null default (now()+interval '7 days'),
  used_at timestamptz, revoked_at timestamptz
);
create index if not exists budget_invites_group on budget_private.invites(group_id,created_at);
create index if not exists budget_invites_member on budget_private.invites(member_id);
create table if not exists budget_private.financial_requests (
  group_id uuid not null references budget_private.groups(id), actor_id uuid not null references auth.users(id),
  request_id uuid not null, payload_hash text not null, created_at timestamptz not null default now(),
  primary key(group_id,actor_id,request_id)
);
create index if not exists budget_financial_requests_actor on budget_private.financial_requests(actor_id);
alter table budget_private.groups enable row level security;
alter table budget_private.members enable row level security;
alter table budget_private.membership_periods enable row level security;
alter table budget_private.invites enable row level security;
alter table budget_private.financial_requests enable row level security;
revoke all on all tables in schema budget_private from public,anon,authenticated;

create or replace function budget_private.track_member_period_before() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='INSERT' and new.status='active' then
    new.joined_at:=coalesce(new.joined_at,now());
    new.left_at:=null;
  elsif tg_op='UPDATE' and new.status is distinct from old.status then
    if new.status='active' then
      new.joined_at:=now();
      new.left_at:=null;
    elsif new.status='inactive' and old.status='active' then
      new.left_at:=coalesce(new.left_at,now());
    end if;
  end if;
  return new;
end $$;

create or replace function budget_private.track_member_period_after() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='INSERT' and new.status='active' then
    insert into budget_private.membership_periods(group_id,member_id,joined_at)
      values(new.group_id,new.id,new.joined_at) on conflict do nothing;
  elsif tg_op='UPDATE' and new.status is distinct from old.status then
    if new.status='active' then
      insert into budget_private.membership_periods(group_id,member_id,joined_at)
        values(new.group_id,new.id,new.joined_at) on conflict do nothing;
    elsif new.status='inactive' and old.status='active' then
      update budget_private.membership_periods set left_at=new.left_at
        where member_id=new.id and left_at is null;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists budget_member_period_before on budget_private.members;
create trigger budget_member_period_before before insert or update of status on budget_private.members
  for each row execute function budget_private.track_member_period_before();
drop trigger if exists budget_member_period_after on budget_private.members;
create trigger budget_member_period_after after insert or update of status on budget_private.members
  for each row execute function budget_private.track_member_period_after();

insert into budget_private.membership_periods(group_id,member_id,joined_at,left_at)
select group_id,id,coalesce(joined_at,left_at,now()),
  case when status='active' then null else greatest(coalesce(left_at,joined_at,now()),coalesce(joined_at,left_at,now())) end
from budget_private.members where status in ('active','inactive')
on conflict do nothing;

update budget_private.groups g set data=jsonb_set(g.data,'{entries}',coalesce((
  select jsonb_agg(case when entry_value ? 'allocation_mode' then entry_value else entry_value||jsonb_build_object('allocation_mode','selected') end order by ord)
  from jsonb_array_elements(g.data->'entries') with ordinality as entries(entry_value,ord)
),'[]'::jsonb))
where jsonb_typeof(g.data->'entries')='array';

create or replace function budget_private.assert_cents(value jsonb) returns bigint
language plpgsql immutable set search_path = '' as $$
declare n numeric;
begin
  if value is null or jsonb_typeof(value) <> 'number' then raise exception 'Ungültiger Betrag.'; end if;
  n := (value #>> '{}')::numeric;
  if n <> trunc(n) or n <= 0 or n > 100000000000 then raise exception 'Ungültiger Betrag.'; end if;
  return n::bigint;
end $$;

create or replace function budget_private.assert_date(value text) returns date
language plpgsql immutable set search_path = '' as $$
declare d date;
begin
  if value is null or value !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Ungültiges Datum.'; end if;
  d := value::date;
  if d < date '2000-01-01' or d > date '2200-12-31' then raise exception 'Datum außerhalb des erlaubten Bereichs.'; end if;
  return d;
end $$;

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
declare due_item jsonb; rows jsonb := '[]'::jsonb; row_id uuid; row_date date; row_amount bigint; total bigint := 0; earliest date;
begin
  if not (e ? 'payment_schedule') or jsonb_typeof(e->'payment_schedule')='null' then return null; end if;
  if jsonb_typeof(e->'payment_schedule') is distinct from 'array' or jsonb_array_length(e->'payment_schedule') not between 1 and 360 then raise exception 'Eine Rechnung braucht zwischen 1 und 360 Fälligkeiten.'; end if;
  if e->>'kind'<>'expense' or e->>'recurrence'<>'once' or nullif(e->>'end_date','') is not null or coalesce((e->>'installment_count')::integer,1)<>1 then raise exception 'Individuelle Fälligkeiten sind nur für einmalige Rechnungen zulässig.'; end if;
  for due_item in select value from jsonb_array_elements(e->'payment_schedule') loop
    if jsonb_typeof(due_item) is distinct from 'object' then raise exception 'Ungültige Rechnungsfälligkeit.'; end if;
    row_id:=coalesce(nullif(due_item->>'id','')::uuid,gen_random_uuid());
    row_date:=budget_private.assert_date(due_item->>'date');
    row_amount:=budget_private.assert_cents(due_item->'amount_cents');
    if exists(select 1 from jsonb_array_elements(rows) prior where prior->>'id'=row_id::text) then raise exception 'Eine Fälligkeit wurde doppelt angegeben.'; end if;
    total:=total+row_amount;
    rows:=rows||jsonb_build_array(jsonb_build_object('id',row_id,'date',row_date,'amount_cents',row_amount));
  end loop;
  if total<>amount then raise exception 'Die Fälligkeiten müssen zusammen genau dem Rechnungsbetrag entsprechen.'; end if;
  select min((value->>'date')::date) into earliest from jsonb_array_elements(rows);
  select coalesce(jsonb_agg(value order by value->>'date',value->>'id'),'[]'::jsonb) into rows from jsonb_array_elements(rows);
  return jsonb_build_object('date',earliest,'items',rows);
end $$;
create or replace function budget_private.snapshot(gid uuid, actor uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare g budget_private.groups; member uuid; member_role text; can_see_private boolean; entries jsonb; plan_items jsonb;
begin
  select id,role into member,member_role from budget_private.members where group_id=gid and user_id=actor and status='active';
  if member is null then raise exception 'Kein Zugriff auf diese Gruppe.' using errcode='42501'; end if;
  can_see_private := member_role in ('owner','manager'); -- D05 revidiert 01.12.2026
  select * into g from budget_private.groups where id=gid;
  select coalesce(jsonb_agg(case when not can_see_private and e->>'visibility'='private' and e->>'owner_member_id'<>member::text
    then e || jsonb_build_object('title',case when e->>'kind'='income' then 'Private Einnahme' else 'Private Ausgabe' end,'category','','notes','','reference','') else e end),'[]'::jsonb)
    into entries from jsonb_array_elements(g.data->'entries') e;
  select coalesce(jsonb_agg(case when not can_see_private and p->>'visibility'='private' and p->>'owner_member_id'<>member::text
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
end $$;

create or replace function budget_private.append_activity(state_data jsonb,event_data jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_set(state_data,'{activity}',coalesce((select jsonb_agg(value order by ord) from (select value,ord from jsonb_array_elements(state_data->'activity') with ordinality as a(value,ord) order by ord desc limit 999) recent),'[]'::jsonb)||jsonb_build_array(event_data));
$$;

create or replace function budget_private.stop_personal_templates(state_data jsonb,departing_member uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_set(state_data,'{entries}',coalesce((select jsonb_agg(case when e->>'owner_member_id'=departing_member::text and e->>'scope'='personal' and e->>'recurrence' in ('monthly','quarterly','semiannual','yearly') and coalesce((e->>'installment_count')::integer,1)=1 and e->>'archived_at' is null then e||jsonb_build_object('archived_at',((date_trunc('month',now() at time zone 'Europe/Berlin')+interval '1 month - 1 second') at time zone 'Europe/Berlin'),'version',(e->>'version')::integer+1) else e end) from jsonb_array_elements(state_data->'entries') e),'[]'::jsonb));
$$;

create or replace function budget_private.dispatch(p_action text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  actor uuid := auth.uid(); gid uuid; mid uuid; role_name text; g budget_private.groups; member budget_private.members;
  inv budget_private.invites; token text; entity uuid; e jsonb; old jsonb; item jsonb; data jsonb;
  arr jsonb; amt bigint; total bigint; shares_total bigint; cnt integer; payment_date date; period text; allocation_mode text;
  name_value text; activity jsonb; id_value uuid; result jsonb; target_member uuid; entry_owner uuid;
  financial_request_id uuid; financial_payload_hash text; existing_payload_hash text;
  goal_plan jsonb; plan_mode text; plan_member_ids jsonb; plan_amounts jsonb; plan_member uuid; plan_cents bigint;
  linked_id uuid; linked_entry jsonb; cycle_period_value text; scan_period text; scan_date date; cycle_due_date date; cycle_amount bigint; paid_amount bigint; saved_cycle bigint; carry_amount bigint; goal_item jsonb; goal_updated jsonb; scan_index integer; schedule_data jsonb; occurrence_id uuid;
begin
  if actor is null then raise exception 'Bitte zuerst anmelden.' using errcode='42501'; end if;
  if jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>200000 then raise exception 'Ungültige Anfrage.'; end if;
  if p_action='list_groups' then
    return (select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'name',q.name,'currency',q.currency,'created_by',q.created_by,'created_at',q.created_at,'role',m.role,'member_id',m.id) order by q.created_at),'[]'::jsonb)
      from budget_private.groups q join budget_private.members m on m.group_id=q.id where m.user_id=actor and m.status='active');
  end if;
  if p_action='create_group' then
    if (select count(*) from budget_private.groups where created_by=actor)>=20 then raise exception 'Höchstens 20 eigene Gruppen möglich.'; end if;
    name_value := btrim(p_payload->>'name');
    if coalesce(length(name_value),0) not between 1 and 100 or coalesce(length(btrim(p_payload->>'member_name')),0) not between 1 and 80 then raise exception 'Bitte Gruppen- und Mitgliedsnamen angeben.'; end if;
    if coalesce(p_payload->>'currency','EUR')<>'EUR' then raise exception 'Aktuell wird EUR unterstützt.'; end if;
    insert into budget_private.groups(name,currency,created_by) values(name_value,'EUR',actor) returning id into gid;
    insert into budget_private.members(group_id,user_id,name,role,status,joined_at) values(gid,actor,btrim(p_payload->>'member_name'),'owner','active',now());
    return budget_private.snapshot(gid,actor);
  end if;
  if p_action='accept_invite' then
    token := p_payload->>'token';
    if token is null or length(token)<>64 or token !~ '^[a-f0-9]+$' then raise exception 'Ungültige Einladung.'; end if;
    select * into inv from budget_private.invites where token_hash=encode(extensions.digest(token,'sha256'),'hex');
    if inv.id is null then raise exception 'Einladung nicht gefunden.'; end if;
    -- Lock the group before invitation/member rows, matching all other mutations.
    perform 1 from budget_private.groups where id=inv.group_id for update;
    select * into inv from budget_private.invites where id=inv.id for update;
    if inv.used_at is not null or inv.revoked_at is not null or inv.expires_at<=now() then raise exception 'Diese Einladung wurde bereits verwendet, widerrufen oder ist abgelaufen.'; end if;
    if exists(select 1 from budget_private.members where group_id=inv.group_id and user_id=actor) then raise exception 'Du bist dieser Gruppe bereits zugeordnet. Bitte deinen bisherigen Zugang verwenden.'; end if;
    select * into member from budget_private.members where id=inv.member_id for update;
    if member.status<>'invited' or member.user_id is not null then raise exception 'Dieses Mitglied hat bereits einen Zugang.'; end if;
    update budget_private.members set user_id=actor,status='active',joined_at=now() where id=member.id;
    update budget_private.invites set used_at=now() where id=inv.id;
    update budget_private.groups q set data=budget_private.append_activity(q.data,jsonb_build_object('id',gen_random_uuid(),'actor_member_id',member.id,'action','accept_invite','entity_id',member.id,'created_at',now())),revision=q.revision+1 where q.id=inv.group_id;
    return budget_private.snapshot(inv.group_id,actor);
  end if;

  gid := (p_payload->>'group_id')::uuid;
  if gid is null then raise exception 'Gruppe fehlt.'; end if;
  select * into g from budget_private.groups where id=gid for update;
  select id,role into mid,role_name from budget_private.members where group_id=gid and user_id=actor and status='active';
  if g.id is null or mid is null then raise exception 'Kein Zugriff auf diese Gruppe.' using errcode='42501'; end if;
  if p_action='get_group' then return budget_private.snapshot(gid,actor); end if;
  if p_action in ('add_payment','add_settlement','add_contribution','save_plan_item','archive_plan_item','activate_plan_item') then
    if p_payload ? 'request_id' then
      if jsonb_typeof(p_payload->'request_id') is distinct from 'string' or p_payload->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Ungültige Buchungskennung.'; end if;
      financial_request_id:=(p_payload->>'request_id')::uuid;
    else
      -- Legacy direct RPC calls remain valid. The app always supplies its UUID.
      financial_request_id:=gen_random_uuid();
    end if;
    financial_payload_hash:=encode(extensions.digest(p_action||':'||(p_payload-'request_id')::text,'sha256'),'hex');
    select r.payload_hash into existing_payload_hash from budget_private.financial_requests r where r.group_id=gid and r.actor_id=actor and r.request_id=financial_request_id;
    if existing_payload_hash is not null then
      if existing_payload_hash<>financial_payload_hash then raise exception 'Diese Buchungskennung gehört bereits zu einer anderen Anfrage. Bitte neu laden.'; end if;
      return budget_private.snapshot(gid,actor);
    end if;
    -- Group row lock serializes the check and insert. Errors below roll back this
    -- receipt together with the financial write; successful retries add nothing.
    insert into budget_private.financial_requests(group_id,actor_id,request_id,payload_hash) values(gid,actor,financial_request_id,financial_payload_hash);
  end if;
  data := g.data;
  entity := null;

  if p_action='invite_member' then
    if role_name<>'owner' then raise exception 'Nur die Gruppenverwaltung kann einladen.' using errcode='42501'; end if;
    if (select count(*) from budget_private.invites where group_id=gid and created_at>now()-interval '1 hour')>=20 then raise exception 'Zu viele Einladungen. Bitte später erneut versuchen.'; end if;
    if nullif(p_payload->>'member_id','') is not null then
      select * into member from budget_private.members where id=(p_payload->>'member_id')::uuid and group_id=gid for update;
      if member.id is null or member.user_id is not null or member.status<>'invited' then raise exception 'Nur unbesetzte Mitgliedsplätze können neu eingeladen werden.'; end if;
    else
      name_value := btrim(p_payload->>'name');
      if coalesce(length(name_value),0) not between 1 and 80 then raise exception 'Bitte Mitgliedsnamen angeben.'; end if;
      if (select count(*) from budget_private.members where group_id=gid)>=50 then raise exception 'Höchstens 50 Mitglieder je Gruppe.'; end if;
      insert into budget_private.members(group_id,name,role,status) values(gid,name_value,'member','invited') returning * into member;
    end if;
    update budget_private.invites set revoked_at=now() where member_id=member.id and used_at is null and revoked_at is null;
    token := replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
    insert into budget_private.invites(group_id,member_id,token_hash) values(gid,member.id,encode(extensions.digest(token,'sha256'),'hex'));
    update budget_private.groups q set data=budget_private.append_activity(q.data,jsonb_build_object('id',gen_random_uuid(),'actor_member_id',mid,'action','invite_member','entity_id',member.id,'created_at',now())),revision=q.revision+1 where q.id=gid;
    return jsonb_build_object('snapshot',budget_private.snapshot(gid,actor),'token',token);
  elsif p_action='revoke_invite' then
    if role_name<>'owner' then raise exception 'Nur die Gruppenverwaltung kann Einladungen widerrufen.' using errcode='42501'; end if;
    update budget_private.invites set revoked_at=now() where id=(p_payload->>'invite_id')::uuid and group_id=gid and used_at is null;
  elsif p_action='update_member' then
    select * into member from budget_private.members where id=(p_payload->>'member_id')::uuid and group_id=gid;
    if member.id is null or (member.id<>mid and role_name<>'owner') then raise exception 'Dieses Mitglied darfst du nicht bearbeiten.' using errcode='42501'; end if;
    name_value:=coalesce(btrim(p_payload->>'name'),member.name);
    if length(name_value) not between 1 and 80 then raise exception 'Ungültiger Mitgliedsname.'; end if;
    if p_payload ? 'status' and p_payload->>'status'<>member.status then
      if role_name<>'owner' or member.role='owner' or p_payload->>'status' not in ('inactive','active') or member.user_id is null then raise exception 'Ungültiger Mitgliedsstatus.'; end if;
      update budget_private.members set status=p_payload->>'status',left_at=case when p_payload->>'status'='inactive' then now() else null end where id=member.id;
      if p_payload->>'status'='inactive' then data:=budget_private.stop_personal_templates(data,member.id); end if;
    end if;
    if p_payload ? 'role' and p_payload->>'role' is distinct from member.role then
      if role_name<>'owner' or member.role='owner' or coalesce(p_payload->>'role','') not in ('member','manager') or (p_payload->>'role'='manager' and coalesce(p_payload->>'status',member.status)<>'active') then raise exception 'Nur die Gruppenverwaltung kann aktive Mitglieder zu Verwaltern ernennen oder ihre Rolle zurücksetzen.' using errcode='42501'; end if;
      update budget_private.members set role=p_payload->>'role' where id=member.id;
    end if;
    update budget_private.members set name=name_value where id=member.id;
    entity:=member.id;
  elsif p_action='leave_group' then
    if role_name='owner' then raise exception 'Die Gruppenverwaltung kann die Gruppe nicht verlassen.'; end if;
    update budget_private.members set status='inactive',left_at=now() where id=mid;
    data:=budget_private.stop_personal_templates(data,mid);
    update budget_private.groups q set data=budget_private.append_activity(data,jsonb_build_object('id',gen_random_uuid(),'actor_member_id',mid,'action','leave_group','entity_id',mid,'created_at',now())),revision=q.revision+1 where q.id=gid;
    return jsonb_build_object('left',true);
  elsif p_action='update_group' then
    if role_name<>'owner' then raise exception 'Nur die Gruppenverwaltung kann die Gruppe bearbeiten.' using errcode='42501'; end if;
    name_value:=btrim(p_payload->>'name');
    if coalesce(length(name_value),0) not between 1 and 100 then raise exception 'Ungültiger Gruppenname.'; end if;
    update budget_private.groups set name=name_value where id=gid;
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
  elsif p_action='save_entry' then
    e:=p_payload->'entry'; entity:=coalesce(nullif(e->>'id','')::uuid,gen_random_uuid());
    select value into old from jsonb_array_elements(data->'entries') where value->>'id'=entity::text;
    entry_owner:=coalesce(nullif(old->>'owner_member_id','')::uuid,mid);
    if old is null and e ? 'target_member_id' then
      if e->>'scope'<>'personal' then raise exception 'Ein Zielmitglied kann nur für persönliche Einträge angegeben werden.'; end if;
      target_member:=nullif(e->>'target_member_id','')::uuid;
      if target_member is null then raise exception 'Ungültiges Zielmitglied.'; end if;
      if target_member<>mid then
        if role_name not in ('owner','manager') then raise exception 'Nur die Gruppenverwaltung oder ein Verwalter darf Einträge für andere Mitglieder erfassen.' using errcode='42501'; end if;
        if not exists(select 1 from budget_private.members where id=target_member and group_id=gid and status='active') then raise exception 'Zielmitglied ist nicht aktiv oder gehört nicht zu dieser Gruppe.' using errcode='42501'; end if;
      end if;
      entry_owner:=target_member;
    elsif old is not null and e ? 'target_member_id' then
      raise exception 'Ein bestehender Eintrag kann nicht einem anderen Mitglied zugeordnet werden.';
    end if;
    if old is not null then
      if old->>'owner_member_id'<>mid::text and not (role_name in ('owner','manager') and old->>'scope' in ('personal','shared')) then raise exception 'Nur Gruppenverwaltung und Verwalter dürfen persönliche oder gemeinsame Einträge anderer Mitglieder bearbeiten.' using errcode='42501'; end if;
      if old->>'owner_member_id'<>mid::text and e->>'scope' is distinct from old->>'scope' then raise exception 'Ein Eintrag kann nicht zwischen persönlich und gemeinsam umgewandelt werden.'; end if;
      if old->>'owner_member_id'<>mid::text and old->>'scope'='personal' and old->>'visibility'='private' then
        e:=e||jsonb_build_object('kind',old->>'kind','scope','personal');
      end if;
      if (e->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Eintrag wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
      if old->>'archived_at' is not null then raise exception 'Archivierte Einträge können nicht geändert werden.'; end if;
      if exists(select 1 from jsonb_array_elements(data->'payments') p where p->>'entry_id'=entity::text and p->>'voided_at' is null) or exists(select 1 from jsonb_array_elements(data->'goals') gl where gl->>'linked_entry_id'=entity::text and gl->>'archived_at' is null) or ((old->>'recurrence'<>'once' or (old->>'installment_count')::integer>1) and (old->>'date')::date<date_trunc('month',now() at time zone 'Europe/Berlin')::date) then
        if (e->'amount_cents') is distinct from old->'amount_cents' or (e->'shares') is distinct from old->'shares' or coalesce(e->>'allocation_mode','selected') is distinct from coalesce(old->>'allocation_mode','selected') or e->>'date' is distinct from old->>'date' or e->>'recurrence' is distinct from old->>'recurrence' or coalesce(e->>'end_date','') is distinct from coalesce(old->>'end_date','') or coalesce(e->>'installment_count','1') is distinct from old->>'installment_count' or e->'payment_schedule' is distinct from old->'payment_schedule' or e->>'kind' is distinct from old->>'kind' or e->>'scope' is distinct from old->>'scope' then raise exception 'Bereits bezahlte oder in früheren Monaten gestartete Serien: Betrag, Aufteilung und Laufzeit bleiben unverändert. Alte Vorlage nach diesem Monat beenden und neue ab Folgemonat anlegen.'; end if;
      end if;
    elsif jsonb_array_length(data->'entries')>=10000 then raise exception 'Die Gruppe hat zu viele Einträge.';
    end if;
    amt:=budget_private.assert_cents(e->'amount_cents');
    if e->>'kind' is null or e->>'kind' not in ('income','expense') or e->>'scope' is null or e->>'scope' not in ('personal','shared') or e->>'recurrence' is null or e->>'recurrence' not in ('once','monthly','quarterly','semiannual','yearly') or e->>'visibility' is null or e->>'visibility' not in ('private','group') then raise exception 'Ungültiger Eintragstyp.'; end if;
    if coalesce(length(btrim(e->>'title')),0) not between 1 and 160 or length(coalesce(e->>'category',''))>80 or length(coalesce(e->>'notes',''))>2000 or length(coalesce(e->>'reference',''))>120 then raise exception 'Bitte einen gültigen Namen angeben; Notizen maximal 2000 Zeichen.'; end if;
    schedule_data:=budget_private.normalize_invoice_schedule(e,amt);
    if schedule_data is not null then e:=e||jsonb_build_object('date',schedule_data->>'date','recurrence','once','end_date',null,'installment_count',1,'payment_schedule',schedule_data->'items'); else e:=e-'payment_schedule'; end if;
    payment_date:=budget_private.assert_date(e->>'date');
    if nullif(e->>'end_date','') is not null and budget_private.assert_date(e->>'end_date')<payment_date then raise exception 'Das Enddatum liegt vor dem Startdatum.'; end if;
    cnt:=coalesce((e->>'installment_count')::integer,1);
    allocation_mode:=coalesce(e->>'allocation_mode','selected');
    if cnt<1 or cnt>360 or cnt>amt or (cnt>1 and (e->>'kind'<>'expense' or e->>'recurrence'<>'once' or nullif(e->>'end_date','') is not null)) then raise exception 'Raten: 2 bis 360 monatliche Teilbeträge, Typ einmalige Ausgabe ohne separates Enddatum.'; end if;
    if allocation_mode not in ('selected','all') or (e->>'scope'='personal' and allocation_mode<>'selected') then raise exception 'Ungültige Aufteilungsregel.'; end if;
    if e->>'scope'='shared' then
      if e->>'kind'<>'expense' or e->>'visibility'<>'group' then raise exception 'Gemeinsame Ausgaben müssen für die Gruppe sichtbar sein.'; end if;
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
    else arr:='[]'::jsonb; end if;
    e:=jsonb_build_object('id',entity,'owner_member_id',entry_owner,'kind',e->>'kind','scope',e->>'scope','title',btrim(e->>'title'),'reference',coalesce(e->>'reference',''),'category',coalesce(e->>'category',''),'notes',coalesce(e->>'notes',''),'visibility',e->>'visibility','amount_cents',amt,'date',payment_date,'recurrence',e->>'recurrence','end_date',nullif(e->>'end_date',''),'installment_count',cnt,'allocation_mode',allocation_mode,'shares',arr,'archived_at',null,'version',coalesce((old->>'version')::integer,0)+1,'created_at',coalesce(old->>'created_at',now()::text));
    if schedule_data is not null then e:=e||jsonb_build_object('payment_schedule',schedule_data->'items'); end if;
    select coalesce(jsonb_agg(value),'[]'::jsonb) into arr from jsonb_array_elements(data->'entries') where value->>'id'<>entity::text;
    data:=jsonb_set(data,'{entries}',arr||jsonb_build_array(e));
  elsif p_action='archive_entry' then
    entity:=(p_payload->>'entry_id')::uuid;
    select value into old from jsonb_array_elements(data->'entries') where value->>'id'=entity::text;
    if old is null or (old->>'owner_member_id'<>mid::text and not (role_name in ('owner','manager') and old->>'scope'='shared')) then raise exception 'Diesen Eintrag darfst du nicht archivieren.' using errcode='42501'; end if;
    if (p_payload->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Eintrag wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
    if old->>'archived_at' is not null then raise exception 'Dieser Eintrag ist bereits archiviert.'; end if;
    -- Recurring templates stop next month. Once/instalment obligations survive archival.
    e:=old||jsonb_build_object('archive_reason','manual','archived_at',((date_trunc('month',now() at time zone 'Europe/Berlin')+interval '1 month - 1 second') at time zone 'Europe/Berlin'),'version',(old->>'version')::integer+1);
    select jsonb_agg(case when value->>'id'=entity::text then e else value end) into arr from jsonb_array_elements(data->'entries');
    data:=jsonb_set(data,'{entries}',arr);
    select jsonb_agg(case when value->>'linked_entry_id'=entity::text and value->>'cycle_period'>to_char(date_trunc('month',now() at time zone 'Europe/Berlin'),'YYYY-MM') then value||jsonb_build_object('cycle_period',null,'cycle_finished',true,'due_date',null,'carryover_cents',coalesce((value->>'carryover_cents')::bigint,0)+coalesce((select sum((c->>'amount_cents')::bigint) from jsonb_array_elements(data->'contributions') c where c->>'goal_id'=value->>'id' and c->>'cycle_period'=value->>'cycle_period' and c->>'voided_at' is null),0),'version',(value->>'version')::integer+1) else value end) into arr from jsonb_array_elements(data->'goals');
    data:=jsonb_set(data,'{goals}',coalesce(arr,'[]'::jsonb));
  elsif p_action='add_payment' then
    entity:=(p_payload->>'entry_id')::uuid;
    select value into e from jsonb_array_elements(data->'entries') where value->>'id'=entity::text;
    if e is null or (e->>'scope'='personal' and e->>'owner_member_id'<>mid::text) then raise exception 'Kein Zugriff auf diesen Zahlungseintrag.' using errcode='42501'; end if;
    if p_payload ? 'member_id' and p_payload->>'member_id'<>mid::text then raise exception 'Du kannst nur deine eigenen Zahlungen erfassen.'; end if;
    amt:=budget_private.assert_cents(p_payload->'amount_cents'); payment_date:=budget_private.assert_date(p_payload->>'date'); period:=p_payload->>'period';
    occurrence_id:=nullif(p_payload->>'occurrence_id','')::uuid;
    if jsonb_typeof(e->'payment_schedule')='array' then
      if occurrence_id is null then raise exception 'Bitte eine konkrete Rechnungsfälligkeit auswählen.'; end if;
      select value into item from jsonb_array_elements(e->'payment_schedule') where value->>'id'=occurrence_id::text;
      if item is null or left(item->>'date',7)<>period then raise exception 'Diese Fälligkeit gehört nicht zum ausgewählten Budgetmonat.'; end if;
      total:=(item->>'amount_cents')::bigint;
    elsif occurrence_id is not null then raise exception 'Diese Ausgabe hat keine individuelle Rechnungsfälligkeit.';
    else total:=budget_private.occurrence_amount(e,period); end if;
    if total<=0 then raise exception 'Für diesen Monat gibt es keine offene Fälligkeit.'; end if;
    select coalesce(sum((p->>'amount_cents')::bigint),0) into shares_total from jsonb_array_elements(data->'payments') p where p->>'entry_id'=entity::text and p->>'period'=period and p->>'voided_at' is null and ((occurrence_id is null and coalesce(p->>'occurrence_id','')='') or (occurrence_id is not null and p->>'occurrence_id'=occurrence_id::text));
    if amt>total-shares_total then raise exception 'Die Zahlung überschreitet den offenen Betrag.'; end if;
    item:=jsonb_build_object('id',gen_random_uuid(),'entry_id',entity,'member_id',mid,'amount_cents',amt,'date',payment_date,'period',period,'created_at',now(),'voided_at',null)||case when occurrence_id is null then '{}'::jsonb else jsonb_build_object('occurrence_id',occurrence_id) end;
    data:=jsonb_set(data,'{payments}',(data->'payments')||jsonb_build_array(item));
    if jsonb_typeof(e->'payment_schedule')='array' then
      select coalesce(sum((p->>'amount_cents')::bigint),0) into paid_amount from jsonb_array_elements(data->'payments') p where p->>'entry_id'=entity::text and p->>'voided_at' is null;
      if paid_amount>=(e->>'amount_cents')::bigint then
        item:=e||jsonb_build_object('archived_at',now(),'archive_reason','paid','version',(e->>'version')::integer+1);
        select jsonb_agg(case when value->>'id'=entity::text then item else value end) into arr from jsonb_array_elements(data->'entries');
        data:=jsonb_set(data,'{entries}',arr);
        e:=item;
      end if;
    end if;
    if shares_total+amt=total then
      for goal_item in select value from jsonb_array_elements(data->'goals') where value->>'linked_entry_id'=entity::text and value->>'cycle_period'=period and value->>'cycle_finished' is distinct from 'true' loop
        select coalesce(sum((c->>'amount_cents')::bigint),0) into saved_cycle from jsonb_array_elements(data->'contributions') c where c->>'goal_id'=goal_item->>'id' and c->>'cycle_period'=period and c->>'voided_at' is null;
        carry_amount:=greatest(0,coalesce((goal_item->>'carryover_cents')::bigint,0)+saved_cycle-total);
        scan_date:=(period||'-01')::date+interval '1 month'; cycle_period_value:=null; cycle_amount:=0; cycle_due_date:=null;
        for scan_index in 1..1200 loop
          scan_period:=to_char(scan_date,'YYYY-MM'); cycle_amount:=budget_private.occurrence_amount(e,scan_period);
          if cycle_amount>0 then
            select coalesce(sum((p->>'amount_cents')::bigint),0) into paid_amount from jsonb_array_elements(data->'payments') p where p->>'entry_id'=entity::text and p->>'period'=scan_period and p->>'voided_at' is null and ((occurrence_id is null and coalesce(p->>'occurrence_id','')='') or (occurrence_id is not null and p->>'occurrence_id'=occurrence_id::text));
            if paid_amount<cycle_amount then
              cycle_period_value:=scan_period;
              cycle_due_date:=(scan_period||'-01')::date+(least(extract(day from (e->>'date')::date)::integer,extract(day from ((scan_period||'-01')::date+interval '1 month - 1 day'))::integer)-1);
              exit;
            end if;
          end if;
          scan_date:=(date_trunc('month',scan_date::timestamp)+interval '1 month')::date;
        end loop;
        if cycle_period_value is null then
          goal_updated:=goal_item||jsonb_build_object('cycle_period',null,'cycle_finished',true,'due_date',null,'carryover_cents',carry_amount,'version',(goal_item->>'version')::integer+1);
        else
          goal_updated:=goal_item||jsonb_build_object('cycle_period',cycle_period_value,'cycle_finished',false,'target_cents',cycle_amount,'due_date',cycle_due_date,'carryover_cents',carry_amount,'version',(goal_item->>'version')::integer+1);
        end if;
        select jsonb_agg(case when value->>'id'=goal_item->>'id' then goal_updated else value end) into arr from jsonb_array_elements(data->'goals');
        data:=jsonb_set(data,'{goals}',arr);
      end loop;
    end if;
  elsif p_action in ('void_payment','void_settlement','void_contribution') then
    name_value:=case p_action when 'void_payment' then 'payments' when 'void_settlement' then 'settlements' else 'contributions' end;
    entity:=coalesce(nullif(p_payload->>'id',''),nullif(p_payload->>'payment_id',''),nullif(p_payload->>'settlement_id',''),nullif(p_payload->>'contribution_id',''))::uuid;
    select value into old from jsonb_array_elements(data->name_value) where value->>'id'=entity::text;
    if old is null or coalesce(old->>'member_id',old->>'from_member_id')<>mid::text then raise exception 'Du kannst nur eigene Buchungen stornieren.' using errcode='42501'; end if;
    if p_action='void_payment' and exists(select 1 from jsonb_array_elements(data->'goals') gl where gl->>'linked_entry_id'=old->>'entry_id' and gl->>'cycle_period' is distinct from old->>'period') then raise exception 'Der Rücklageplan ist bereits zum nächsten Fälligkeitszyklus gewechselt. Storniere zuerst die Beiträge des aktuellen Zyklus.'; end if;
    if p_action='void_contribution' and exists(select 1 from jsonb_array_elements(data->'goals') gl where gl->>'id'=old->>'goal_id' and gl->>'linked_entry_id' is not null and gl->>'cycle_period' is distinct from old->>'cycle_period') then raise exception 'Der Rücklageplan ist bereits im nächsten Fälligkeitszyklus. Frühere Beiträge können nicht mehr storniert werden.'; end if;
    select jsonb_agg(case when value->>'id'=entity::text then value||jsonb_build_object('voided_at',now()) else value end) into arr from jsonb_array_elements(data->name_value);
    data:=jsonb_set(data,array[name_value],arr);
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
    end if;
  elsif p_action='add_settlement' then
    target_member:=(p_payload->>'to_member_id')::uuid;
    if target_member=mid or not exists(select 1 from budget_private.members where id=target_member and group_id=gid and user_id is not null) then raise exception 'Bitte ein anderes Gruppenmitglied auswählen.'; end if;
    amt:=budget_private.assert_cents(p_payload->'amount_cents'); payment_date:=budget_private.assert_date(p_payload->>'date');
    item:=jsonb_build_object('id',gen_random_uuid(),'from_member_id',mid,'to_member_id',target_member,'amount_cents',amt,'date',payment_date,'created_at',now(),'voided_at',null);
    entity:=(item->>'id')::uuid;
    data:=jsonb_set(data,'{settlements}',(data->'settlements')||jsonb_build_array(item));
  elsif p_action='save_goal' then
    e:=p_payload->'goal'; entity:=coalesce(nullif(e->>'id','')::uuid,gen_random_uuid());
    select value into old from jsonb_array_elements(data->'goals') where value->>'id'=entity::text;
    if old is not null and (e->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Das Sparziel wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
    if old->>'archived_at' is not null then raise exception 'Dieses Sparziel ist archiviert.'; end if;
    if coalesce(length(btrim(e->>'name')),0) not between 1 and 160 then raise exception 'Bitte einen Namen für das Sparziel angeben.'; end if;
    amt:=budget_private.assert_cents(e->'target_cents');
    if nullif(e->>'due_date','') is not null then perform budget_private.assert_date(e->>'due_date'); end if;
    linked_id:=nullif(e->>'linked_entry_id','')::uuid; cycle_period_value:=null; cycle_due_date:=null; cycle_amount:=amt; carry_amount:=0;
    if linked_id is not null then
      select value into linked_entry from jsonb_array_elements(data->'entries') where value->>'id'=linked_id::text;
      if linked_entry is null or linked_entry->>'scope'<>'shared' or linked_entry->>'kind'<>'expense' or linked_entry->>'recurrence'='once' or coalesce((linked_entry->>'installment_count')::integer,1)<>1 or linked_entry->>'archived_at' is not null then raise exception 'Wähle eine aktive, wiederkehrende gemeinsame Ausgabe ohne Raten.'; end if;
      if exists(select 1 from jsonb_array_elements(data->'goals') gl where gl->>'linked_entry_id'=linked_id::text and gl->>'id'<>entity::text and gl->>'archived_at' is null) then raise exception 'Für diese wiederkehrende Ausgabe gibt es bereits einen Rücklageplan.'; end if;
      if old->>'linked_entry_id'=linked_id::text then
        if coalesce(old->>'cycle_finished','false')='true' or nullif(old->>'cycle_period','') is null then raise exception 'Der verknüpfte Rücklageplan ist bereits beendet.'; end if;
        cycle_period_value:=old->>'cycle_period'; cycle_amount:=budget_private.occurrence_amount(linked_entry,cycle_period_value);
        select coalesce(sum((p->>'amount_cents')::bigint),0) into paid_amount from jsonb_array_elements(data->'payments') p where p->>'entry_id'=linked_id::text and p->>'period'=cycle_period_value and p->>'voided_at' is null;
        if cycle_amount<=paid_amount then raise exception 'Die Rechnung wurde bereits bezahlt. Bitte neu laden, damit der nächste Zyklus erscheint.'; end if;
        carry_amount:=greatest(0,coalesce((old->>'carryover_cents')::bigint,0));
      else
        if old is not null and exists(select 1 from jsonb_array_elements(data->'contributions') c where c->>'goal_id'=entity::text and c->>'voided_at' is null) then raise exception 'Ein Rücklageplan mit Buchungen kann nicht auf eine andere Rechnung umgehängt werden.'; end if;
        scan_date:=date_trunc('month',(linked_entry->>'date')::date)::date; cycle_period_value:=null;
        for scan_index in 1..1200 loop
          scan_period:=to_char(scan_date,'YYYY-MM'); cycle_amount:=budget_private.occurrence_amount(linked_entry,scan_period);
          if cycle_amount>0 then
            select coalesce(sum((p->>'amount_cents')::bigint),0) into paid_amount from jsonb_array_elements(data->'payments') p where p->>'entry_id'=linked_id::text and p->>'period'=scan_period and p->>'voided_at' is null;
            if paid_amount<cycle_amount then cycle_period_value:=scan_period; exit; end if;
          end if;
          scan_date:=(date_trunc('month',scan_date::timestamp)+interval '1 month')::date;
        end loop;
        if cycle_period_value is null then raise exception 'Für diese Rechnung wurde keine offene künftige Fälligkeit gefunden.'; end if;
      end if;
      cycle_amount:=budget_private.occurrence_amount(linked_entry,cycle_period_value);
      cycle_due_date:=(cycle_period_value||'-01')::date+(least(extract(day from (linked_entry->>'date')::date)::integer,extract(day from ((cycle_period_value||'-01')::date+interval '1 month - 1 day'))::integer)-1);
      amt:=cycle_amount;
    elsif old->>'linked_entry_id' is not null and exists(select 1 from jsonb_array_elements(data->'contributions') c where c->>'goal_id'=entity::text and c->>'voided_at' is null) then
      raise exception 'Ein Rücklageplan mit Buchungen kann nicht von seiner Rechnung getrennt werden.';
    end if;
    goal_plan:=e->'monthly_plan';
    if goal_plan='null'::jsonb then goal_plan:=null; end if;
    if linked_id is not null and goal_plan is null then raise exception 'Ein verknüpfter Rücklageplan braucht einen Monatsplan.'; end if;
    if linked_id is null and goal_plan is not null and old is null then raise exception 'Ein neuer Monatsplan muss an eine wiederkehrende gemeinsame Ausgabe gekoppelt sein.'; end if;
    if goal_plan is not null then
      if jsonb_typeof(goal_plan) is distinct from 'object' or nullif(e->>'due_date','') is null then raise exception 'Ein Monatsplan braucht ein Zieldatum.'; end if;
      plan_mode:=goal_plan->>'mode';
      if plan_mode is null or plan_mode not in ('equal','custom') then raise exception 'Ungültige Monatsplan-Aufteilung.'; end if;
      if jsonb_typeof(goal_plan->'member_ids') is distinct from 'array' or jsonb_array_length(goal_plan->'member_ids') not between 1 and 50 then raise exception 'Wähle aktive Mitglieder für den Monatsplan.'; end if;
      plan_member_ids:='[]'::jsonb;
      for item in select value from jsonb_array_elements(goal_plan->'member_ids') loop
        if jsonb_typeof(item) is distinct from 'string' then raise exception 'Ungültiges Mitglied im Monatsplan.'; end if;
        plan_member:=(item #>> '{}')::uuid;
        if not exists(select 1 from budget_private.members where id=plan_member and group_id=gid and status='active') then raise exception 'Der Monatsplan darf nur aktive Mitglieder dieser Gruppe enthalten.'; end if;
        if exists(select 1 from jsonb_array_elements(plan_member_ids) x where x #>> '{}'=plan_member::text) then raise exception 'Mitglied doppelt im Monatsplan ausgewählt.'; end if;
        plan_member_ids:=plan_member_ids||jsonb_build_array(plan_member);
      end loop;
      plan_amounts:='[]'::jsonb;
      if plan_mode='equal' then
        if jsonb_typeof(coalesce(goal_plan->'monthly_amounts','[]'::jsonb)) is distinct from 'array' or jsonb_array_length(coalesce(goal_plan->'monthly_amounts','[]'::jsonb))<>0 then raise exception 'Bei gleichmäßiger Aufteilung keine Monatsbeträge speichern.'; end if;
      else
        if jsonb_typeof(goal_plan->'monthly_amounts') is distinct from 'array' or jsonb_array_length(goal_plan->'monthly_amounts')<>jsonb_array_length(plan_member_ids) then raise exception 'Bitte für jedes ausgewählte Mitglied einen Monatsbetrag angeben.'; end if;
        total:=0;
        for item in select value from jsonb_array_elements(goal_plan->'monthly_amounts') loop
          plan_member:=(item->>'member_id')::uuid;
          if not exists(select 1 from jsonb_array_elements(plan_member_ids) x where x #>> '{}'=plan_member::text) or exists(select 1 from jsonb_array_elements(plan_amounts) x where x->>'member_id'=plan_member::text) then raise exception 'Ungültige Monatsplan-Mitgliedsaufteilung.'; end if;
          if jsonb_typeof(item->'amount_cents') is distinct from 'number' or (item->>'amount_cents')::numeric<>trunc((item->>'amount_cents')::numeric) or (item->>'amount_cents')::numeric<=0 or (item->>'amount_cents')::numeric>amt then raise exception 'Ungültiger monatlicher Rücklagenbetrag.'; end if;
          plan_cents:=(item->>'amount_cents')::bigint; total:=total+plan_cents;
          plan_amounts:=plan_amounts||jsonb_build_array(jsonb_build_object('member_id',plan_member,'amount_cents',plan_cents));
        end loop;
        if total>amt then raise exception 'Die monatlichen Beiträge dürfen zusammen nicht über dem Zielbetrag liegen.'; end if;
      end if;
      goal_plan:=jsonb_build_object('mode',plan_mode,'member_ids',plan_member_ids,'monthly_amounts',plan_amounts);
    end if;
    e:=jsonb_build_object('id',entity,'name',btrim(e->>'name'),'target_cents',amt,'due_date',case when linked_id is not null then cycle_due_date else nullif(e->>'due_date','') end,'monthly_plan',goal_plan,'linked_entry_id',linked_id,'cycle_period',cycle_period_value,'carryover_cents',carry_amount,'cycle_finished',false,'archived_at',null,'version',coalesce((old->>'version')::integer,0)+1);
    select coalesce(jsonb_agg(value),'[]'::jsonb) into arr from jsonb_array_elements(data->'goals') where value->>'id'<>entity::text;
    data:=jsonb_set(data,'{goals}',arr||jsonb_build_array(e));
  elsif p_action='archive_goal' then
    entity:=(p_payload->>'goal_id')::uuid;
    select value into old from jsonb_array_elements(data->'goals') where value->>'id'=entity::text;
    if old is null then raise exception 'Sparziel nicht gefunden.'; end if;
    if p_payload ? 'version' and (p_payload->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Das Sparziel wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
    select jsonb_agg(case when value->>'id'=entity::text then value||jsonb_build_object('archived_at',now(),'version',(value->>'version')::integer+1) else value end) into arr from jsonb_array_elements(data->'goals');
    data:=jsonb_set(data,'{goals}',arr);
  elsif p_action='add_contribution' then
    entity:=(p_payload->>'goal_id')::uuid;
    select value into e from jsonb_array_elements(data->'goals') x where x->>'id'=entity::text and x->>'archived_at' is null;
    if e is null then raise exception 'Aktives Sparziel nicht gefunden.'; end if;
    amt:=budget_private.assert_cents(p_payload->'amount_cents'); payment_date:=budget_private.assert_date(p_payload->>'date');
    plan_mode:=coalesce(p_payload->>'type','monthly'); if plan_mode not in ('monthly','special') then raise exception 'Ungültige Art der Rücklage.'; end if;
    cycle_period_value:=null;
    if e->>'linked_entry_id' is not null then
      if coalesce(e->>'cycle_finished','false')='true' or nullif(e->>'cycle_period','') is null then raise exception 'Dieser Rücklageplan hat keine weitere Fälligkeit.'; end if;
      cycle_period_value:=e->>'cycle_period';
      if p_payload->>'cycle_period' is distinct from cycle_period_value then raise exception 'Die Fälligkeit hat sich geändert. Bitte neu laden.' using errcode='40001'; end if;
      if plan_mode='monthly' and not exists(select 1 from jsonb_array_elements_text(e->'monthly_plan'->'member_ids') m where m=mid::text) then raise exception 'Du bist für diesen Monatsbeitrag nicht ausgewählt. Sonderzahlungen sind weiterhin möglich.'; end if;
    end if;
    item:=jsonb_build_object('id',gen_random_uuid(),'goal_id',entity,'member_id',mid,'amount_cents',amt,'date',payment_date,'type',plan_mode,'cycle_period',cycle_period_value,'created_at',now(),'voided_at',null);
    data:=jsonb_set(data,'{contributions}',(data->'contributions')||jsonb_build_array(item));
  else raise exception 'Unbekannte Aktion.';
  end if;
  -- Activity intentionally contains no titles, notes, amounts, links or private before/after values.
  activity:=jsonb_build_object('id',gen_random_uuid(),'actor_member_id',mid,'action',p_action,'entity_id',entity,'created_at',now());
  if p_action in ('save_entry','save_goal','save_plan_item','activate_plan_item') then
    select coalesce(jsonb_agg(key order by key),'[]'::jsonb) into arr from jsonb_each(e) where key not in ('id','version','created_at','updated_at','owner_member_id') and value is distinct from old->key;
    activity:=activity||jsonb_build_object('changed_fields',arr);
  elsif p_action='update_member' then activity:=activity||jsonb_build_object('changed_fields',case when p_payload ? 'status' and p_payload ? 'role' then jsonb_build_array('name','status','role') when p_payload ? 'status' then jsonb_build_array('name','status') when p_payload ? 'role' then jsonb_build_array('name','role') else jsonb_build_array('name') end);
  elsif p_action='update_group' then activity:=activity||jsonb_build_object('changed_fields',jsonb_build_array('name'));
  end if;
  data:=budget_private.append_activity(data,activity);
  if octet_length(data::text)>20000000 then raise exception 'Die Gruppe hat die maximale Datenmenge erreicht.'; end if;
  update budget_private.groups set data=data,revision=revision+1 where id=gid;
  return budget_private.snapshot(gid,actor);
end $$;

-- SQL-language INVOKER wrapper is the only exposed RPC. Private helpers remain inaccessible.
create or replace function public.budget_rpc(p_action text,p_payload jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select budget_private.dispatch(p_action,p_payload); $$;
revoke all on all functions in schema budget_private from public,anon,authenticated;
revoke all on function public.budget_rpc(text,jsonb) from public,anon;
grant usage on schema budget_private to authenticated;
grant execute on function budget_private.dispatch(text,jsonb) to authenticated;
grant execute on function public.budget_rpc(text,jsonb) to authenticated;
alter default privileges in schema budget_private revoke execute on functions from public;
