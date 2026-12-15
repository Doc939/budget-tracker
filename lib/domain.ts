import type { Contribution, Entry, Goal, MembershipPeriod, MonthClosing, MonthSummary, Occurrence, Payment, Share, Snapshot, Transfer } from './types';

const MAX_CENTS = 100_000_000_000;
export function parseMoney(input: string): number {
  const normalized = input.trim().replace(/\s|€/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) throw new Error('Bitte einen positiven Betrag mit höchstens zwei Nachkommastellen eingeben.');
  const result = Math.round(Number(normalized) * 100);
  if (!Number.isSafeInteger(result) || result <= 0 || result > MAX_CENTS) throw new Error('Der Betrag ist ungültig.');
  return result;
}
export const formatMoney = (cents: number, currency = 'EUR') => new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100);
export const currentMonth = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit' }).format(new Date());
export function splitWeighted(total: number, weights: { member_id: string; weight: number }[]): Share[] {
  if (!Number.isSafeInteger(total) || total < 0 || !weights.length || new Set(weights.map(w => w.member_id)).size !== weights.length || weights.some(w => !Number.isFinite(w.weight) || w.weight < 0)) throw new Error('Ungültige Aufteilung.');
  const sum = weights.reduce((s, w) => s + w.weight, 0);
  if (sum <= 0) throw new Error('Mindestens ein Anteil muss größer als null sein.');
  const rows = weights.map((w, index) => ({ member_id: w.member_id, amount_cents: Math.floor(total * w.weight / sum), fraction: total * w.weight / sum % 1, index }));
  let remainder = total - rows.reduce((s, r) => s + r.amount_cents, 0);
  const order = [...rows].sort((a, b) => b.fraction - a.fraction || a.member_id.localeCompare(b.member_id));
  for (const row of order) { if (remainder-- <= 0) break; row.amount_cents++; }
  return rows.map(({ member_id, amount_cents }) => ({ member_id, amount_cents }));
}
export const splitEqual = (total: number, memberIds: string[]) => splitWeighted(total, memberIds.map(member_id => ({ member_id, weight: 1 })));
export function recurrenceIntervalMonths(recurrence: Entry['recurrence']): number { return recurrence === 'monthly' ? 1 : recurrence === 'quarterly' ? 3 : recurrence === 'semiannual' ? 6 : recurrence === 'yearly' ? 12 : 0; }
function monthIndex(month: string): number { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Ungültiger Monat.'); return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1; }
function dateInMonth(month: string, day: number): string { const [y, m] = month.split('-').map(Number); return `${month}-${String(Math.min(day, new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, '0')}`; }
function membersOnDate(periods: MembershipPeriod[] | undefined, date: string): string[] {
  return [...new Set((periods || []).filter(period => period.joined_at.slice(0, 10) <= date && (!period.left_at || period.left_at.slice(0, 10) >= date)).map(period => period.member_id))].sort();
}
function weeklyDates(entry: Entry, month: string): string[] {
  const dates: string[] = []; const end = [entry.end_date, entry.archived_at?.slice(0, 10)].filter(Boolean).sort()[0];
  const day = new Date(`${entry.date.slice(0, 10)}T12:00:00Z`);
  const gap = Math.floor((Date.parse(`${month}-01T12:00:00Z`) - day.getTime()) / 86_400_000);
  if (gap > 0) day.setUTCDate(day.getUTCDate() + Math.ceil(gap / 7) * 7);
  for (; day.toISOString().slice(0, 7) === month; day.setUTCDate(day.getUTCDate() + 7)) { const date = day.toISOString().slice(0, 10); if (end && date > end) break; dates.push(date); }
  return dates;
}
export function occurrencesForMonth(entry: Entry, month: string, membershipPeriods?: MembershipPeriod[]): Occurrence[] {
  if (entry.payment_schedule?.length) {
    const due = entry.payment_schedule
      .filter(item => item.date.slice(0, 7) === month)
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    if (!due.length) return [];
    if (entry.scope === 'shared' && entry.allocation_mode === 'all') {
      return due.map(item => {
        const memberIds = membersOnDate(membershipPeriods, item.date);
        const installment = entry.payment_schedule!.findIndex(candidate => candidate.id === item.id) + 1;
        return { entry_id: entry.id, occurrence_id: item.id, period: month, date: item.date, amount_cents: item.amount_cents, shares: memberIds.length ? splitEqual(item.amount_cents, memberIds) : [], installment, installment_count: entry.payment_schedule!.length };
      });
    }
    const originalShares = entry.scope === 'shared' ? entry.shares : [{ member_id: entry.owner_member_id, amount_cents: entry.amount_cents }];
    const remaining = originalShares.map(share => ({ ...share }));
    const allDue = entry.payment_schedule.slice().sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    return due.map((item, index) => {
      const scheduleIndex = allDue.findIndex(candidate => candidate.id === item.id);
      let shares: Share[] = [];
      for (let installment = 0; installment <= scheduleIndex; installment++) {
        const share = splitWeighted(allDue[installment].amount_cents, remaining.map(row => ({ member_id: row.member_id, weight: row.amount_cents })));
        for (let i = 0; i < remaining.length; i++) remaining[i].amount_cents -= share[i].amount_cents;
        shares = share;
      }
      return { entry_id: entry.id, occurrence_id: item.id, period: month, date: item.date, amount_cents: item.amount_cents, shares, installment: scheduleIndex + 1, installment_count: entry.payment_schedule!.length };
    });
  }
  const delta = monthIndex(month) - monthIndex(entry.date.slice(0, 7));
  if (delta < 0) return [];
  if (entry.recurrence === 'weekly') return weeklyDates(entry, month).map(date => {
    const memberIds = entry.allocation_mode === 'all' && entry.scope === 'shared' ? membersOnDate(membershipPeriods, date) : [];
    const shares = entry.scope !== 'shared' ? [{ member_id: entry.owner_member_id, amount_cents: entry.amount_cents }] : entry.allocation_mode !== 'all' ? entry.shares : memberIds.length ? splitEqual(entry.amount_cents, memberIds) : [];
    return { entry_id: entry.id, period: month, date, amount_cents: entry.amount_cents, shares, installment: 1, installment_count: 1 };
  });
  const count = Math.max(1, entry.installment_count || 1);
  const isInstallment = count > 1;
  const cadence = recurrenceIntervalMonths(entry.recurrence);
  if (isInstallment ? delta >= count : cadence === 0 ? delta !== 0 : delta % cadence !== 0) return [];
  const date = dateInMonth(month, Number(entry.date.slice(8, 10)));
  if (!isInstallment && (entry.end_date && date > entry.end_date || entry.recurrence !== 'once' && entry.archived_at && date > entry.archived_at.slice(0, 10))) return [];
  const step = isInstallment ? delta : 0;
  const base = Math.floor(entry.amount_cents / count);
  const amount = isInstallment ? base + (step < entry.amount_cents % count ? 1 : 0) : entry.amount_cents;
  if (entry.scope === 'shared' && entry.allocation_mode === 'all') {
    const memberIds = membersOnDate(membershipPeriods, date);
    return [{ entry_id: entry.id, period: month, date, amount_cents: amount, shares: memberIds.length ? splitEqual(amount, memberIds) : [], installment: isInstallment ? step + 1 : 1, installment_count: count }];
  }
  const originalShares = entry.scope === 'shared' ? entry.shares : [{ member_id: entry.owner_member_id, amount_cents: entry.amount_cents }];
  let shares = originalShares;
  if (isInstallment) {
    // Allocate each instalment from the still-unallocated member totals. Unlike
    // differencing rounded cumulative shares this can never create negative shares.
    const remaining = originalShares.map(s => ({ ...s }));
    for (let installment = 0; installment <= step; installment++) {
      const installmentAmount = base + (installment < entry.amount_cents % count ? 1 : 0);
      shares = splitWeighted(installmentAmount, remaining.map(s => ({ member_id: s.member_id, weight: s.amount_cents })));
      for (let i = 0; i < remaining.length; i++) remaining[i].amount_cents -= shares[i].amount_cents;
    }
  }
  return [{ entry_id: entry.id, period: month, date, amount_cents: amount, shares, installment: isInstallment ? step + 1 : 1, installment_count: count }];
}
export interface GoalPlanSummary { status: 'active' | 'reached' | 'overdue' | 'finished'; saved_cents: number; remaining_cents: number; months_remaining: number; current_month_required_cents: number; current_month_gap_cents: number; member_monthly_amounts: Share[]; future_months_remaining: number; future_monthly_required_cents: number; future_member_monthly_amounts: Share[]; configured_monthly_cents: number; shortfall_cents: number; surplus_cents: number }
export function calculateGoalPlan(goal: Goal, contributions: Contribution[], asOfDate: string): GoalPlanSummary | null {
  const plan = goal.monthly_plan;
  if (!plan || !plan.member_ids.length) return null;
  const memberIds = [...new Set(plan.member_ids)];
  const carryover = goal.linked_entry_id ? Math.max(0, goal.carryover_cents || 0) : 0;
  const relevant = contributions.filter(c => c.goal_id === goal.id && !c.voided_at && c.date.slice(0, 10) <= asOfDate && (!goal.linked_entry_id || c.cycle_period === goal.cycle_period));
  const saved = carryover + relevant.reduce((sum, c) => sum + c.amount_cents, 0);
  const remaining = Math.max(0, goal.target_cents - saved);
  const empty = { saved_cents: saved, remaining_cents: remaining, months_remaining: 0, current_month_required_cents: 0, current_month_gap_cents: 0, member_monthly_amounts: [], future_months_remaining: 0, future_monthly_required_cents: 0, future_member_monthly_amounts: [], configured_monthly_cents: 0, shortfall_cents: 0, surplus_cents: 0 };
  if (goal.linked_entry_id && goal.cycle_finished) return { ...empty, status: 'finished' };
  if (!remaining) return { ...empty, status: 'reached', member_monthly_amounts: memberIds.map(member_id => ({ member_id, amount_cents: 0 })) };
  if (!goal.due_date || goal.due_date.slice(0, 10) < asOfDate) return { ...empty, status: 'overdue' };
  const current = asOfDate.slice(0, 7);
  const months = Math.max(1, monthIndex(goal.due_date.slice(0, 7)) - monthIndex(current) + 1);
  const beforeMonth = carryover + relevant.filter(c => c.date.slice(0, 7) < current).reduce((sum, c) => sum + c.amount_cents, 0);
  const thisMonth = relevant.filter(c => c.date.slice(0, 7) === current);
  const savedThisMonth = thisMonth.reduce((sum, c) => sum + c.amount_cents, 0);
  const remainingAtMonthStart = Math.max(0, goal.target_cents - beforeMonth);
  const currentRequired = Math.ceil(remainingAtMonthStart / months);
  const currentGap = Math.max(0, currentRequired - savedThisMonth);
  const futureMonths = Math.max(0, months - 1);
  const futureRemaining = Math.max(0, remainingAtMonthStart - Math.max(currentRequired, savedThisMonth));
  const futureRequired = futureMonths ? Math.ceil(futureRemaining / futureMonths) : 0;
  const configuredAmounts = plan.mode === 'equal' ? splitEqual(currentRequired, memberIds) : memberIds.map(member_id => ({ member_id, amount_cents: plan.monthly_amounts?.find(amount => amount.member_id === member_id)?.amount_cents || 0 }));
  const futureAmounts = plan.mode === 'equal' ? futureMonths ? splitEqual(futureRequired, memberIds) : [] : futureMonths ? memberIds.map(member_id => ({ member_id, amount_cents: plan.monthly_amounts?.find(amount => amount.member_id === member_id)?.amount_cents || 0 })) : [];
  const configured = futureMonths ? futureAmounts.reduce((sum, share) => sum + share.amount_cents, 0) : 0;
  return { ...empty, status: 'active', months_remaining: months, current_month_required_cents: currentRequired, current_month_gap_cents: currentGap, member_monthly_amounts: configuredAmounts, future_months_remaining: futureMonths, future_monthly_required_cents: futureRequired, future_member_monthly_amounts: futureAmounts, configured_monthly_cents: configured, shortfall_cents: Math.max(0, futureRequired - configured), surplus_cents: Math.max(0, configured - futureRequired) };
}
export function occurrencePaid(snapshot: Snapshot, entryId: string, period: string, occurrenceId?: string): number { return snapshot.payments.filter(p => p.entry_id === entryId && p.period === period && (occurrenceId ? p.occurrence_id === occurrenceId : !p.occurrence_id) && !p.voided_at).reduce((s, p) => s + p.amount_cents, 0); }
export function entryOutstanding(snapshot: Snapshot, entry: Entry, period?: string, occurrenceId?: string): number {
  if (entry.payment_schedule?.length) {
    if (occurrenceId) {
      const due = entry.payment_schedule.find(item => item.id === occurrenceId);
      if (!due) return 0;
      return Math.max(0, due.amount_cents - occurrencePaid(snapshot, entry.id, due.date.slice(0, 7), due.id));
    }
    const payments = snapshot.payments.filter(p => p.entry_id === entry.id && !p.voided_at);
    if (period) {
      const due = entry.payment_schedule.filter(item => item.date.slice(0, 7) === period);
      return Math.max(0, due.reduce((sum, item) => sum + item.amount_cents - occurrencePaid(snapshot, entry.id, period, item.id), 0));
    }
    return Math.max(0, entry.amount_cents - payments.reduce((sum, payment) => sum + payment.amount_cents, 0));
  }
  // Wöchentliche Posten haben mehrere Termine je Monat, aber einen gemeinsamen Zahlungstopf.
  if (period) return Math.max(0, occurrencesForMonth(entry, period, snapshot.membership_periods).reduce((sum, occurrence) => sum + occurrence.amount_cents, 0) - occurrencePaid(snapshot, entry.id, period));
  if (entry.installment_count > 1 || entry.recurrence === 'once') return Math.max(0, entry.amount_cents - snapshot.payments.filter(p => p.entry_id === entry.id && !p.voided_at).reduce((s, p) => s + p.amount_cents, 0));
  return entryOutstanding(snapshot, entry, currentMonth());
}
/** Offener Betrag genau dieses Termins. Zahlungen auf Wochentermine decken die ältesten Termine zuerst. */
export function occurrenceOutstanding(snapshot: Snapshot, entry: Entry, occurrence: Occurrence): number {
  if (entry.recurrence !== 'weekly') return entryOutstanding(snapshot, entry, occurrence.period, occurrence.occurrence_id);
  let paid = occurrencePaid(snapshot, entry.id, occurrence.period);
  for (const item of occurrencesForMonth(entry, occurrence.period, snapshot.membership_periods)) {
    const rest = Math.max(0, item.amount_cents - paid); paid = Math.max(0, paid - item.amount_cents);
    if (item.date === occurrence.date) return rest;
  }
  return 0;
}
/** Ordnet Zahlungen auf Wochentermine der Reihe nach zu und liefert je Zahlung die getragenen Anteile. */
export function weeklyPaymentShares(snapshot: Snapshot, entry: Entry, period: string): { payment: Payment; shares: Share[] }[] {
  const open = occurrencesForMonth(entry, period, snapshot.membership_periods).filter(o => o.shares.some(s => s.amount_cents > 0)).map(o => ({ shares: o.shares, left: o.amount_cents }));
  return snapshot.payments.filter(p => p.entry_id === entry.id && p.period === period && !p.voided_at).sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)).map(payment => {
    let left = payment.amount_cents; const sums = new Map<string, number>();
    for (const slot of open) {
      const use = Math.min(left, slot.left); if (!use) continue;
      slot.left -= use; left -= use;
      for (const share of splitWeighted(use, slot.shares.map(s => ({ member_id: s.member_id, weight: s.amount_cents })))) sums.set(share.member_id, (sums.get(share.member_id) || 0) + share.amount_cents);
    }
    return { payment, shares: [...sums].map(([member_id, amount_cents]) => ({ member_id, amount_cents })) };
  });
}
export function memberBalances(snapshot: Snapshot): Record<string, number> {
  const result = Object.fromEntries(snapshot.members.map(m => [m.id, 0]));
  for (const entry of snapshot.entries.filter(e => e.scope === 'shared')) {
    const paymentGroups = new Map<string, { period: string; occurrenceId?: string }>();
    for (const payment of snapshot.payments.filter(p => p.entry_id === entry.id && !p.voided_at)) {
      const key = payment.occurrence_id || payment.period;
      paymentGroups.set(key, { period: payment.period, occurrenceId: payment.occurrence_id });
    }
    for (const { period, occurrenceId } of paymentGroups.values()) {
      if (entry.recurrence === 'weekly') {
        for (const { payment, shares } of weeklyPaymentShares(snapshot, entry, period)) {
          // Nur der Teil zählt, dem auch Anteile gegenüberstehen; so bleibt die Summe aller Salden null.
          for (const share of shares) { result[payment.member_id] = (result[payment.member_id] || 0) + share.amount_cents; result[share.member_id] = (result[share.member_id] || 0) - share.amount_cents; }
        }
        continue;
      }
      const occurrence = occurrencesForMonth(entry, period, snapshot.membership_periods).find(item => occurrenceId ? item.occurrence_id === occurrenceId : !item.occurrence_id);
      if (!occurrence) continue;
      const payments = snapshot.payments.filter(p => p.entry_id === entry.id && p.period === period && (occurrenceId ? p.occurrence_id === occurrenceId : !p.occurrence_id) && !p.voided_at);
      const totalPaid = payments.reduce((s, p) => s + p.amount_cents, 0);
      for (const p of payments) result[p.member_id] = (result[p.member_id] || 0) + p.amount_cents;
      const allocated = splitWeighted(totalPaid, occurrence.shares.map(s => ({ member_id: s.member_id, weight: s.amount_cents })));
      for (const share of allocated) result[share.member_id] = (result[share.member_id] || 0) - share.amount_cents;
    }
  }
  // Manuelle Schuldposten zwischen zwei Mitgliedern (ohne Buchungsverknüpfung) zählen zum Saldo;
  // verknüpfte Posten sind bereits über die gemeinsame Ausgabe enthalten. Verrechnungen ändern den Saldo nicht.
  for (const d of (snapshot.debts || []).filter(d => !d.archived_at && !d.linked_entry_id && d.debtor_member_id && d.creditor_member_id)) { result[d.debtor_member_id!] = (result[d.debtor_member_id!] || 0) - d.amount_cents; result[d.creditor_member_id!] = (result[d.creditor_member_id!] || 0) + d.amount_cents; }
  for (const s of snapshot.settlements.filter(s => !s.voided_at)) { result[s.from_member_id] = (result[s.from_member_id] || 0) + s.amount_cents; result[s.to_member_id] = (result[s.to_member_id] || 0) - s.amount_cents; }
  return result;
}
export function settlementSuggestions(snapshot: Snapshot): Transfer[] {
  const balance = memberBalances(snapshot);
  const debtors = Object.entries(balance).filter(([, value]) => value < 0).map(([id, value]) => ({ id, value: -value })).sort((a, b) => a.id.localeCompare(b.id));
  const creditors = Object.entries(balance).filter(([, value]) => value > 0).map(([id, value]) => ({ id, value })).sort((a, b) => a.id.localeCompare(b.id));
  const transfers: Transfer[] = []; let d = 0; let c = 0;
  while (d < debtors.length && c < creditors.length) { const amount_cents = Math.min(debtors[d].value, creditors[c].value); transfers.push({ from_member_id: debtors[d].id, to_member_id: creditors[c].id, amount_cents }); debtors[d].value -= amount_cents; creditors[c].value -= amount_cents; if (!debtors[d].value) d++; if (!creditors[c].value) c++; }
  return transfers;
}
export function calculateMonth(snapshot: Snapshot, month: string): MonthSummary {
  const occurrences = snapshot.entries.flatMap(e => occurrencesForMonth(e, month, snapshot.membership_periods).filter(occurrence => !(e.archive_reason === 'paid' && e.archived_at && occurrence.date > e.archived_at.slice(0, 10))));
  const balance = memberBalances(snapshot);
  const members = snapshot.members.map(member => {
    const row = { member_id: member.id, income: 0, expenses: 0, shared: 0, reserved: 0, planned_remaining: 0, cashflow: 0, balance: balance[member.id] || 0 };
    for (const o of occurrences) { const entry = snapshot.entries.find(e => e.id === o.entry_id)!; const share = o.shares.find(s => s.member_id === member.id)?.amount_cents || 0; if (entry.kind === 'income') row.income += share; else if (entry.scope === 'shared') row.shared += share; else row.expenses += share; }
    row.reserved = snapshot.contributions.filter(c => c.member_id === member.id && c.date.startsWith(month) && !c.voided_at).reduce((s, c) => s + c.amount_cents, 0);
    for (const p of snapshot.payments.filter(p => p.member_id === member.id && p.date.startsWith(month) && !p.voided_at)) row.cashflow += (snapshot.entries.find(e => e.id === p.entry_id)?.kind === 'income' ? 1 : -1) * p.amount_cents;
    for (const s of snapshot.settlements.filter(s => s.date.startsWith(month) && !s.voided_at)) { if (s.from_member_id === member.id) row.cashflow -= s.amount_cents; if (s.to_member_id === member.id) row.cashflow += s.amount_cents; }
    row.planned_remaining = row.income - row.expenses - row.shared - row.reserved;
    return row;
  });
  return { month, occurrences, members, income: members.reduce((s, m) => s + m.income, 0), expenses: members.reduce((s, m) => s + m.expenses + m.shared, 0), reserved: members.reduce((s, m) => s + m.reserved, 0), planned_remaining: members.reduce((s, m) => s + m.planned_remaining, 0), cashflow: members.reduce((s, m) => s + m.cashflow, 0) };
}

