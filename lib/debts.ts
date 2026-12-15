// Schulden & Ausgleich: reine Berechnung aus dem Snapshot (ganze Cent).
// Quellen: (1) Forderungen aus gemeinsamen Ausgaben (Zahler finanziert Anteile anderer),
// (2) manuelle Schuldposten. Verrechnungen reduzieren Posten ohne Geldfluss,
// Zahlungen (Settlements / debt_payments) sind tatsächliche Geldflüsse.
import { occurrencesForMonth, splitWeighted, weeklyPaymentShares } from './domain';
import type { Share, Snapshot } from './types';

export type DebtStatus = 'offen' | 'teilweise beglichen' | 'beglichen';
export interface DebtItem {
  ref: string; source: 'shared' | 'manual';
  debtor: string; creditor: string; // Mitglieds-ID oder "ext:Name"
  date: string; reason: string; due_date: string | null;
  original_cents: number; offset_cents: number; paid_cents: number; remaining_cents: number; status: DebtStatus;
  entry_id?: string; debt_id?: string;
}
export interface PairSummary { a: string; b: string; a_owes_b: number; b_owes_a: number; net_from: string | null; net_to: string | null; net_cents: number; offsettable_cents: number }
export interface OffsetProposal { member_a: string; member_b: string; amount_cents: number; items: { ref: string; amount_cents: number }[]; remaining_from: string | null; remaining_to: string | null; remaining_cents: number }

const party = (memberId: string | null, name: string | null) => memberId || `ext:${name || 'Extern'}`;
const statusOf = (original: number, remaining: number): DebtStatus => remaining <= 0 ? 'beglichen' : remaining < original ? 'teilweise beglichen' : 'offen';

/** `surplus` sammelt auf Wunsch Erstattungen, denen kein offener Posten (mehr) gegenübersteht. */
export function debtItems(snapshot: Snapshot, surplus?: { from: string; to: string; amount_cents: number; date: string }[]): DebtItem[] {
  const debts = (snapshot.debts || []).filter(d => !d.archived_at);
  const linked = new Set(debts.filter(d => d.linked_entry_id && d.debtor_member_id && d.creditor_member_id).map(d => `${d.linked_entry_id}|${d.debtor_member_id}|${d.creditor_member_id}`));
  const raw: Omit<DebtItem, 'offset_cents' | 'paid_cents' | 'remaining_cents' | 'status'>[] = [];
  for (const entry of snapshot.entries.filter(e => e.scope === 'shared' && e.kind === 'expense')) {
    const groups = new Map<string, { period: string; occurrenceId?: string }>();
    for (const p of snapshot.payments.filter(p => p.entry_id === entry.id && !p.voided_at)) groups.set(p.occurrence_id || p.period, { period: p.period, occurrenceId: p.occurrence_id });
    for (const [key, { period, occurrenceId }] of groups) {
      const occ = occurrencesForMonth(entry, period, snapshot.membership_periods).find(o => occurrenceId ? o.occurrence_id === occurrenceId : !o.occurrence_id);
      if (!occ || !occ.shares.some(s => s.amount_cents > 0)) continue;
      const payments = snapshot.payments.filter(p => p.entry_id === entry.id && p.period === period && (occurrenceId ? p.occurrence_id === occurrenceId : !p.occurrence_id) && !p.voided_at);
      const byPayer = new Map<string, { amount: number; date: string }>();
      const weekly = new Map<string, Share[]>();
      if (entry.recurrence === 'weekly') for (const { payment, shares } of weeklyPaymentShares(snapshot, entry, period)) weekly.set(payment.member_id, [...(weekly.get(payment.member_id) || []), ...shares].reduce<Share[]>((list, share) => { const known = list.find(s => s.member_id === share.member_id); if (known) known.amount_cents += share.amount_cents; else list.push({ ...share }); return list; }, []));
      for (const p of payments) { const cur = byPayer.get(p.member_id); byPayer.set(p.member_id, { amount: (cur?.amount || 0) + p.amount_cents, date: cur && cur.date < p.date ? cur.date : p.date }); }
      for (const [payer, { amount, date }] of byPayer) {
        // Der Zahler finanziert die Anteile aller anderen proportional zu den vereinbarten Anteilen.
        const parts = weekly.get(payer) || splitWeighted(amount, occ.shares.map(s => ({ member_id: s.member_id, weight: s.amount_cents })));
        for (const part of parts) {
          if (part.member_id === payer || part.amount_cents <= 0) continue;
          if (linked.has(`${entry.id}|${part.member_id}|${payer}`)) continue; // manueller Posten ersetzt die automatische Forderung
          raw.push({ ref: `shared:${entry.id}:${key}:${payer}:${part.member_id}`, source: 'shared', debtor: part.member_id, creditor: payer, date, reason: entry.title, due_date: null, original_cents: part.amount_cents, entry_id: entry.id });
        }
      }
    }
  }
  for (const d of debts) raw.push({ ref: `debt:${d.id}`, source: 'manual', debtor: party(d.debtor_member_id, d.debtor_name), creditor: party(d.creditor_member_id, d.creditor_name), date: d.date, reason: d.reason, due_date: d.due_date, original_cents: d.amount_cents, debt_id: d.id, entry_id: d.linked_entry_id || undefined });
  raw.sort((x, y) => x.date.localeCompare(y.date) || x.ref.localeCompare(y.ref));

  const offsetBy = new Map<string, number>(); const paidBy = new Map<string, number>();
  for (const o of (snapshot.offsets || []).filter(o => !o.voided_at)) for (const i of o.items) offsetBy.set(i.ref, (offsetBy.get(i.ref) || 0) + i.amount_cents);
  for (const s of snapshot.settlements.filter(s => !s.voided_at && s.debt_ref)) paidBy.set(s.debt_ref!, (paidBy.get(s.debt_ref!) || 0) + s.amount_cents);
  for (const p of (snapshot.debt_payments || []).filter(p => !p.voided_at)) paidBy.set(p.debt_ref, (paidBy.get(p.debt_ref) || 0) + p.amount_cents);
  const items: DebtItem[] = raw.map(r => { const offset = offsetBy.get(r.ref) || 0; const paid = paidBy.get(r.ref) || 0; const remaining = Math.max(0, r.original_cents - offset - paid); return { ...r, offset_cents: offset, paid_cents: paid, remaining_cents: remaining, status: statusOf(r.original_cents, remaining) }; });
  // Nicht zugeordnete Zahlungen zwischen zwei Mitgliedern: älteste offene Posten zuerst.
  for (const s of snapshot.settlements.filter(s => !s.voided_at && !s.debt_ref).sort((a, b) => a.date.localeCompare(b.date))) {
    let left = s.amount_cents;
    for (const item of items) {
      if (left <= 0) break;
      if (item.debtor !== s.from_member_id || item.creditor !== s.to_member_id || item.remaining_cents <= 0) continue;
      const use = Math.min(left, item.remaining_cents); item.paid_cents += use; item.remaining_cents -= use; left -= use; item.status = statusOf(item.original_cents, item.remaining_cents);
    }
    if (left > 0) surplus?.push({ from: s.from_member_id, to: s.to_member_id, amount_cents: left, date: s.date });
  }
  return items;
}

