import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMonth, entryOutstanding, memberBalances, occurrencesForMonth, parseMoney, settlementSuggestions, splitEqual, splitWeighted } from './domain';
import type { Entry, Snapshot } from './types';

const entry = (override: Partial<Entry> = {}): Entry => ({ id: 'expense', owner_member_id: 'a', kind: 'expense', scope: 'shared', title: 'Haushalt', category: '', notes: '', visibility: 'group', amount_cents: 9000, date: '2026-11-09', recurrence: 'once', end_date: null, installment_count: 1, shares: [{ member_id: 'a', amount_cents: 3000 }, { member_id: 'b', amount_cents: 3000 }, { member_id: 'c', amount_cents: 3000 }], archived_at: null, version: 1, created_at: '2026-11-09T00:00:00Z', ...override });
const snapshot = (override: Partial<Snapshot> = {}): Snapshot => ({ group: { id: 'g', name: 'WG', currency: 'EUR', created_by: 'u', created_at: '' }, me: 'a', revision: 0, members: ['a', 'b', 'c'].map(id => ({ id, user_id: id, name: id, role: id === 'a' ? 'owner' : 'member', status: 'active' })), entries: [entry()], payments: [], settlements: [], goals: [], contributions: [], activity: [], invites: [], ...override });
const payment = (amount_cents: number, member_id = 'a', id = 'p') => ({ id, entry_id: 'expense', member_id, amount_cents, date: '2026-11-09', period: '2026-11', created_at: '' });

