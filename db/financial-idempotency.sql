-- Financial request replay protection; no existing financial records are modified.
create table if not exists budget_private.financial_requests (
  group_id uuid not null references budget_private.groups(id), actor_id uuid not null references auth.users(id),
  request_id uuid not null, payload_hash text not null, created_at timestamptz not null default now(),
  primary key(group_id,actor_id,request_id)
);
create index if not exists budget_financial_requests_actor on budget_private.financial_requests(actor_id);

alter table budget_private.financial_requests enable row level security;
revoke all on budget_private.financial_requests from public,anon,authenticated;
alter table budget_private.members drop constraint if exists members_role_check;
alter table budget_private.members add constraint members_role_check check (role in ('owner','manager','member'));

-- Membership intervals preserve future all-member allocations across departures and reactivations.
create table if not exists budget_private.membership_periods (
  group_id uuid not null references budget_private.groups(id) on delete cascade,
  member_id uuid not null references budget_private.members(id) on delete cascade,
  joined_at timestamptz not null,
  left_at timestamptz,
  primary key(member_id, joined_at),
  check (left_at is null or left_at >= joined_at)
);
create index if not exists budget_membership_periods_group on budget_private.membership_periods(group_id, member_id, joined_at);
alter table budget_private.membership_periods enable row level security;
revoke all on budget_private.membership_periods from public,anon,authenticated;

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

-- Existing entries keep their saved shares and are explicitly marked as selected.
update budget_private.groups g set data=jsonb_set(g.data,'{entries}',coalesce((
  select jsonb_agg(case when entry_value ? 'allocation_mode' then entry_value else entry_value||jsonb_build_object('allocation_mode','selected') end order by ord)
  from jsonb_array_elements(g.data->'entries') with ordinality as entries(entry_value,ord)
),'[]'::jsonb))
where jsonb_typeof(g.data->'entries')='array';

