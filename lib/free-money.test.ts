import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMonth, entryOutstanding, freeMoney, memberBalances, occurrenceOutstanding, occurrencesForMonth } from './domain';
import { debtItems } from './debts';
import type { Entry, Payment, Snapshot } from './types';

const entry = (o: Partial<Entry> = {}): Entry => ({ id: 'w', owner_member_id: 'a', kind: 'expense', scope: 'shared', title: 'Markt', category: '', notes: '', visibility: 'group', amount_cents: 1001, date: '2026-12-01', recurrence: 'weekly', end_date: null, installment_count: 1, shares: [], allocation_mode: 'all', archived_at: null, version: 1, created_at: '', ...o });
const pay = (amount_cents: number, member_id = 'a', date = '2026-12-02', id = member_id + date): Payment => ({ id, entry_id: 'w', member_id, amount_cents, date, period: '2026-12', created_at: '' });
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({ group: { id: 'g', name: 'G', currency: 'EUR', created_by: 'u', created_at: '' }, me: 'a', revision: 0, members: ['a', 'b'].map(id => ({ id, user_id: id, name: id, role: 'member', status: 'active' })), membership_periods: [{ member_id: 'a', joined_at: '2026-01-01', left_at: null }, { member_id: 'b', joined_at: '2026-12-10', left_at: null }], entries: [entry()], payments: [], settlements: [], goals: [], contributions: [], activity: [], invites: [], ...o });

test('weekly dates follow the start day across months, end date and archive', () => {
  const dates = (e: Entry, m: string) => occurrencesForMonth(e, m).map(o => o.date.slice(8));
  assert.deepEqual(dates(entry(), '2026-11'), []);
  assert.deepEqual(dates(entry(), '2026-12'), ['01', '08', '15', '22', '29']);
  assert.deepEqual(dates(entry(), '2027-01'), ['05', '12', '19', '26']);
  assert.deepEqual(dates(entry({ date: '2026-12-31' }), '2027-01'), ['07', '14', '21', '28']);
  assert.deepEqual(dates(entry({ end_date: '2026-12-15' }), '2026-12'), ['01', '08', '15']);
  assert.deepEqual(dates(entry({ archived_at: '2026-12-31T22:59:59Z' }), '2027-01'), []);
});
test('weekly payments cover the oldest dates first and never count twice', () => {
  const s = snap({ payments: [pay(1001), pay(500, 'b', '2026-12-16')] }); const e = s.entries[0];
  assert.equal(entryOutstanding(s, e, '2026-12'), 5005 - 1501);
  assert.deepEqual(occurrencesForMonth(e, '2026-12', s.membership_periods).map(o => occurrenceOutstanding(s, e, o)), [0, 501, 1001, 1001, 1001]);
});
test('a member joining mid-month owes nothing for earlier weekly dates; balances and debts agree', () => {
  const s = snap({ payments: [pay(3003, 'a')] }); // 01. und 08. nur a, 15. geteilt
  const balance = memberBalances(s); assert.equal(balance.a + balance.b, 0);
  assert.ok(balance.a === 500 || balance.a === 501);
  const items = debtItems(s); assert.equal(items.length, 1); assert.equal(items[0].remaining_cents, balance.a);
});
test('free money carries only the recorded remainder, also negative', () => {
  const income = entry({ id: 'i', kind: 'income', scope: 'personal', allocation_mode: 'selected', amount_cents: 285000, date: '2026-10-01', recurrence: 'monthly' });
  const cost = entry({ id: 'c', scope: 'personal', allocation_mode: 'selected', amount_cents: 100000, date: '2026-10-01', recurrence: 'monthly' });
  const closing = (rest_cents: number) => [{ id: 'x', member_id: 'a', month: '2026-11', rest_cents, created_at: '' }];
  const s = snap({ entries: [income, cost] });
  assert.equal(freeMoney(s, '2026-12', 'a').free, 185000);
  const plus = snap({ entries: [income, cost], month_closings: closing(8000) });
  assert.equal(freeMoney(plus, '2026-12', 'a').free, 193000);
  assert.equal(freeMoney(plus, '2026-11', 'a').spent, 177000);
  assert.equal(freeMoney(plus, '2027-01', 'a').free, 185000);
  assert.equal(freeMoney(plus, '2026-12', 'b').free, 0);
  assert.equal(freeMoney(snap({ entries: [income, cost], month_closings: closing(-5000) }), '2026-12', 'a').free, 180000);
  assert.equal(calculateMonth(plus, '2026-12').planned_remaining, 185000);
});
test('settlements without open items are reported as surplus', () => {
  const surplus: { amount_cents: number }[] = [];
  debtItems(snap({ settlements: [{ id: 's', from_member_id: 'b', to_member_id: 'a', amount_cents: 700, date: '2026-12-03', created_at: '' }] }), surplus as never);
  assert.equal(surplus[0].amount_cents, 700);
});
