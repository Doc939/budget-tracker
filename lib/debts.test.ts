import { test } from 'node:test';
import assert from 'node:assert/strict';
import { debtItems, offsetProposal, pairSummaries } from './debts';
import { memberBalances } from './domain';
import type { Snapshot } from './types';

const R = 'r0000000-0000-0000-0000-000000000000', N = 'n0000000-0000-0000-0000-000000000000';
function base(): Snapshot {
  return {
    group: { id: 'g', name: 'G', currency: 'EUR', created_by: R, created_at: '' }, me: R,
    members: [{ id: R, user_id: 'u1', name: 'Rami', role: 'owner', status: 'active' }, { id: N, user_id: 'u2', name: 'Nicole', role: 'member', status: 'active' }],
    entries: [{ id: 'e1', owner_member_id: R, kind: 'expense', scope: 'shared', title: 'Einkauf', category: '', notes: '', visibility: 'group', amount_cents: 6000, date: '2026-11-28', recurrence: 'once', end_date: null, installment_count: 1, shares: [{ member_id: R, amount_cents: 3000 }, { member_id: N, amount_cents: 3000 }], allocation_mode: 'selected', archived_at: null, version: 1, created_at: '' }],
    payments: [{ id: 'p1', entry_id: 'e1', member_id: R, amount_cents: 6000, date: '2026-11-28', period: '2026-11', created_at: '' }],
    settlements: [], goals: [], contributions: [], activity: [], invites: [], revision: 1,
    debts: [{ id: 'd1', debtor_member_id: R, debtor_name: null, creditor_member_id: N, creditor_name: null, amount_cents: 5000, date: '2026-11-27', due_date: null, reason: 'Darlehen', notes: '', visibility: 'group', linked_entry_id: null, archived_at: null, version: 1, created_at: '', created_by: R }],
    offsets: [], debt_payments: [],
  };
}

test('Verrechnungsvorschlag: Rami zahlt Nicole noch 20 €', () => {
  const s = base();
  const items = debtItems(s);
  assert.equal(items.length, 2);
  const pair = pairSummaries(items)[0];
  assert.equal(pair.net_cents, 2000); assert.equal(pair.net_from, R); assert.equal(pair.offsettable_cents, 3000);
  const p = offsetProposal(items, R, N)!;
  assert.equal(p.amount_cents, 3000); assert.equal(p.remaining_from, R); assert.equal(p.remaining_cents, 2000);
});

test('Bestätigte Verrechnung reduziert beide Posten, ohne Saldo/Geldfluss zu ändern', () => {
  const s = base();
  const before = memberBalances(s)[R];
  const p = offsetProposal(debtItems(s), R, N)!;
  s.offsets = [{ id: 'o1', member_a: R, member_b: N, amount_cents: 3000, date: '2026-11-29', items: p.items, created_by: R, created_at: '', voided_at: null }];
  const items = debtItems(s);
  assert.deepEqual(items.map(i => [i.source, i.remaining_cents, i.status]), [['manual', 2000, 'teilweise beglichen'], ['shared', 0, 'beglichen']]);
  assert.equal(memberBalances(s)[R], before);
  assert.equal(before, -2000);
});

test('Zahlung 20 € begleicht Rest; Ausgabe bleibt in voller Höhe', () => {
  const s = base();
  s.offsets = [{ id: 'o1', member_a: R, member_b: N, amount_cents: 3000, date: '2026-11-29', items: offsetProposal(debtItems(s), R, N)!.items, created_by: R, created_at: '', voided_at: null }];
  s.settlements = [{ id: 's1', from_member_id: R, to_member_id: N, amount_cents: 2000, date: '2026-11-29', created_at: '', debt_ref: 'debt:d1' }];
  assert.ok(debtItems(s).every(i => i.remaining_cents === 0));
  assert.equal(memberBalances(s)[R], 0);
  assert.equal(s.entries[0].amount_cents, 6000);
});

test('Verknüpfter manueller Posten ersetzt automatische Forderung (keine Doppelzählung)', () => {
  const s = base();
  s.debts!.push({ ...s.debts![0], id: 'd2', debtor_member_id: N, creditor_member_id: R, amount_cents: 3000, linked_entry_id: 'e1' });
  assert.equal(debtItems(s).filter(i => i.debtor === N).length, 1);
});
