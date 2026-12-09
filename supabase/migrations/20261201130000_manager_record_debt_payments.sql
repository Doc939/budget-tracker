-- Gruppenverwaltung (owner) und Verwalter (manager) dürfen tatsächliche Zahlungen auch auf
-- Schuldposten zwischen anderen Mitgliedern erfassen (Rami, 01.12.2026). Stornieren bleibt
-- wie bisher beim Erfasser bzw. Schuldner.
do $dispatcher_patch$
declare dispatcher_def text; old_text text; new_text text;
begin
  select pg_get_functiondef('budget_private.dispatch(text,jsonb)'::regprocedure) into dispatcher_def;
  if dispatcher_def is null then raise exception 'Budget-Tracker-dispatch fehlt; Migration abgebrochen.'; end if;
  old_text := $old$if coalesce(item->>'debtor','')<>mid::text and coalesce(item->>'creditor','')<>mid::text then raise exception 'Nur Schuldner oder Gläubiger können eine Zahlung erfassen.'$old$;
  new_text := $new$if coalesce(item->>'debtor','')<>mid::text and coalesce(item->>'creditor','')<>mid::text and role_name not in ('owner','manager') then raise exception 'Nur Schuldner, Gläubiger oder Verwaltung können eine Zahlung erfassen.'$new$;
  if position(old_text in dispatcher_def)=0 then raise exception 'Anker für Schuldzahlungs-Berechtigung fehlt; Migration abgebrochen.'; end if;
  execute replace(dispatcher_def,old_text,new_text);
end
$dispatcher_patch$;
