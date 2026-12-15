// Alle Werkzeuge der KI-Verbindung: Buchungen und Schulden aus tools.ts, dazu Monat, Sparziele, Ideen und Korrekturen.
// Mitglieder, Rollen und Einladungen bleiben bewusst der App vorbehalten.
import type { SupabaseClient } from '@supabase/supabase-js';
import { rpc, type Action } from '../api';
import { calculateMonth, currentMonth, freeMoney, monthClosing, occurrenceOutstanding } from '../domain';
import type { Entry, Goal, Snapshot } from '../types';
import { callTool, DATE, eur, groupSnapshot, int, mName, MONTH, stableUuid, str, today, toolDefs, type Args, type ToolResult } from './tools';

const group_id = { type: 'string', description: 'Nur nötig, wenn das Konto mehrere Gruppen hat' };
const confirm = { type: 'boolean', description: 'false = nur Vorschau, true = ausführen' };
const cents = (description: string) => ({ type: 'integer', description: `${description}, in ganzen Cent` });
const day = (description: string) => ({ type: 'string', description: `${description} (YYYY-MM-DD)` });
const repeat_key = { type: 'string', description: 'Nur setzen, wenn dieselbe Zahlung am selben Tag bewusst noch einmal gebucht werden soll, z. B. "2"' };

const moreDefs = [
  { name: 'month_overview', description: 'Überblick über einen Monat: frei verfügbares Geld je Mitglied, Rest aus dem Vormonat, Monatsabschluss und alle noch offenen Posten. Guter erster Aufruf. Das freie Geld gilt bereits als ausgegeben; kleine Alltagskäufe müssen nicht einzeln erfasst werden.', inputSchema: { type: 'object', properties: { group_id, month: { type: 'string', description: 'YYYY-MM (Standard: aktueller Monat)' } } } },
  { name: 'change_entry_status', description: 'Beendet (end), löscht (delete) oder reaktiviert (restore) eine Buchung. „end“ stoppt einen wiederkehrenden Posten ab dem Folgemonat. „delete“ geht nur ohne Zahlungen und nur, wenn der Posten nicht schon in früheren Monaten lief. „restore“ macht beides rückgängig.', inputSchema: { type: 'object', required: ['entry_id', 'action', 'confirm'], properties: { group_id, entry_id: { type: 'string' }, action: { enum: ['end', 'delete', 'restore'] }, confirm } } },
  { name: 'close_month', description: 'Trägt für das angemeldete Mitglied ein, was am Monatsende übrig ist. Positiv: wird in den Folgemonat mitgenommen oder mit goal_id gespart. 0: alles ausgegeben. Negativ: überzogen. Ein früherer Abschluss desselben Monats wird ersetzt. undo:true nimmt ihn zurück.', inputSchema: { type: 'object', required: ['month', 'confirm'], properties: { group_id, month: { type: 'string', description: 'YYYY-MM, nicht in der Zukunft' }, rest_cents: cents('Rest'), goal_id: { type: 'string', description: 'Rest in dieses Sparziel statt in den Folgemonat' }, undo: { type: 'boolean' }, confirm } } },
  { name: 'goals_overview', description: 'Listet Sparziele mit Stand, Zielbetrag, Datum und den letzten Einzahlungen samt IDs.', inputSchema: { type: 'object', properties: { group_id, include_archived: { type: 'boolean' } } } },
  { name: 'save_goal', description: 'Legt ein Sparziel an oder ändert Name, Betrag und Zieldatum (mit id).', inputSchema: { type: 'object', required: ['confirm'], properties: { group_id, id: { type: 'string' }, name: { type: 'string' }, target_cents: cents('Zielbetrag'), due_date: { type: ['string', 'null'], description: 'Zieldatum YYYY-MM-DD; null entfernt es' }, confirm } } },
  { name: 'add_saving', description: 'Erfasst eine Einzahlung des angemeldeten Mitglieds in ein Sparziel. Überweist nichts.', inputSchema: { type: 'object', required: ['goal_id', 'amount_cents', 'confirm'], properties: { group_id, goal_id: { type: 'string' }, amount_cents: cents('Betrag'), date: day('Datum der Einzahlung, Standard heute'), repeat_key, confirm } } },
  { name: 'void_saving', description: 'Nimmt eine eigene Einzahlung in ein Sparziel zurück.', inputSchema: { type: 'object', required: ['contribution_id', 'confirm'], properties: { group_id, contribution_id: { type: 'string' }, confirm } } },
  { name: 'end_goal', description: 'Beendet ein Sparziel. Die Einzahlungen bleiben erhalten.', inputSchema: { type: 'object', required: ['goal_id', 'confirm'], properties: { group_id, goal_id: { type: 'string' }, confirm } } },
  { name: 'ideas_overview', description: 'Listet Ideen („Was wäre, wenn?“). Sie zählen im Budget noch nicht mit.', inputSchema: { type: 'object', properties: { group_id } } },
  { name: 'save_idea', description: 'Legt eine Idee zum Durchrechnen an. Sie zählt erst mit, wenn sie übernommen wird.', inputSchema: { type: 'object', required: ['title', 'amount_cents', 'date', 'confirm'], properties: { group_id, title: { type: 'string' }, amount_cents: cents('Betrag'), date: day('Erster Termin'), kind: { enum: ['income', 'expense'] }, scope: { enum: ['personal', 'shared'], description: 'shared = gleich auf alle geteilt' }, recurrence: { enum: ['once', 'weekly', 'monthly', 'quarterly', 'semiannual', 'yearly'] }, category: { type: 'string' }, notes: { type: 'string' }, confirm } } },
  { name: 'decide_idea', description: 'Übernimmt eine Idee als richtige Buchung (accept) oder verwirft sie (discard).', inputSchema: { type: 'object', required: ['idea_id', 'action', 'confirm'], properties: { group_id, idea_id: { type: 'string' }, action: { enum: ['accept', 'discard'] }, confirm } } },
  { name: 'list_transfers', description: 'Listet erfasste Zahlungen zwischen Personen und Verrechnungen mit IDs, um sie bei Fehlern mit void_transfer zurückzunehmen.', inputSchema: { type: 'object', properties: { group_id } } },
  { name: 'void_transfer', description: 'Nimmt eine Zahlung zwischen Personen oder eine Verrechnung zurück. Danach ist der Betrag wieder offen.', inputSchema: { type: 'object', required: ['id', 'confirm'], properties: { group_id, id: { type: 'string' }, confirm } } },
  { name: 'delete_debt', description: 'Entfernt einen manuell angelegten Schuldposten, solange darauf nichts gezahlt oder verrechnet wurde.', inputSchema: { type: 'object', required: ['debt_id', 'confirm'], properties: { group_id, debt_id: { type: 'string', description: 'ID oder ref (debt:…) aus debts_overview' }, confirm } } },
] as const;

