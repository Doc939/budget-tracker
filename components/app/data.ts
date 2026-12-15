// Ableitungen für die Anzeige. Beträge kommen ausschließlich aus lib/domain und lib/debts.
import { entryOutstanding, occurrenceOutstanding, occurrencesForMonth, recurrenceIntervalMonths } from '../../lib/domain';
import { debtItems, offsetProposal, pairSummaries, type DebtItem, type OffsetProposal } from '../../lib/debts';
import type { Contribution, Entry, Goal, MonthSummary, Share, Snapshot } from '../../lib/types';
import { eur, shiftMonth, today } from './kit';

/** Eine Zeile je Posten und Monat. Wochentermine sind zusammengefasst, `next` ist der offene Betrag des nächsten Termins. */
export interface Line { key: string; entry: Entry; period: string; occurrenceId?: string; date: string; amount: number; rest: number; next: number; info: string; shares: Share[] }
export function monthLines(s: Snapshot, summary: Pick<MonthSummary, 'occurrences'>): Line[] {
  const lines: Line[] = []; const seen = new Set<string>();
  for (const o of summary.occurrences) {
    const entry = s.entries.find(e => e.id === o.entry_id); if (!entry) continue;
    if (entry.recurrence === 'weekly') {
      if (seen.has(entry.id)) continue; seen.add(entry.id);
      const all = summary.occurrences.filter(x => x.entry_id === entry.id);
      const open = all.find(x => occurrenceOutstanding(s, entry, x) > 0), current = open || all.at(-1)!;
      const shares = all.flatMap(x => x.shares).reduce<Share[]>((list, share) => { const known = list.find(x => x.member_id === share.member_id); if (known) known.amount_cents += share.amount_cents; else list.push({ ...share }); return list; }, []);
      lines.push({ key: entry.id, entry, period: o.period, date: current.date, amount: all.reduce((sum, x) => sum + x.amount_cents, 0), rest: entryOutstanding(s, entry, o.period), next: open ? occurrenceOutstanding(s, entry, open) : 0, info: `${all.length} × ${eur(entry.amount_cents)}`, shares });
      continue;
    }
    const rest = occurrenceOutstanding(s, entry, o);
    lines.push({ key: entry.id + (o.occurrence_id || ''), entry, period: o.period, occurrenceId: o.occurrence_id, date: o.date, amount: o.amount_cents, rest, next: rest, info: o.installment_count > 1 ? `Rate ${o.installment} von ${o.installment_count}` : '', shares: o.shares });
  }
  return lines.sort((a, b) => a.date.localeCompare(b.date) || a.entry.title.localeCompare(b.entry.title));
}

export interface Pair { id: string; external: boolean; iOwe: number; theyOwe: number; surplus: number; net: number; items: DebtItem[]; offset: OffsetProposal | null }
/** Stand zwischen mir und jeder anderen Person. net > 0: ich bekomme Geld. */
export function myPairs(s: Snapshot): { pairs: Pair[]; items: DebtItem[] } {
  const extra: { from: string; to: string; amount_cents: number; date: string }[] = [];
  const items = debtItems(s, extra), ids = new Set<string>();
  for (const p of pairSummaries(items)) if (p.a === s.me) ids.add(p.b); else if (p.b === s.me) ids.add(p.a);
  for (const x of extra) if (x.from === s.me) ids.add(x.to); else if (x.to === s.me) ids.add(x.from);
  const pairs = [...ids].map(id => {
    const open = items.filter(i => i.remaining_cents > 0 && (i.debtor === s.me && i.creditor === id || i.creditor === s.me && i.debtor === id));
    const total = (side: 'debtor' | 'creditor') => open.filter(i => i[side] === s.me).reduce((sum, i) => sum + i.remaining_cents, 0);
    const iOwe = total('debtor'), theyOwe = total('creditor');
    const surplus = extra.reduce((sum, x) => sum + (x.from === s.me && x.to === id ? x.amount_cents : x.to === s.me && x.from === id ? -x.amount_cents : 0), 0);
    return { id, external: id.startsWith('ext:'), iOwe, theyOwe, surplus, net: theyOwe - iOwe + surplus, items: open, offset: offsetProposal(items, s.me, id) };
  }).filter(p => p.net || p.items.length);
  return { pairs: pairs.sort((a, b) => Math.abs(b.net) - Math.abs(a.net)), items };
}

export const contributions = (s: Snapshot): Contribution[] => s.contributions.filter(c => !c.voided_at);
export const savedFor = (s: Snapshot, g: Goal) => {
  const own = contributions(s).filter(c => c.goal_id === g.id && (!g.linked_entry_id || c.cycle_period === g.cycle_period)).reduce((sum, c) => sum + c.amount_cents, 0);
  return g.linked_entry_id ? Math.max(0, g.carryover_cents || 0) + own : own;
};
export const activeGoals = (s: Snapshot) => s.goals.filter(g => !g.archived_at);

const hasPayments = (s: Snapshot, e: Entry) => s.payments.some(p => p.entry_id === e.id && !p.voided_at);
const hasGoal = (s: Snapshot, e: Entry) => s.goals.some(g => g.linked_entry_id === e.id && !g.archived_at);
const startedEarlier = (e: Entry) => (e.recurrence !== 'once' || e.installment_count > 1) && e.date.slice(0, 7) < today().slice(0, 7);
/** Dieselben Grenzen wie in der Datenbank, damit die App nichts anbietet, was dort abgelehnt wird. */
export function rights(s: Snapshot, e: Entry) {
  const role = s.members.find(m => m.id === s.me)?.role, admin = role === 'owner' || role === 'manager', own = e.owner_member_id === s.me;
  const manage = own || admin && e.scope === 'shared', active = !e.archived_at;
  const linkedDebt = (s.debts || []).some(d => d.linked_entry_id === e.id && !d.archived_at);
  return {
    own, locked: hasPayments(s, e) || hasGoal(s, e) || startedEarlier(e), pay: e.scope === 'shared' || own, edit: active && (own || admin),
    end: active && manage && (e.recurrence !== 'once' || e.installment_count > 1 || !!e.payment_schedule?.length),
    remove: active && manage && !hasPayments(s, e) && !hasGoal(s, e) && !linkedDebt && !startedEarlier(e),
    resume: !active && manage && e.archive_reason === 'manual' && Date.parse(e.archived_at!) > Date.now(),
  };
}
/** Nächster Termin nach dem laufenden Monat, für „neuer Betrag ab …“. */
export function nextDateAfterThisMonth(s: Snapshot, e: Entry): string | null {
  let month = shiftMonth(today().slice(0, 7), 1);
  for (let i = 0; i < 13; i++) { const o = occurrencesForMonth(e, month, s.membership_periods)[0]; if (o) return o.date; month = shiftMonth(month, 1); }
  return null;
}
export function nextOpenOccurrence(s: Snapshot, e: Entry) {
  let period = e.date.slice(0, 7); const step = recurrenceIntervalMonths(e.recurrence) || 1;
  for (let i = 0; i < 1200; i++) { const o = occurrencesForMonth(e, period, s.membership_periods)[0]; if (o && entryOutstanding(s, e, period) > 0) return o; period = shiftMonth(period, step); }
  return null;
}
export const added = <T extends { id: string }>(before: T[] | undefined, after: T[] | undefined) => (after || []).filter(x => !(before || []).some(y => y.id === x.id));