export function pairSummaries(items: DebtItem[]): PairSummary[] {
  const map = new Map<string, PairSummary>();
  for (const i of items.filter(i => i.remaining_cents > 0)) {
    const [a, b] = [i.debtor, i.creditor].sort();
    const key = `${a}|${b}`;
    const row = map.get(key) || { a, b, a_owes_b: 0, b_owes_a: 0, net_from: null, net_to: null, net_cents: 0, offsettable_cents: 0 };
    if (i.debtor === a) row.a_owes_b += i.remaining_cents; else row.b_owes_a += i.remaining_cents;
    map.set(key, row);
  }
  return [...map.values()].map(r => {
    const diff = r.a_owes_b - r.b_owes_a;
    const external = r.a.startsWith('ext:') || r.b.startsWith('ext:');
    return { ...r, net_from: diff > 0 ? r.a : diff < 0 ? r.b : null, net_to: diff > 0 ? r.b : diff < 0 ? r.a : null, net_cents: Math.abs(diff), offsettable_cents: external ? 0 : Math.min(r.a_owes_b, r.b_owes_a) };
  });
}

// Vorschlag: beide Richtungen um denselben Betrag reduzieren, älteste Posten zuerst.
export function offsetProposal(items: DebtItem[], a: string, b: string): OffsetProposal | null {
  const ab = items.filter(i => i.debtor === a && i.creditor === b && i.remaining_cents > 0);
  const ba = items.filter(i => i.debtor === b && i.creditor === a && i.remaining_cents > 0);
  const sumAb = ab.reduce((s, i) => s + i.remaining_cents, 0); const sumBa = ba.reduce((s, i) => s + i.remaining_cents, 0);
  const amount = Math.min(sumAb, sumBa);
  if (amount <= 0 || a.startsWith('ext:') || b.startsWith('ext:')) return null;
  const take = (list: DebtItem[]) => { let left = amount; const out: { ref: string; amount_cents: number }[] = []; for (const i of list) { if (left <= 0) break; const use = Math.min(left, i.remaining_cents); out.push({ ref: i.ref, amount_cents: use }); left -= use; } return out; };
  const diff = sumAb - sumBa;
  return { member_a: a, member_b: b, amount_cents: amount, items: [...take(ab), ...take(ba)], remaining_from: diff > 0 ? a : diff < 0 ? b : null, remaining_to: diff > 0 ? b : diff < 0 ? a : null, remaining_cents: Math.abs(diff) };
}

export const partyName = (snapshot: Snapshot, id: string) => id.startsWith('ext:') ? id.slice(4) : snapshot.members.find(m => m.id === id)?.name || 'Unbekannt';
