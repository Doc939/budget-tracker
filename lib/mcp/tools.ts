// MCP-Werkzeuge für den Budget Tracker. Alle Schreibzugriffe laufen über dieselbe
// budget_rpc-Logik wie die App (Rechte, Redaktion privater Details, Cent-Regeln).
// Schreibwerkzeuge liefern ohne confirm:true nur eine Vorschau.
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { rpc } from '../api';
import { debtItems, offsetProposal, pairSummaries, partyName, type DebtItem } from '../debts';
import { currentMonth, entryOutstanding, formatMoney, occurrencesForMonth, splitEqual } from '../domain';
import type { Entry, GroupSummary, Snapshot } from '../types';

export type Args = Record<string, unknown>;
export interface ToolResult { text: string; data?: unknown; isError?: boolean }
export const eur = (c: number) => formatMoney(c);
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
export const str = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined;
export const int = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined;
export const DATE = /^\d{4}-\d{2}-\d{2}$/; export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
// Deterministische UUID aus dem fachlichen Inhalt: Wiederholungen desselben Auftrags werden serverseitig nicht doppelt gebucht.
export function stableUuid(...parts: unknown[]): string {
  const h = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${(8 + (parseInt(h[16], 16) & 3)).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export async function groupSnapshot(client: SupabaseClient, args: Args): Promise<Snapshot> {
  let gid = str(args.group_id);
  if (!gid) {
    const groups = await rpc<GroupSummary[]>(client, 'list_groups');
    if (groups.length !== 1) throw new Error(`Bitte group_id angeben. Gruppen: ${groups.map(g => `${g.name} (${g.id})`).join(', ') || 'keine'}`);
    gid = groups[0].id;
  }
  return rpc<Snapshot>(client, 'get_group', { group_id: gid });
}
function member(s: Snapshot, who: unknown, label: string): string {
  const name = str(who);
  if (!name || ['ich', 'me', 'mir', 'mich'].includes(name.toLowerCase())) return s.me;
  const hits = s.members.filter(m => m.id === name || m.name.toLowerCase() === name.toLowerCase());
  if (hits.length !== 1) throw new Error(`${label}: Mitglied „${name}“ nicht eindeutig gefunden. Mitglieder: ${s.members.map(m => m.name).join(', ')}`);
  return hits[0].id;
}
export const mName = (s: Snapshot, id: string) => partyName(s, id);
function payStatus(s: Snapshot, e: Entry, period: string) {
  const due = occurrencesForMonth(e, period, s.membership_periods).reduce((t, o) => t + o.amount_cents, 0);
  if (!due) return { due: 0, paid: 0, outstanding: 0, status: 'nicht fällig' };
  const outstanding = entryOutstanding(s, e, period); const paid = due - outstanding;
  return { due, paid, outstanding, status: outstanding === 0 ? 'bezahlt' : paid > 0 ? 'teilweise bezahlt' : 'offen' };
}
function entryView(s: Snapshot, e: Entry, period: string) {
  return { id: e.id, title: e.title, kind: e.kind, scope: e.scope, owner: mName(s, e.owner_member_id), amount: eur(e.amount_cents), amount_cents: e.amount_cents, date: e.date, recurrence: e.recurrence, category: e.category, archived: !!e.archived_at, version: e.version,
    shares: e.scope === 'shared' ? e.shares.map(x => ({ member: mName(s, x.member_id), amount_cents: x.amount_cents })) : undefined, budget_month: period, payment: payStatus(s, e, period) };
}

export const toolDefs = [
  { name: 'list_groups', description: 'Listet die Budget-Gruppen des angemeldeten Kontos.', inputSchema: { type: 'object', properties: {} } },
  { name: 'search_entries', description: 'Sucht Einnahmen/Ausgaben (eigene, gemeinsame; fremde private Titel sind nur für Gruppenverwaltung und Verwalter sichtbar). Liefert IDs zur eindeutigen Identifikation und den Zahlungsstatus (offen/teilweise bezahlt/bezahlt) für den Budgetmonat.', inputSchema: { type: 'object', properties: { group_id: { type: 'string' }, query: { type: 'string' }, kind: { enum: ['income', 'expense'] }, scope: { enum: ['personal', 'shared'] }, month: { type: 'string', description: 'Budgetmonat YYYY-MM (Standard: aktueller Monat)' }, amount_cents: { type: 'integer' }, date: { type: 'string' }, include_archived: { type: 'boolean' } } } },
  { name: 'save_entry', description: 'Legt eine Einnahme/Ausgabe an oder ändert sie (mit id). Ohne confirm:true nur Vorschau inkl. fehlender Pflichtangaben und Dublettenprüfung. Erst nach Bestätigung durch die Nutzerin oder den Nutzer oder bei ausdrücklich beauftragter konkreter Buchung confirm:true setzen. Liest die Buchung nach dem Speichern zurück. Hinweis: legt keine Zahlung an – dafür record_payment.', inputSchema: { type: 'object', required: ['confirm'], properties: {
    group_id: { type: 'string' }, id: { type: 'string', description: 'Nur beim Ändern' }, kind: { enum: ['income', 'expense'] }, scope: { enum: ['personal', 'shared'] }, title: { type: 'string' }, category: { type: 'string' }, notes: { type: 'string' }, visibility: { enum: ['private', 'group'] },
    amount_cents: { type: 'integer', description: 'Betrag in ganzen Cent' }, date: { type: 'string', description: 'Fälligkeit/Buchungsdatum YYYY-MM-DD' }, recurrence: { enum: ['once', 'weekly', 'monthly', 'quarterly', 'semiannual', 'yearly'] }, end_date: { type: 'string' }, installment_count: { type: 'integer' },
    for_member: { type: 'string', description: 'Name des Mitglieds (nur Inhaber/Verwalter, neue persönliche Einträge)' }, split: { type: 'object', description: 'Gemeinsame Ausgabe: {equal:[Namen]} oder {shares:[{member, amount_cents}]}' }, allow_duplicate: { type: 'boolean' }, confirm: { type: 'boolean' } } } },
  { name: 'record_payment', description: 'Erfasst eine tatsächliche Zahlung (auch Teilzahlung) auf eine Buchung: „als bezahlt markieren“. Fälligkeit, Budgetmonat (period) und tatsächliches Zahlungsdatum (date) bleiben getrennt. Ohne amount_cents wird der offene Rest des Budgetmonats gezahlt. Ohne confirm:true nur Vorschau. Wiederholung desselben Auftrags bucht nicht doppelt.', inputSchema: { type: 'object', required: ['entry_id', 'confirm'], properties: { group_id: { type: 'string' }, entry_id: { type: 'string' }, period: { type: 'string', description: 'Budgetmonat YYYY-MM' }, date: { type: 'string', description: 'Tatsächliches Zahlungsdatum' }, amount_cents: { type: 'integer' }, occurrence_id: { type: 'string' }, repeat_key: { type: 'string', description: 'Nur setzen, wenn dieselbe Zahlung am selben Tag bewusst noch einmal gebucht werden soll, z. B. "2"' }, confirm: { type: 'boolean' } } } },
  { name: 'void_payment', description: 'Storniert eine eigene erfasste Zahlung auf eine Buchung (Historie bleibt mit voided_at erhalten). Ohne payment_id werden die stornierbaren Zahlungen gelistet. Ohne confirm:true nur Vorschau.', inputSchema: { type: 'object', required: ['entry_id', 'confirm'], properties: { group_id: { type: 'string' }, entry_id: { type: 'string' }, payment_id: { type: 'string' }, confirm: { type: 'boolean' } } } },
  { name: 'debts_overview', description: 'Wer schuldet wem wie viel (Restbeträge nach Verrechnungen und Zahlungen) inkl. Einzelposten mit Datum, Anlass, Ursprungsbetrag, Rest, Status, Rückzahlungstermin. Optional gefiltert auf eine Person. Beispiel: „Was schulde ich Sam?“', inputSchema: { type: 'object', properties: { group_id: { type: 'string' }, person: { type: 'string' }, include_settled: { type: 'boolean' } } } },
  { name: 'offset_preview', description: 'Zeigt, was zwischen zwei Mitgliedern verrechnet werden kann: betroffene Posten, Verrechnungsbetrag und verbleibenden Betrag. Ändert nichts.', inputSchema: { type: 'object', required: ['person'], properties: { group_id: { type: 'string' }, person: { type: 'string', description: 'Andere Person; die erste ist das angemeldete Konto oder person_a' }, person_a: { type: 'string' } } } },
  { name: 'apply_offset', description: 'Verrechnet gegenseitige Posten zweier Mitglieder (kein Geldfluss). Vorher offset_preview zeigen und Bestätigung einholen; expected_amount_cents muss zum aktuellen Vorschlag passen.', inputSchema: { type: 'object', required: ['person', 'expected_amount_cents', 'confirm'], properties: { group_id: { type: 'string' }, person: { type: 'string' }, person_a: { type: 'string' }, expected_amount_cents: { type: 'integer' }, date: { type: 'string' }, confirm: { type: 'boolean' } } } },
  { name: 'record_debt_payment', description: 'Tatsächliche Zahlung zwischen Personen, z. B. „Ich habe Sam heute 20 € gezahlt“. Mit debt_ref auf genau einen Posten; ohne debt_ref entweder to_person (angemeldetes Konto hat gezahlt) oder from_person (angemeldetes Konto hat Geld bekommen), älteste Posten zuerst. Ohne confirm:true nur Vorschau.', inputSchema: { type: 'object', required: ['amount_cents', 'confirm'], properties: { group_id: { type: 'string' }, to_person: { type: 'string' }, from_person: { type: 'string' }, debt_ref: { type: 'string' }, amount_cents: { type: 'integer' }, date: { type: 'string' }, confirm: { type: 'boolean' } } } },
  { name: 'save_debt', description: 'Legt einen manuellen offenen Posten an (Darlehen, ältere Vereinbarung). Schuldner/Gläubiger: Mitgliedsname oder externe Person. Optional mit Buchung verknüpfen (linked_entry_id) – dann ersetzt er die automatische Forderung aus dieser Buchung. Ohne confirm:true nur Vorschau mit Dublettenprüfung.', inputSchema: { type: 'object', required: ['debtor', 'creditor', 'amount_cents', 'date', 'reason', 'confirm'], properties: { group_id: { type: 'string' }, debtor: { type: 'string' }, creditor: { type: 'string' }, amount_cents: { type: 'integer' }, date: { type: 'string' }, reason: { type: 'string' }, due_date: { type: 'string' }, notes: { type: 'string' }, visibility: { enum: ['group', 'private'] }, linked_entry_id: { type: 'string' }, allow_duplicate: { type: 'boolean' }, confirm: { type: 'boolean' } } } },
] as const;

function itemView(s: Snapshot, i: DebtItem) {
  return { ref: i.ref, source: i.source === 'shared' ? 'gemeinsame Ausgabe' : 'manueller Posten', debtor: mName(s, i.debtor), creditor: mName(s, i.creditor), date: i.date, reason: i.reason, original: eur(i.original_cents), offset: eur(i.offset_cents), paid: eur(i.paid_cents), remaining: eur(i.remaining_cents), remaining_cents: i.remaining_cents, status: i.status, due_date: i.due_date, entry_id: i.entry_id };
}

export async function callTool(client: SupabaseClient, name: string, a: Args): Promise<ToolResult> {
  if (name === 'list_groups') { const g = await rpc<GroupSummary[]>(client, 'list_groups'); return { text: g.map(x => `${x.name} – ${x.id} (${x.role})`).join('\n') || 'Keine Gruppen.', data: g }; }
  const s = await groupSnapshot(client, a);
  const gid = s.group.id;

  if (name === 'search_entries') {
    const month = str(a.month) || currentMonth(); if (!MONTH.test(month)) throw new Error('month muss YYYY-MM sein.');
    const q = str(a.query)?.toLowerCase();
    const list = s.entries.filter(e => (a.include_archived || !e.archived_at) && (!a.kind || e.kind === a.kind) && (!a.scope || e.scope === a.scope) && (!int(a.amount_cents) || e.amount_cents === a.amount_cents) && (!str(a.date) || e.date === a.date) && (!q || `${e.title} ${e.category} ${e.notes}`.toLowerCase().includes(q))).slice(0, 50);
    return { text: list.length ? list.map(e => { const v = entryView(s, e, month); return `${v.title} · ${v.amount} · ${v.kind}/${v.scope} · ${v.date} · ${v.recurrence} · ${v.owner} · ${month}: ${v.payment.status} · id ${v.id}`; }).join('\n') : 'Keine passenden Buchungen.', data: list.map(e => entryView(s, e, month)) };
  }

  if (name === 'save_entry') {
    const old = str(a.id) ? s.entries.find(e => e.id === a.id) : undefined;
    if (str(a.id) && !old) throw new Error('Buchung mit dieser id nicht gefunden.');
    const kind = (a.kind ?? old?.kind) as Entry['kind'] | undefined; const scope = (a.scope ?? old?.scope ?? 'personal') as Entry['scope'];
    const title = str(a.title) ?? old?.title; const amount = int(a.amount_cents) ?? old?.amount_cents; const date = str(a.date) ?? old?.date;
    const missing = [!kind && 'kind (Einnahme/Ausgabe)', !title && 'title', !amount && 'amount_cents', !date && 'date'].filter(Boolean) as string[];
    if (date && !DATE.test(date)) missing.push('date im Format YYYY-MM-DD');
    let shares = old?.shares || []; let allocation: Entry['allocation_mode'] = old?.allocation_mode || 'selected';
    const split = a.split as { equal?: string[]; shares?: { member: string; amount_cents: number }[]; all?: boolean } | undefined;
    if (scope === 'shared' && amount) {
      if (split?.all) { allocation = 'all'; shares = []; }
      else if (split?.equal?.length) { allocation = 'selected'; shares = splitEqual(amount, split.equal.map(n => member(s, n, 'Aufteilung'))); }
      else if (split?.shares?.length) { allocation = 'selected'; shares = split.shares.map(x => ({ member_id: member(s, x.member, 'Aufteilung'), amount_cents: x.amount_cents })); if (shares.reduce((t, x) => t + x.amount_cents, 0) !== amount) missing.push('Anteile müssen genau den Gesamtbetrag ergeben'); }
      else if (!old) missing.push('split (Aufteilung der gemeinsamen Ausgabe)');
    }
    const target = str(a.for_member) ? member(s, a.for_member, 'for_member') : undefined;
    const entry = { ...(old || {}), id: old?.id, version: old?.version, kind, scope, title, category: str(a.category) ?? old?.category ?? '', notes: typeof a.notes === 'string' ? a.notes : old?.notes ?? '', visibility: (a.visibility ?? old?.visibility ?? (scope === 'shared' ? 'group' : 'private')) as Entry['visibility'],
      amount_cents: amount, date, recurrence: (a.recurrence ?? old?.recurrence ?? 'once') as Entry['recurrence'], end_date: str(a.end_date) ?? old?.end_date ?? null, installment_count: int(a.installment_count) ?? old?.installment_count ?? 1, allocation_mode: allocation, shares, ...(target && !old ? { target_member_id: target } : {}) };
    const owner = old?.owner_member_id || target || s.me;
    const dupes = old ? [] : s.entries.filter(e => !e.archived_at && e.kind === kind && e.amount_cents === amount && e.date === date && e.owner_member_id === owner && (e.title.toLowerCase() === title?.toLowerCase() || e.title.startsWith('Private')));
    const preview = `${old ? 'Änderung' : 'Neue Buchung'}: ${kind === 'income' ? 'Einnahme' : 'Ausgabe'} „${title ?? '?'}“ · ${amount ? eur(amount) : '?'} · ${date ?? '?'} · ${entry.recurrence} · ${scope === 'shared' ? `gemeinsam (${allocation === 'all' ? 'alle Mitglieder' : shares.map(x => `${mName(s, x.member_id)} ${eur(x.amount_cents)}`).join(', ')})` : `persönlich (${mName(s, owner)}, ${entry.visibility})`}${entry.category ? ` · Kategorie ${entry.category}` : ''}${entry.notes ? ` · Notiz: ${entry.notes}` : ''}`;
    if (missing.length) return { text: `${preview}\nFehlende/ungültige Angaben: ${missing.join('; ')}. Bitte gezielt nachfragen; nichts gespeichert.`, isError: true };
    if (dupes.length && !a.allow_duplicate) return { text: `${preview}\nMögliche Dublette – bereits vorhanden: ${dupes.map(d => `${d.title} (${d.id})`).join(', ')}. Nichts gespeichert. Nur mit allow_duplicate:true erneut anlegen.`, data: dupes.map(d => entryView(s, d, date!.slice(0, 7))) };
    if (a.confirm !== true) return { text: `VORSCHAU (nicht gespeichert):\n${preview}\nZum Speichern mit confirm:true erneut aufrufen.` };
    const before = new Set(s.entries.map(e => e.id));
    const after = await rpc<Snapshot>(client, 'save_entry', { group_id: gid, entry });
    const fresh = await rpc<Snapshot>(client, 'get_group', { group_id: gid });
    const saved = old ? fresh.entries.find(e => e.id === old.id) : fresh.entries.find(e => !before.has(e.id) && e.amount_cents === amount && e.date === date) || after.entries.find(e => !before.has(e.id));
    if (!saved) return { text: 'Speichern gemeldet, aber Rücklesen fand den Eintrag nicht. Bitte in der App prüfen.', isError: true };
    return { text: `Gespeichert und zurückgelesen: ${saved.title} · ${eur(saved.amount_cents)} · ${saved.date} · id ${saved.id} (Version ${saved.version})`, data: entryView(fresh, saved, saved.date.slice(0, 7)) };
  }

  if (name === 'record_payment') {
    const e = s.entries.find(x => x.id === a.entry_id); if (!e) throw new Error('Buchung nicht gefunden – bitte zuerst search_entries.');
    const date = str(a.date) || today(); if (!DATE.test(date)) throw new Error('date muss YYYY-MM-DD sein.');
    const period = str(a.period); if (!period || !MONTH.test(period)) return { text: `Bitte Budgetmonat (period, YYYY-MM) angeben. Zahlungsdatum ${date}; Fälligkeit der Buchung ${e.date}.`, isError: true };
    const st = payStatus(s, e, period);
    if (!st.due) return { text: `„${e.title}“ ist im Budgetmonat ${period} nicht fällig. Nichts gespeichert.`, isError: true };
    const occs = occurrencesForMonth(e, period, s.membership_periods);
    const occurrence_id = str(a.occurrence_id) || (occs.length === 1 ? occs[0].occurrence_id : undefined);
    if (occs.length > 1 && !occurrence_id && e.recurrence !== 'weekly') return { text: `Mehrere Fälligkeiten in ${period}; bitte occurrence_id wählen: ${occs.map(o => `${o.occurrence_id} (${o.date}, ${eur(o.amount_cents)})`).join(', ')}`, isError: true };
    const amount = int(a.amount_cents) ?? st.outstanding;
    if (amount <= 0 || amount > st.outstanding) return { text: `Betrag ungültig. Offen in ${period}: ${eur(st.outstanding)} (Status: ${st.status}).`, isError: true };
    const preview = `Zahlung ${eur(amount)} auf „${e.title}“ · Budgetmonat ${period} · gezahlt am ${date} · danach ${amount === st.outstanding ? 'bezahlt' : `teilweise bezahlt, Rest ${eur(st.outstanding - amount)}`}`;
    if (a.confirm !== true) return { text: `VORSCHAU (nicht gespeichert):\n${preview}` };
    const me = s.members.find(m => m.id === s.me)?.user_id;
    await rpc(client, 'add_payment', { group_id: gid, entry_id: e.id, amount_cents: amount, date, period, ...(occurrence_id ? { occurrence_id } : {}), request_id: stableUuid('pay', me, e.id, period, occurrence_id, amount, date, ...(str(a.repeat_key) ? [a.repeat_key] : [])) });
    const fresh = await rpc<Snapshot>(client, 'get_group', { group_id: gid });
    const v = payStatus(fresh, fresh.entries.find(x => x.id === e.id)!, period);
    if (v.paid === st.paid) return { text: `Diese Zahlung war schon erfasst. Nichts doppelt gebucht (gezahlt ${eur(v.paid)} von ${eur(v.due)}). Für eine zweite gleiche Zahlung repeat_key setzen.`, data: v };
    return { text: `Gespeichert und zurückgelesen: ${e.title} · ${period}: ${v.status} (gezahlt ${eur(v.paid)} von ${eur(v.due)})`, data: v };
  }

  if (name === 'void_payment') {
    const e = s.entries.find(x => x.id === a.entry_id); if (!e) throw new Error('Buchung nicht gefunden – bitte zuerst search_entries.');
    const mine = s.payments.filter(p => p.entry_id === e.id && !p.voided_at && p.member_id === s.me);
    const p = str(a.payment_id) ? mine.find(x => x.id === a.payment_id) : mine.length === 1 ? mine[0] : undefined;
    if (!p) return { text: mine.length ? `Bitte payment_id wählen: ${mine.map(x => `${x.id} (${eur(x.amount_cents)}, Budgetmonat ${x.period}, gezahlt ${x.date})`).join(', ')}` : `Keine stornierbare eigene Zahlung auf „${e.title}“.`, isError: !mine.length };
    const preview = `Storno: Zahlung ${eur(p.amount_cents)} auf „${e.title}“ · Budgetmonat ${p.period} · gezahlt ${p.date}. Die Buchung bleibt bestehen, Status danach neu berechnet.`;
    if (a.confirm !== true) return { text: `VORSCHAU (nicht gespeichert):\n${preview}` };
    await rpc(client, 'void_payment', { group_id: gid, payment_id: p.id });
    const fresh = await rpc<Snapshot>(client, 'get_group', { group_id: gid });
    const voided = fresh.payments.find(x => x.id === p.id)?.voided_at;
    return voided ? { text: `Storniert und zurückgelesen: ${preview.replace('Storno: ', '')} Neuer Status ${p.period}: ${payStatus(fresh, fresh.entries.find(x => x.id === e.id)!, p.period).status}` } : { text: 'Storno gemeldet, aber beim Rücklesen nicht bestätigt. Bitte in der App prüfen.', isError: true };
  }

  const items = debtItems(s);
  if (name === 'debts_overview') {
    const who = str(a.person) ? member(s, a.person, 'person') : undefined;
    const rel = items.filter(i => (a.include_settled || i.remaining_cents > 0) && (!who || i.debtor === who || i.creditor === who));
    const pairs = pairSummaries(rel).filter(p => !who || p.a === who || p.b === who);
    const lines = pairs.map(p => `${mName(s, p.a)} → ${mName(s, p.b)}: ${eur(p.a_owes_b)} · ${mName(s, p.b)} → ${mName(s, p.a)}: ${eur(p.b_owes_a)} · netto: ${p.net_from ? `${mName(s, p.net_from)} zahlt ${mName(s, p.net_to!)} ${eur(p.net_cents)}` : 'ausgeglichen'}${p.offsettable_cents ? ` · verrechenbar ${eur(p.offsettable_cents)}` : ''}`);
    return { text: (lines.join('\n') || 'Keine offenen Posten.') + '\n\nPosten:\n' + rel.map(i => `${i.date} · ${mName(s, i.debtor)} → ${mName(s, i.creditor)} · ${i.reason} · ursprünglich ${eur(i.original_cents)} · Rest ${eur(i.remaining_cents)} · ${i.status}${i.due_date ? ` · fällig ${i.due_date}` : ''} · ref ${i.ref}`).join('\n'), data: { pairs, items: rel.map(i => itemView(s, i)) } };
  }

  if (name === 'offset_preview' || name === 'apply_offset') {
    const pa = str(a.person_a) ? member(s, a.person_a, 'person_a') : s.me; const pb = member(s, a.person, 'person');
    const p = offsetProposal(items, pa, pb);
    if (!p) return { text: `Zwischen ${mName(s, pa)} und ${mName(s, pb)} gibt es keine gegenseitigen offenen Posten zum Verrechnen.` };
    const desc = `Verrechnung ${eur(p.amount_cents)} zwischen ${mName(s, pa)} und ${mName(s, pb)} (kein Geldfluss).\nBetroffene Posten:\n${p.items.map(x => { const i = items.find(y => y.ref === x.ref)!; return `- ${mName(s, i.debtor)} → ${mName(s, i.creditor)} · ${i.reason} (${i.date}) · Rest ${eur(i.remaining_cents)} − ${eur(x.amount_cents)} = ${eur(i.remaining_cents - x.amount_cents)}`; }).join('\n')}\nDanach: ${p.remaining_from ? `${mName(s, p.remaining_from)} zahlt ${mName(s, p.remaining_to!)} noch ${eur(p.remaining_cents)} nach Verrechnung` : 'ausgeglichen'}.`;
    if (name === 'offset_preview' || a.confirm !== true) return { text: `VORSCHAU (nicht gespeichert):\n${desc}`, data: p };
    if (a.expected_amount_cents !== p.amount_cents) return { text: `Der aktuelle Vorschlag weicht ab (jetzt ${eur(p.amount_cents)}). Bitte erneut zeigen und bestätigen lassen.\n${desc}`, isError: true };
    const date = str(a.date) || today();
    await rpc(client, 'add_offset', { group_id: gid, member_a: pa, member_b: pb, items: p.items, date, request_id: stableUuid('offset', s.revision, pa, pb, p.items) });
    const fresh = await rpc<Snapshot>(client, 'get_group', { group_id: gid });
    const pair = pairSummaries(debtItems(fresh)).find(x => [x.a, x.b].sort().join() === [pa, pb].sort().join());
    return { text: `Verrechnung gespeichert und zurückgelesen. ${pair?.net_from ? `${mName(fresh, pair.net_from)} schuldet ${mName(fresh, pair.net_to!)} noch ${eur(pair.net_cents)}.` : 'Beide Seiten ausgeglichen.'}`, data: pair };
  }

  if (name === 'record_debt_payment') {
    const amount = int(a.amount_cents); if (!amount || amount <= 0) throw new Error('amount_cents fehlt.');
    const date = str(a.date) || today(); if (!DATE.test(date)) throw new Error('date muss YYYY-MM-DD sein.');
    const me = s.members.find(m => m.id === s.me)?.user_id;
    if (str(a.debt_ref)) {
      const i = items.find(x => x.ref === a.debt_ref); if (!i) throw new Error('Posten nicht gefunden.');
      if (amount > i.remaining_cents) return { text: `Betrag übersteigt den Rest ${eur(i.remaining_cents)}.`, isError: true };
      const preview = `Zahlung ${eur(amount)} von ${mName(s, i.debtor)} an ${mName(s, i.creditor)} am ${date} auf „${i.reason}“ · danach Rest ${eur(i.remaining_cents - amount)}`;
      if (a.confirm !== true) return { text: `VORSCHAU (nicht gespeichert):\n${preview}` };
      await rpc(client, 'add_debt_payment', { group_id: gid, debt_ref: i.ref, amount_cents: amount, date, request_id: stableUuid('debtpay', me, i.ref, amount, date) });
    } else {
      if (!str(a.to_person) === !str(a.from_person)) throw new Error('Bitte genau eine Person angeben: to_person (du hast gezahlt) oder from_person (du hast Geld bekommen).');
      const received = !!str(a.from_person), other = member(s, received ? a.from_person : a.to_person, 'Person'); if (other === s.me) throw new Error('Es muss eine andere Person sein.');
      const from = received ? other : s.me, to = received ? s.me : other;
      const open = items.filter(i => i.debtor === from && i.creditor === to).reduce((t, i) => t + i.remaining_cents, 0);
      const preview = `Zahlung ${eur(amount)} von ${mName(s, from)} an ${mName(s, to)} am ${date} (tatsächlicher Geldfluss). Offen vorher: ${eur(open)} → danach ${eur(Math.max(0, open - amount))}${amount > open ? ` (Überzahlung ${eur(amount - open)})` : ''}`;
      if (a.confirm !== true) return { text: `VORSCHAU (nicht gespeichert):\n${preview}` };
      await rpc(client, 'add_settlement', { group_id: gid, ...(received ? { from_member_id: from } : {}), to_member_id: to, amount_cents: amount, date, request_id: stableUuid('settle', me, ...(received ? [from] : []), to, amount, date) });
    }
    const fresh = await rpc<Snapshot>(client, 'get_group', { group_id: gid });
    return { text: 'Zahlung gespeichert und zurückgelesen.\n' + pairSummaries(debtItems(fresh)).filter(p => p.a === fresh.me || p.b === fresh.me).map(p => p.net_from ? `${mName(fresh, p.net_from)} → ${mName(fresh, p.net_to!)}: ${eur(p.net_cents)}` : `${mName(fresh, p.a)}/${mName(fresh, p.b)} ausgeglichen`).join('\n') };
  }

  if (name === 'save_debt') {
    const side = (v: unknown) => { const n = str(v); if (!n) throw new Error('Schuldner/Gläubiger fehlt.'); const m = ['ich', 'mir', 'mich'].includes(n.toLowerCase()) ? s.members.find(x => x.id === s.me) : s.members.find(x => x.name.toLowerCase() === n.toLowerCase() || x.id === n); return m ? { member_id: m.id, name: null } : { member_id: null, name: n }; };
    const d = side(a.debtor), c = side(a.creditor);
    const amount = int(a.amount_cents), date = str(a.date), reason = str(a.reason);
    const missing = [!amount && 'amount_cents', !(date && DATE.test(date)) && 'date', !reason && 'reason'].filter(Boolean);
    if (missing.length) return { text: `Fehlende Angaben: ${missing.join(', ')}. Nichts gespeichert.`, isError: true };
    const dupes = (s.debts || []).filter(x => !x.archived_at && x.amount_cents === amount && x.date === date && (x.debtor_member_id ?? x.debtor_name) === (d.member_id ?? d.name) && (x.creditor_member_id ?? x.creditor_name) === (c.member_id ?? c.name));
    const label = (p: { member_id: string | null; name: string | null }) => p.member_id ? mName(s, p.member_id) : `${p.name} (extern)`;
    const preview = `Offener Posten: ${label(d)} schuldet ${label(c)} ${eur(amount!)} · ${date} · Anlass „${reason}“${str(a.due_date) ? ` · Rückzahlung bis ${a.due_date}` : ' · ohne Rückzahlungstermin'}${str(a.linked_entry_id) ? ` · verknüpft mit Buchung ${a.linked_entry_id}` : ''}`;
    if (dupes.length && !a.allow_duplicate) return { text: `${preview}\nMögliche Dublette: ${dupes.map(x => `${x.reason} (${x.id})`).join(', ')}. Nichts gespeichert.` };
    if (a.confirm !== true) return { text: `VORSCHAU (nicht gespeichert):\n${preview}` };
    const me = s.members.find(m => m.id === s.me)?.user_id;
    const before = new Set((s.debts || []).map(x => x.id));
    await rpc(client, 'save_debt', { group_id: gid, request_id: stableUuid('debt', me, d, c, amount, date, reason, a.linked_entry_id), debt: { debtor_member_id: d.member_id, debtor_name: d.name, creditor_member_id: c.member_id, creditor_name: c.name, amount_cents: amount, date, reason, due_date: str(a.due_date) || null, notes: typeof a.notes === 'string' ? a.notes : '', visibility: a.visibility === 'private' ? 'private' : 'group', linked_entry_id: str(a.linked_entry_id) || null } });
    const fresh = await rpc<Snapshot>(client, 'get_group', { group_id: gid });
    const saved = (fresh.debts || []).find(x => !before.has(x.id));
    return saved ? { text: `Gespeichert und zurückgelesen: ${preview.replace('Offener Posten: ', '')} · ref debt:${saved.id}`, data: saved } : { text: 'Keine neue Zeile gefunden (evtl. bereits zuvor gespeichert – Wiederholung). Bitte debts_overview prüfen.', isError: true };
  }
  throw new Error(`Unbekanntes Werkzeug: ${name}`);
}