create or replace function budget_private.snapshot(gid uuid, actor uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare g budget_private.groups; member uuid; entries jsonb;
begin
  select id into member from budget_private.members where group_id=gid and user_id=actor and status='active';
  if member is null then raise exception 'Kein Zugriff auf diese Gruppe.' using errcode='42501'; end if;
  select * into g from budget_private.groups where id=gid;
  select coalesce(jsonb_agg(case when e->>'visibility'='private' and e->>'owner_member_id'<>member::text
    then e || jsonb_build_object('title',case when e->>'kind'='income' then 'Private Einnahme' else 'Private Ausgabe' end,'category','','notes','') else e end),'[]'::jsonb)
    into entries from jsonb_array_elements(g.data->'entries') e;
  return jsonb_build_object(
    'group',jsonb_build_object('id',g.id,'name',g.name,'currency',g.currency,'created_by',g.created_by,'created_at',g.created_at),
    'me',member,'revision',g.revision,
    'members',(select coalesce(jsonb_agg(to_jsonb(m)-'group_id' order by case when m.role='owner' then 0 else 1 end,m.name),'[]'::jsonb) from budget_private.members m where group_id=gid),
    'membership_periods',(select coalesce(jsonb_agg(jsonb_build_object('member_id',mp.member_id,'joined_at',mp.joined_at,'left_at',mp.left_at) order by mp.joined_at),'[]'::jsonb) from budget_private.membership_periods mp where mp.group_id=gid),
    'entries',entries,'payments',g.data->'payments','settlements',g.data->'settlements','goals',g.data->'goals',
    'contributions',g.data->'contributions','activity',g.data->'activity',
    'invites',(select coalesce(jsonb_agg(to_jsonb(i)-'token_hash'-'group_id'-'created_at'),'[]'::jsonb) from budget_private.invites i where group_id=gid and exists(select 1 from budget_private.members m where m.id=member and m.role='owner'))
  );
end $$;

create or replace function budget_private.dispatch(p_action text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  actor uuid := auth.uid(); gid uuid; mid uuid; role_name text; g budget_private.groups; member budget_private.members;
  inv budget_private.invites; token text; entity uuid; e jsonb; old jsonb; item jsonb; data jsonb;
  arr jsonb; amt bigint; total bigint; shares_total bigint; cnt integer; payment_date date; period text; allocation_mode text;
  name_value text; activity jsonb; id_value uuid; result jsonb; target_member uuid; entry_owner uuid;
  financial_request_id uuid; financial_payload_hash text; existing_payload_hash text;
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
  if p_action in ('add_payment','add_settlement','add_contribution') then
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
        e:=e||jsonb_build_object('title',old->>'title','category',coalesce(old->>'category',''),'notes',coalesce(old->>'notes',''),'visibility','private','kind',old->>'kind','scope','personal');
      end if;
      if (e->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Eintrag wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
      if old->>'archived_at' is not null then raise exception 'Archivierte Einträge können nicht geändert werden.'; end if;
      if exists(select 1 from jsonb_array_elements(data->'payments') p where p->>'entry_id'=entity::text and p->>'voided_at' is null) or ((old->>'recurrence'<>'once' or (old->>'installment_count')::integer>1) and (old->>'date')::date<date_trunc('month',now() at time zone 'Europe/Berlin')::date) then
        if (e->'amount_cents') is distinct from old->'amount_cents' or (e->'shares') is distinct from old->'shares' or coalesce(e->>'allocation_mode','selected') is distinct from coalesce(old->>'allocation_mode','selected') or e->>'date' is distinct from old->>'date' or e->>'recurrence' is distinct from old->>'recurrence' or coalesce(e->>'end_date','') is distinct from coalesce(old->>'end_date','') or coalesce(e->>'installment_count','1') is distinct from old->>'installment_count' or e->>'kind' is distinct from old->>'kind' or e->>'scope' is distinct from old->>'scope' then raise exception 'Bereits bezahlte oder in früheren Monaten gestartete Serien: Betrag, Aufteilung und Laufzeit bleiben unverändert. Alte Vorlage nach diesem Monat beenden und neue ab Folgemonat anlegen.'; end if;
      end if;
    elsif jsonb_array_length(data->'entries')>=10000 then raise exception 'Die Gruppe hat zu viele Einträge.';
    end if;
    amt:=budget_private.assert_cents(e->'amount_cents');
    if e->>'kind' is null or e->>'kind' not in ('income','expense') or e->>'scope' is null or e->>'scope' not in ('personal','shared') or e->>'recurrence' is null or e->>'recurrence' not in ('once','monthly','yearly') or e->>'visibility' is null or e->>'visibility' not in ('private','group') then raise exception 'Ungültiger Eintragstyp.'; end if;
    if coalesce(length(btrim(e->>'title')),0) not between 1 and 160 or length(coalesce(e->>'category',''))>80 or length(coalesce(e->>'notes',''))>2000 then raise exception 'Bitte einen gültigen Namen angeben; Notizen maximal 2000 Zeichen.'; end if;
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
    e:=jsonb_build_object('id',entity,'owner_member_id',entry_owner,'kind',e->>'kind','scope',e->>'scope','title',btrim(e->>'title'),'category',coalesce(e->>'category',''),'notes',coalesce(e->>'notes',''),'visibility',e->>'visibility','amount_cents',amt,'date',payment_date,'recurrence',e->>'recurrence','end_date',nullif(e->>'end_date',''),'installment_count',cnt,'allocation_mode',allocation_mode,'shares',arr,'archived_at',null,'version',coalesce((old->>'version')::integer,0)+1,'created_at',coalesce(old->>'created_at',now()::text));
    select coalesce(jsonb_agg(value),'[]'::jsonb) into arr from jsonb_array_elements(data->'entries') where value->>'id'<>entity::text;
    data:=jsonb_set(data,'{entries}',arr||jsonb_build_array(e));
  elsif p_action='archive_entry' then
    entity:=(p_payload->>'entry_id')::uuid;
    select value into old from jsonb_array_elements(data->'entries') where value->>'id'=entity::text;
    if old is null or (old->>'owner_member_id'<>mid::text and not (role_name in ('owner','manager') and old->>'scope'='shared')) then raise exception 'Diesen Eintrag darfst du nicht archivieren.' using errcode='42501'; end if;
    if (p_payload->>'version')::integer is distinct from (old->>'version')::integer then raise exception 'Der Eintrag wurde inzwischen geändert. Bitte neu laden.' using errcode='40001'; end if;
    if old->>'archived_at' is not null then raise exception 'Dieser Eintrag ist bereits archiviert.'; end if;
    -- Recurring templates stop next month. Once/instalment obligations survive archival.
    e:=old||jsonb_build_object('archived_at',((date_trunc('month',now() at time zone 'Europe/Berlin')+interval '1 month - 1 second') at time zone 'Europe/Berlin'),'version',(old->>'version')::integer+1);
    select jsonb_agg(case when value->>'id'=entity::text then e else value end) into arr from jsonb_array_elements(data->'entries');
    data:=jsonb_set(data,'{entries}',arr);
  elsif p_action='add_payment' then
    entity:=(p_payload->>'entry_id')::uuid;
    select value into e from jsonb_array_elements(data->'entries') where value->>'id'=entity::text;
    if e is null or (e->>'scope'='personal' and e->>'owner_member_id'<>mid::text) then raise exception 'Kein Zugriff auf diesen Zahlungseintrag.' using errcode='42501'; end if;
    if p_payload ? 'member_id' and p_payload->>'member_id'<>mid::text then raise exception 'Du kannst nur deine eigenen Zahlungen erfassen.'; end if;
    amt:=budget_private.assert_cents(p_payload->'amount_cents'); payment_date:=budget_private.assert_date(p_payload->>'date'); period:=p_payload->>'period';
    total:=budget_private.occurrence_amount(e,period);
    if total<=0 then raise exception 'Für diesen Monat gibt es keine offene Fälligkeit.'; end if;
    select coalesce(sum((p->>'amount_cents')::bigint),0) into shares_total from jsonb_array_elements(data->'payments') p where p->>'entry_id'=entity::text and p->>'period'=period and p->>'voided_at' is null;
    if amt>total-shares_total then raise exception 'Die Zahlung überschreitet den offenen Betrag.'; end if;
    item:=jsonb_build_object('id',gen_random_uuid(),'entry_id',entity,'member_id',mid,'amount_cents',amt,'date',payment_date,'period',period,'created_at',now(),'voided_at',null);
    data:=jsonb_set(data,'{payments}',(data->'payments')||jsonb_build_array(item));
  elsif p_action in ('void_payment','void_settlement','void_contribution') then
    name_value:=case p_action when 'void_payment' then 'payments' when 'void_settlement' then 'settlements' else 'contributions' end;
    entity:=coalesce(nullif(p_payload->>'id',''),nullif(p_payload->>'payment_id',''),nullif(p_payload->>'settlement_id',''),nullif(p_payload->>'contribution_id',''))::uuid;
    select value into old from jsonb_array_elements(data->name_value) where value->>'id'=entity::text;
    if old is null or coalesce(old->>'member_id',old->>'from_member_id')<>mid::text then raise exception 'Du kannst nur eigene Buchungen stornieren.' using errcode='42501'; end if;
    select jsonb_agg(case when value->>'id'=entity::text then value||jsonb_build_object('voided_at',now()) else value end) into arr from jsonb_array_elements(data->name_value);
    data:=jsonb_set(data,array[name_value],arr);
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
    e:=jsonb_build_object('id',entity,'name',btrim(e->>'name'),'target_cents',amt,'due_date',nullif(e->>'due_date',''),'archived_at',null,'version',coalesce((old->>'version')::integer,0)+1);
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
    if not exists(select 1 from jsonb_array_elements(data->'goals') x where x->>'id'=entity::text and x->>'archived_at' is null) then raise exception 'Aktives Sparziel nicht gefunden.'; end if;
    amt:=budget_private.assert_cents(p_payload->'amount_cents'); payment_date:=budget_private.assert_date(p_payload->>'date');
    item:=jsonb_build_object('id',gen_random_uuid(),'goal_id',entity,'member_id',mid,'amount_cents',amt,'date',payment_date,'created_at',now(),'voided_at',null);
    data:=jsonb_set(data,'{contributions}',(data->'contributions')||jsonb_build_array(item));
  else raise exception 'Unbekannte Aktion.';
  end if;
  -- Activity intentionally contains no titles, notes, amounts, links or private before/after values.
  activity:=jsonb_build_object('id',gen_random_uuid(),'actor_member_id',mid,'action',p_action,'entity_id',entity,'created_at',now());
  if p_action in ('save_entry','save_goal') then
    select coalesce(jsonb_agg(key order by key),'[]'::jsonb) into arr from jsonb_each(e) where key not in ('id','version','created_at','owner_member_id') and value is distinct from old->key;
    activity:=activity||jsonb_build_object('changed_fields',arr);
  elsif p_action='update_member' then activity:=activity||jsonb_build_object('changed_fields',case when p_payload ? 'status' and p_payload ? 'role' then jsonb_build_array('name','status','role') when p_payload ? 'status' then jsonb_build_array('name','status') when p_payload ? 'role' then jsonb_build_array('name','role') else jsonb_build_array('name') end);
  elsif p_action='update_group' then activity:=activity||jsonb_build_object('changed_fields',jsonb_build_array('name'));
  end if;
  data:=budget_private.append_activity(data,activity);
  if octet_length(data::text)>20000000 then raise exception 'Die Gruppe hat die maximale Datenmenge erreicht.'; end if;
  update budget_private.groups set data=data,revision=revision+1 where id=gid;
  return budget_private.snapshot(gid,actor);
end $$;


revoke all on function budget_private.dispatch(text,jsonb) from public,anon;
grant execute on function budget_private.dispatch(text,jsonb) to authenticated;
