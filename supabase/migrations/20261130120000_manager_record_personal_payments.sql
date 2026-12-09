-- Inhaber/Verwalter dürfen Zahlungen auf persönliche Einträge anderer Mitglieder erfassen
-- (z. B. Gehalt als erhalten markieren). Die Zahlung speichert weiterhin member_id = erfassende Person.
do $manager_payment_patch$
declare dispatcher_def text; old_text text; new_text text;
begin
  select pg_get_functiondef('budget_private.dispatch(text,jsonb)'::regprocedure) into dispatcher_def;
  if dispatcher_def is null then raise exception 'Budget-Tracker-dispatch fehlt; Migration abgebrochen.'; end if;

  old_text:=$old$if e is null or (e->>'scope'='personal' and e->>'owner_member_id'<>mid::text) then raise exception 'Kein Zugriff auf diesen Zahlungseintrag.'$old$;
  new_text:=$new$if e is null or (e->>'scope'='personal' and e->>'owner_member_id'<>mid::text and role_name not in ('owner','manager')) then raise exception 'Kein Zugriff auf diesen Zahlungseintrag.'$new$;
  if position(old_text in dispatcher_def)=0 then raise exception 'add_payment-Rechteanker fehlt.'; end if;
  dispatcher_def:=replace(dispatcher_def,old_text,new_text);
  execute dispatcher_def;
end
$manager_payment_patch$;