export interface FreeMoney { income: number; carry: number; items: number; saved: number; free: number; closing: MonthClosing | null; spent: number }
export const monthClosing = (snapshot: Snapshot, month: string, memberId: string) => snapshot.month_closings?.find(c => c.month === month && c.member_id === memberId) || null;
/**
 * Frei verfügbar = Einnahmen + Rest aus dem Vormonat − eigene Posten − Gespartes.
 * Das freie Geld gilt als ausgegeben, bis beim Monatsabschluss ein Rest eingetragen wird.
 */
export function freeMoney(snapshot: Snapshot, month: string, memberId: string, summary = calculateMonth(snapshot, month)): FreeMoney {
  const row = summary.members.find(m => m.member_id === memberId);
  const [year, number] = month.split('-').map(Number);
  const previous = new Date(Date.UTC(year, number - 2, 15)).toISOString().slice(0, 7);
  const carry = monthClosing(snapshot, previous, memberId)?.rest_cents || 0;
  const closing = monthClosing(snapshot, month, memberId);
  const income = row?.income || 0, items = (row?.expenses || 0) + (row?.shared || 0), saved = row?.reserved || 0;
  const free = income + carry - items - saved;
  return { income, carry, items, saved, free, closing, spent: free - (closing?.rest_cents || 0) };
}