const READS = new Set(['list_groups', 'search_entries', 'debts_overview', 'offset_preview', 'month_overview', 'goals_overview', 'ideas_overview', 'list_transfers']);
const REMOVES = new Set(['void_payment', 'change_entry_status', 'void_saving', 'end_goal', 'decide_idea', 'void_transfer', 'delete_debt', 'close_month']);
/** Die Hinweise lassen KI-Apps Lesen und Schreiben unterscheiden und vor Änderungen nachfragen. */
export const allToolDefs = [...toolDefs, ...moreDefs].map(t => ({ ...t, annotations: { readOnlyHint: READS.has(t.name), destructiveHint: REMOVES.has(t.name), openWorldHint: false } }));

const PREVIEW = 'VORSCHAU (nicht gespeichert):\n';
const ok = (text: string, data?: unknown): ToolResult => ({ text, data }), bad = (text: string): ToolResult => ({ text, isError: true });
const savedIn = (s: Snapshot, g: Goal) => (g.linked_entry_id ? Math.max(0, g.carryover_cents || 0) : 0) + s.contributions.filter(c => c.goal_id === g.id && !c.voided_at && (!g.linked_entry_id || c.cycle_period === g.cycle_period)).reduce((t, c) => t + c.amount_cents, 0);

export async function callAnyTool(client: SupabaseClient, name: string, a: Args): Promise<ToolResult> {
  if (!moreDefs.some(t => t.name === name)) return callTool(client, name, a);
  const s = await groupSnapshot(client, a), group = s.group.id, go = a.confirm === true;
  const run = (action: Action, payload: Record<string, unknown>) => rpc<Snapshot>(client, action, { group_id: group, ...payload });
  const key = s.members.find(m => m.id === s.me)?.user_id;

  if (name === 'month_overview') {
    const month = str(a.month) || currentMonth(); if (!MONTH.test(month)) return bad('month muss YYYY-MM sein.');
    const summary = calculateMonth(s, month);
    const people = s.members.filter(m => m.status === 'active').map(m => { const f = freeMoney(s, month, m.id, summary); return { member: m.name, is_me: m.id === s.me, income_cents: f.income, items_cents: f.items, saved_cents: f.saved, carry_from_previous_cents: f.carry, free_cents: f.free, closed_rest_cents: f.closing ? f.closing.rest_cents : null }; });
    const open = summary.occurrences.flatMap(o => { const e = s.entries.find(x => x.id === o.entry_id)!; const rest = occurrenceOutstanding(s, e, o); return e.kind === 'expense' && rest > 0 ? [{ entry_id: e.id, title: e.title, date: o.date, rest_cents: rest, scope: e.scope, owner: mName(s, e.owner_member_id), occurrence_id: o.occurrence_id }] : []; }).sort((x, y) => x.date.localeCompare(y.date));
    return ok([`${s.group.name} · ${month} · angemeldet als ${mName(s, s.me)}`, ...people.map(p => `${p.member}: frei verfügbar ${eur(p.free_cents)} (Einnahmen ${eur(p.income_cents)}, Posten ${eur(p.items_cents)}, gespart ${eur(p.saved_cents)}${p.carry_from_previous_cents ? `, aus Vormonat ${eur(p.carry_from_previous_cents)}` : ''})${p.closed_rest_cents === null ? '' : ` · abgeschlossen, Rest ${eur(p.closed_rest_cents)}`}`), '', 'Noch offen:', ...(open.length ? open.map(o => `${o.date} · ${o.title} · ${eur(o.rest_cents)} · ${o.scope === 'shared' ? 'gemeinsam' : o.owner} · id ${o.entry_id}`) : ['nichts'])].join('\n'), { month, members: people, open });
  }

  if (name === 'change_entry_status') {
    const id = str(a.entry_id), old = s.entries.find(e => e.id === id), action = a.action;
    if (action !== 'end' && action !== 'delete' && action !== 'restore') return bad('action muss end, delete oder restore sein.');
    // Gelöschte Einträge stehen nicht mehr in der Momentaufnahme; die Datenbank prüft Recht und Existenz.
    if (!id || !old && action !== 'restore') return bad('Buchung nicht gefunden. Bitte zuerst search_entries aufrufen.');
    const label = old ? `„${old.title}“ (${eur(old.amount_cents)}, ${old.recurrence})` : `Buchung ${id}`, text = { end: `${label} endet nach diesem Monat`, delete: `${label} wird gelöscht`, restore: `${label} wird wiederhergestellt` }[action];
    if (!go) return ok(PREVIEW + text);
    const after = action === 'end' ? await run('archive_entry', { entry_id: id, version: old!.version }) : action === 'delete' ? await run('delete_entry', { entry_id: id, version: old!.version }) : await run('restore_entry', { entry_id: id });
    const now = after.entries.find(e => e.id === id), done = action === 'delete' ? !now : action === 'end' ? !!now?.archived_at : !!now && !now.archived_at;
    return done ? ok(`Erledigt: ${text}.${action === 'restore' ? '' : ` Rückgängig mit action restore und entry_id ${id}.`}`) : bad('Gemeldet, aber beim Rücklesen nicht bestätigt. Bitte in der App prüfen.');
  }

  if (name === 'close_month') {
    const month = str(a.month); if (!month || !MONTH.test(month) || month > today().slice(0, 7)) return bad('month muss YYYY-MM sein und darf nicht in der Zukunft liegen.');
    const old = monthClosing(s, month, s.me);
    if (a.undo === true) { if (!old) return bad(`Für ${month} gibt es keinen eigenen Abschluss.`); if (!go) return ok(`${PREVIEW}Abschluss ${month} (Rest ${eur(old.rest_cents)}) zurücknehmen`); await run('void_month_closing', { closing_id: old.id }); return ok(`Abschluss ${month} zurückgenommen.`); }
    const rest = int(a.rest_cents); if (rest === undefined) return bad('rest_cents fehlt. Wie viel ist am Monatsende übrig? 0 heißt: alles ausgegeben.');
    const goal = str(a.goal_id) ? s.goals.find(g => g.id === a.goal_id && !g.archived_at) : undefined; if (str(a.goal_id) && (!goal || rest <= 0)) return bad('Sparziel nicht gefunden oder kein positiver Rest.');
    const f = freeMoney(s, month, s.me), before = old?.contribution_id ? s.contributions.find(c => c.id === old.contribution_id && !c.voided_at)?.amount_cents || 0 : 0, free = f.free + before;
    if (rest > 0 && rest > free) return bad(`Höchstens ${eur(Math.max(0, free))} waren frei. Fehlt vielleicht eine Einnahme?`);
    const text = `${month} für ${mName(s, s.me)}: frei waren ${eur(free)}, Rest ${eur(rest)} ${goal ? `geht in „${goal.name}“` : rest > 0 ? 'geht in den Folgemonat' : rest < 0 ? 'wird im Folgemonat abgezogen' : '(alles ausgegeben)'}${old ? '. Ersetzt den bisherigen Abschluss' : ''}`;
    if (!go) return ok(PREVIEW + text);
    const after = await run('close_month', { month, rest_cents: rest, ...(goal ? { goal_id: goal.id } : {}) });
    return monthClosing(after, month, after.me) ? ok(`Gespeichert: ${text}.`) : bad('Abschluss gemeldet, aber beim Rücklesen nicht gefunden.');
  }

  if (name === 'goals_overview') {
    const goals = s.goals.filter(g => a.include_archived === true || !g.archived_at).map(g => ({ id: g.id, name: g.name, saved_cents: savedIn(s, g), target_cents: g.target_cents, due_date: g.due_date, archived: !!g.archived_at, recent: s.contributions.filter(c => c.goal_id === g.id && !c.voided_at).slice(-10).map(c => ({ id: c.id, member: mName(s, c.member_id), amount_cents: c.amount_cents, date: c.date })) }));
    return ok(goals.map(g => `${g.name}: ${eur(g.saved_cents)} von ${eur(g.target_cents)}${g.due_date ? ` bis ${g.due_date}` : ''} · id ${g.id}${g.recent.map(c => `\n  ${c.date} ${c.member} ${eur(c.amount_cents)} · id ${c.id}`).join('')}`).join('\n') || 'Keine Sparziele.', goals);
  }
  if (name === 'save_goal') {
    const old = str(a.id) ? s.goals.find(g => g.id === a.id) : undefined; if (str(a.id) && !old) return bad('Sparziel nicht gefunden.');
    if (old?.linked_entry_id && (a.target_cents !== undefined || a.due_date !== undefined)) return bad('Betrag und Datum dieser Rücklage kommen aus der verknüpften Buchung.');
    const title = str(a.name) ?? old?.name, target = int(a.target_cents) ?? old?.target_cents, due = a.due_date === null ? null : str(a.due_date) ?? old?.due_date ?? null;
    if (!title || !target || target <= 0 || due && !DATE.test(due)) return bad('Bitte name, target_cents (größer als 0) und ein gültiges due_date angeben.');
    const twin = old ? undefined : s.goals.find(g => !g.archived_at && g.name.toLowerCase() === title.toLowerCase()); if (twin) return bad(`„${twin.name}“ gibt es schon (id ${twin.id}). Zum Ändern diese id angeben.`);
    const text = `Sparziel „${title}“: ${eur(target)}${due ? ` bis ${due}` : ''}`; if (!go) return ok(PREVIEW + text);
    const id = old?.id || globalThis.crypto.randomUUID();
    const after = await run('save_goal', { goal: { id, ...(old ? { version: old.version } : {}), name: title, target_cents: target, due_date: due, linked_entry_id: old?.linked_entry_id ?? null, cycle_period: old?.cycle_period ?? null, monthly_plan: old?.monthly_plan ?? null } });
    return after.goals.some(g => g.id === id && g.target_cents === target) ? ok(`Gespeichert: ${text} · id ${id}`) : bad('Beim Rücklesen nicht gefunden. Bitte in der App prüfen.');
  }
  if (name === 'add_saving') {
    const g = s.goals.find(x => x.id === a.goal_id && !x.archived_at), amount = int(a.amount_cents), date = str(a.date) || today();
    if (!g) return bad('Sparziel nicht gefunden. Bitte zuerst goals_overview aufrufen.'); if (!amount || amount <= 0 || !DATE.test(date)) return bad('amount_cents muss größer als 0 sein, date im Format YYYY-MM-DD.');
    const text = `${eur(amount)} von ${mName(s, s.me)} in „${g.name}“ am ${date}, danach ${eur(savedIn(s, g) + amount)} von ${eur(g.target_cents)}`; if (!go) return ok(PREVIEW + text);
    const type = g.monthly_plan?.member_ids?.includes(s.me) ? 'monthly' : 'special';
    const after = await run('add_contribution', { goal_id: g.id, amount_cents: amount, date, type, ...(g.linked_entry_id ? { cycle_period: g.cycle_period } : {}), request_id: stableUuid('saving', key, g.id, amount, date, str(a.repeat_key)) });
    return after.contributions.length > s.contributions.length ? ok(`Gespeichert: ${text}.`) : ok('Diese Einzahlung war schon erfasst. Nichts doppelt gebucht. Für eine zweite gleiche Einzahlung repeat_key setzen.');
  }
  if (name === 'void_saving') {
    const c = s.contributions.find(x => x.id === a.contribution_id && !x.voided_at); if (!c) return bad('Einzahlung nicht gefunden.');
    const text = `Einzahlung ${eur(c.amount_cents)} vom ${c.date} (${mName(s, c.member_id)})`; if (!go) return ok(`${PREVIEW}${text} zurücknehmen`);
    await run('void_contribution', { contribution_id: c.id }); return ok(`Zurückgenommen: ${text}.`);
  }
  if (name === 'end_goal') {
    const g = s.goals.find(x => x.id === a.goal_id && !x.archived_at); if (!g) return bad('Sparziel nicht gefunden.');
    if (!go) return ok(`${PREVIEW}Sparziel „${g.name}“ beenden. Die Einzahlungen bleiben erhalten.`);
    await run('archive_goal', { goal_id: g.id, version: g.version }); return ok(`Sparziel „${g.name}“ beendet.`);
  }

  const ideas = (s.plan_items || []).filter(i => !i.archived_at);
  if (name === 'ideas_overview') return ok(ideas.map(i => `${i.title} · ${eur(i.amount_cents)} · ${i.recurrence} ab ${i.date} · ${i.scope === 'shared' ? 'gemeinsam' : mName(s, i.owner_member_id)} · id ${i.id}`).join('\n') || 'Keine Ideen.', ideas.map(i => ({ id: i.id, title: i.title, kind: i.kind, scope: i.scope, owner: mName(s, i.owner_member_id), amount_cents: i.amount_cents, date: i.date, recurrence: i.recurrence })));
  if (name === 'save_idea') {
    const title = str(a.title), amount = int(a.amount_cents), date = str(a.date); if (!title || !amount || amount <= 0 || !date || !DATE.test(date)) return bad('Bitte title, amount_cents und date (YYYY-MM-DD) angeben.');
    const twin = ideas.find(i => i.title.toLowerCase() === title.toLowerCase() && i.amount_cents === amount && i.date === date); if (twin) return bad(`Diese Idee gibt es schon (id ${twin.id}).`);
    const scope = a.scope === 'shared' ? 'shared' : 'personal', kind = a.kind === 'income' && scope === 'personal' ? 'income' : 'expense', recurrence = (a.recurrence || 'once') as Entry['recurrence'];
    const text = `Idee „${title}“: ${eur(amount)}, ${recurrence} ab ${date}, ${scope === 'shared' ? 'auf alle gleich geteilt' : 'nur für dich'}`; if (!go) return ok(PREVIEW + text);
    const id = globalThis.crypto.randomUUID(), after = await run('save_plan_item', { plan_item: { id, kind, scope, title, amount_cents: amount, date, recurrence, category: str(a.category) || '', notes: str(a.notes) || '', visibility: scope === 'shared' ? 'group' : 'private', end_date: null, installment_count: 1, allocation_mode: scope === 'shared' ? 'all' : 'selected', shares: [] } });
    return (after.plan_items || []).some(i => i.id === id) ? ok(`Gespeichert: ${text} · id ${id}`) : bad('Beim Rücklesen nicht gefunden. Bitte in der App prüfen.');
  }
  if (name === 'decide_idea') {
    const i = ideas.find(x => x.id === a.idea_id); if (!i || a.action !== 'accept' && a.action !== 'discard') return bad('Idee nicht gefunden oder action ist weder accept noch discard.');
    const accept = a.action === 'accept', text = `„${i.title}“ (${eur(i.amount_cents)}) ${accept ? 'zählt ab jetzt als richtige Buchung' : 'wird verworfen'}`; if (!go) return ok(PREVIEW + text);
    await run(accept ? 'activate_plan_item' : 'archive_plan_item', { plan_item_id: i.id, version: i.version }); return ok(`Erledigt: ${text}.`);
  }

  const transfers = [
    ...s.settlements.filter(x => !x.voided_at).map(x => ({ id: x.id, date: x.date, text: `${mName(s, x.from_member_id)} zahlte ${mName(s, x.to_member_id)} ${eur(x.amount_cents)}`, action: (x.debt_ref ? 'void_debt_payment' : 'void_settlement') as Action, payload: { id: x.id } as Record<string, unknown> })),
    ...(s.debt_payments || []).filter(x => !x.voided_at).map(x => ({ id: x.id, date: x.date, text: `Rückzahlung ${eur(x.amount_cents)} auf ${x.debt_ref}`, action: 'void_debt_payment' as Action, payload: { id: x.id } as Record<string, unknown> })),
    ...(s.offsets || []).filter(x => !x.voided_at).map(x => ({ id: x.id, date: x.date, text: `Verrechnung ${eur(x.amount_cents)} zwischen ${mName(s, x.member_a)} und ${mName(s, x.member_b)}`, action: 'void_offset' as Action, payload: { offset_id: x.id } as Record<string, unknown> })),
  ].sort((x, y) => y.date.localeCompare(x.date));
  if (name === 'list_transfers') return ok(transfers.slice(0, 100).map(t => `${t.date} · ${t.text} · id ${t.id}`).join('\n') || 'Keine Zahlungen zwischen Personen erfasst.', transfers.slice(0, 100).map(({ id, date, text }) => ({ id, date, text })));
  if (name === 'void_transfer') {
    const t = transfers.find(x => x.id === a.id); if (!t) return bad('Nicht gefunden. Bitte zuerst list_transfers aufrufen.');
    if (!go) return ok(`${PREVIEW}${t.date}: ${t.text} zurücknehmen`); await run(t.action, t.payload); return ok(`Zurückgenommen: ${t.date}, ${t.text}.`);
  }
  if (name === 'delete_debt') {
    const id = str(a.debt_id)?.replace(/^debt:/, ''), d = (s.debts || []).find(x => x.id === id && !x.archived_at); if (!d) return bad('Manueller Posten nicht gefunden. Posten aus gemeinsamen Ausgaben verschwinden mit deren Buchung.');
    const text = `Posten „${d.reason}“ über ${eur(d.amount_cents)} vom ${d.date}`; if (!go) return ok(`${PREVIEW}${text} entfernen`);
    await run('archive_debt', { debt_id: d.id, version: d.version }); return ok(`Entfernt: ${text}.`);
  }
  return bad(`Unbekanntes Werkzeug: ${name}`);
}