test('a partial supplier payment creates only funded, zero-sum member balances', () => {
  const state = snapshot({ payments: [payment(3000)] });
  assert.deepEqual(memberBalances(state), { a: 2000, b: -1000, c: -1000 });
  assert.equal(entryOutstanding(state, state.entries[0], '2026-11'), 6000);
  assert.equal(Object.values(memberBalances(state)).reduce((a, b) => a + b), 0);
});
test('full supplier payment and reimbursement do not count costs twice', () => {
  const state = snapshot({ payments: [payment(9000)], settlements: [{ id: 's', from_member_id: 'b', to_member_id: 'a', amount_cents: 3000, date: '2026-11-10', created_at: '' }] });
  assert.deepEqual(memberBalances(state), { a: 3000, b: 0, c: -3000 });
  const month = calculateMonth(state, '2026-11');
  assert.equal(month.expenses, 9000); assert.equal(month.cashflow, -9000);
  assert.deepEqual(settlementSuggestions(state), [{ from_member_id: 'c', to_member_id: 'a', amount_cents: 3000 }]);
});
test('members paying their own supplier shares need no settlement', () => {
  assert.deepEqual(memberBalances(snapshot({ payments: [payment(3000, 'a', '1'), payment(3000, 'b', '2'), payment(3000, 'c', '3')] })), { a: 0, b: 0, c: 0 });
});
test('cent remainders are deterministic independent of input order', () => {
  assert.deepEqual(splitEqual(1, ['b', 'a']), [{ member_id: 'b', amount_cents: 0 }, { member_id: 'a', amount_cents: 1 }]);
  assert.deepEqual(splitWeighted(10001, [{ member_id: 'a', weight: 70 }, { member_id: 'b', weight: 30 }]).map(s => s.amount_cents), [7001, 3000]);
});
test('installments preserve both invoice total and member total, including a two-cent regression', () => {
  for (const original of [entry({ amount_cents: 2, installment_count: 2, shares: [{ member_id: 'a', amount_cents: 1 }, { member_id: 'b', amount_cents: 1 }] }), entry({ amount_cents: 10001, installment_count: 6, shares: [{ member_id: 'a', amount_cents: 3333 }, { member_id: 'b', amount_cents: 3334 }, { member_id: 'c', amount_cents: 3334 }] })]) {
    const installments = Array.from({ length: original.installment_count }, (_, i) => { const date = new Date(Date.UTC(2026, 10 + i, 1)); return occurrencesForMonth(original, date.toISOString().slice(0, 7))[0]; });
    assert.equal(installments.reduce((s, o) => s + o.amount_cents, 0), original.amount_cents);
    for (const share of original.shares) assert.equal(installments.reduce((s, o) => s + (o.shares.find(x => x.member_id === share.member_id)?.amount_cents || 0), 0), share.amount_cents);
    assert(installments.every(o => o.shares.every(s => s.amount_cents >= 0) && o.shares.reduce((s, x) => s + x.amount_cents, 0) === o.amount_cents));
  }
});
test('monthly end-of-month dates recover the original day after February', () => {
  const e = entry({ date: '2027-01-31', recurrence: 'monthly' });
  assert.equal(occurrencesForMonth(e, '2027-02')[0].date, '2027-02-28');
  assert.equal(occurrencesForMonth(e, '2027-03')[0].date, '2027-03-31');
});
test('annual leap-day cost recurs only in February with appropriate date', () => {
  const e = entry({ date: '2024-02-29', recurrence: 'yearly' });
  assert.equal(occurrencesForMonth(e, '2025-02')[0].date, '2025-02-28');
  assert.equal(occurrencesForMonth(e, '2028-02')[0].date, '2028-02-29');
  assert.deepEqual(occurrencesForMonth(e, '2025-03'), []);
});
test('archiving stops future occurrences while preserving old balances', () => {
  const e = entry({ recurrence: 'monthly', archived_at: '2026-11-30T23:59:59Z' });
  const state = snapshot({ entries: [e], payments: [payment(9000)] });
  assert.equal(occurrencesForMonth(e, '2026-11').length, 1);
  assert.equal(occurrencesForMonth(e, '2026-12').length, 0);
  assert.equal(memberBalances(state).a, 6000);
});
test('archived installment contracts retain future debt and planned installments', () => {
  const e = entry({ amount_cents: 60000, installment_count: 6, shares: [{ member_id: 'a', amount_cents: 30000 }, { member_id: 'b', amount_cents: 30000 }], archived_at: '2026-11-30T23:59:59Z' });
  const state = snapshot({ entries: [e] });
  assert.equal(occurrencesForMonth(e, '2027-04')[0].amount_cents, 10000);
  assert.equal(calculateMonth(state, '2026-12').expenses, 10000);
  assert.equal(entryOutstanding(state, e), 60000);
});
test('goal reservations are deducted once from monthly plan and separate from cashflow', () => {
  const income = entry({ id: 'income', kind: 'income', scope: 'personal', amount_cents: 200000, shares: [] });
  const state = snapshot({ entries: [entry(), income], contributions: [{ id: 'reserve', goal_id: 'goal', member_id: 'a', amount_cents: 10000, date: '2026-11-11', created_at: '' }], payments: [payment(9000)] });
  const month = calculateMonth(state, '2026-11');
  assert.equal(month.income, 200000); assert.equal(month.expenses, 9000); assert.equal(month.reserved, 10000);
  assert.equal(month.planned_remaining, 181000); assert.equal(month.cashflow, -9000);
});
test('inactive members retain historical shares and settlements', () => {
  const state = snapshot({ payments: [payment(9000)] }); state.members[1].status = 'inactive';
  assert.equal(calculateMonth(state, '2026-11').members.find(m => m.member_id === 'b')?.shared, 3000);
  assert.equal(memberBalances(state).b, -3000);
});
test('departed member personal templates stop next month without erasing history', () => {
  const income = entry({ kind: 'income', scope: 'personal', shares: [], recurrence: 'monthly', amount_cents: 180000, archived_at: '2026-11-30T22:59:59+00:00' });
  const state = snapshot({ entries: [income] }); state.members[0].status = 'inactive';
  assert.equal(calculateMonth(state, '2026-11').income, 180000);
  assert.equal(calculateMonth(state, '2026-12').income, 0);
});
test('goal archival preserves recorded reservations, void removes them, no automatic monthly repetition', () => {
  const state = snapshot({ entries: [], goals: [{ id: 'g', name: 'Urlaub', target_cents: 10000, due_date: null, archived_at: '2026-11-12', version: 2 }], contributions: [{ id: 'c', goal_id: 'g', member_id: 'a', amount_cents: 5000, date: '2026-11-09', created_at: '' }] });
  assert.equal(calculateMonth(state, '2026-11').reserved, 5000);
  assert.equal(calculateMonth(state, '2026-12').reserved, 0);
  state.contributions[0].voided_at = '2026-11-13';
  assert.equal(calculateMonth(state, '2026-11').reserved, 0);
});
test('voided transactions have no effect', () => {
  const state = snapshot({ payments: [{ ...payment(9000), voided_at: '2026-11-10' }] });
  assert.equal(calculateMonth(state, '2026-11').cashflow, 0); assert.equal(memberBalances(state).a, 0);
});
test('German money input is exact and invalid money is rejected', () => {
  assert.equal(parseMoney('1.234,56 €'), 123456); assert.equal(parseMoney('0,01'), 1); assert.equal(parseMoney('12.50'), 1250);
  for (const invalid of ['-1', '0', 'NaN', '1,234', '1e3', '']) assert.throws(() => parseMoney(invalid));
});
