'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { Archive, CheckCircle2, Pencil, Plus, X } from 'lucide-react';
import { calculateMonth, formatMoney, occurrencesForMonth, parseMoney, splitEqual } from '../lib/domain';
import { calculateScenarioMonth } from '../lib/scenario';
import type { Entry, PlanItem, Snapshot, Share } from '../lib/types';

type ShareMode = 'all' | 'selected_equal' | 'selected_fixed';
type DraftForm = {
  kind: 'income' | 'expense';
  scope: 'personal' | 'shared';
  title: string;
  amount: string;
  date: string;
  recurrence: Entry['recurrence'];
  installmentCount: string;
  shareMode: ShareMode;
  selectedMembers: string[];
  fixedAmounts: Record<string, string>;
};

type Props = {
  snapshot: Snapshot;
  month: string;
  selectedIds: string[];
  onToggle: (id: string) => void;
  onSave: (item: Record<string, unknown>) => Promise<void>;
  onArchive: (item: PlanItem) => void;
  onActivate: (item: PlanItem) => void;
};

const recurrenceText: Record<Entry['recurrence'], string> = {
  once: 'Einmalig', monthly: 'Monatlich', quarterly: 'Vierteljährlich', semiannual: 'Halbjährlich', yearly: 'Jährlich',
};
const emptyForm = (month: string, members: string[]): DraftForm => ({
  kind: 'expense', scope: 'personal', title: '', amount: '', date: `${month}-01`, recurrence: 'once',
  installmentCount: '1', shareMode: 'selected_equal', selectedMembers: members, fixedAmounts: {},
});
const itemShares = (item: PlanItem) => item.shares || [];

export function ScenarioPlanner({ snapshot, month, selectedIds, onToggle, onSave, onArchive, onActivate }: Props) {
  const [form, setForm] = useState<DraftForm | null>(null);
  const [editing, setEditing] = useState<PlanItem | null>(null);
  const [error, setError] = useState('');
  const activeMembers = snapshot.members.filter(member => member.status === 'active');
  const myRole = snapshot.members.find(member => member.id === snapshot.me)?.role;
  const displayAmount = (cents: number) => formatMoney(cents, snapshot.group.currency);
  const planItems = (snapshot.plan_items || []).filter(item => !item.archived_at).slice().sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedItems = planItems.filter(item => selectedSet.has(item.id));
  const base = useMemo(() => calculateMonth(snapshot, month), [snapshot, month]);
  const scenario = useMemo(() => calculateScenarioMonth(snapshot, month, selectedItems), [snapshot, month, selectedItems]);

  const startNew = () => { setEditing(null); setForm(emptyForm(month, activeMembers.map(member => member.id))); setError(''); };
  const startEdit = (item: PlanItem) => {
    setEditing(item);
    const shares = itemShares(item);
    const shareAmounts = shares.map(share => share.amount_cents);
    const looksEqual = shareAmounts.length > 0 && Math.max(...shareAmounts) - Math.min(...shareAmounts) <= 1;
    const shareMode: ShareMode = item.scope === 'personal' ? 'selected_equal' : item.allocation_mode === 'all' ? 'all' : looksEqual ? 'selected_equal' : 'selected_fixed';
    setForm({
      kind: item.kind, scope: item.scope, title: item.title, amount: (item.amount_cents / 100).toFixed(2),
      date: item.date.slice(0, 10), recurrence: item.recurrence, installmentCount: String(item.installment_count || 1),
      shareMode, selectedMembers: item.scope === 'personal' ? [item.owner_member_id] : itemShares(item).map(share => share.member_id),
      fixedAmounts: Object.fromEntries(itemShares(item).map(share => [share.member_id, (share.amount_cents / 100).toFixed(2)])),
    });
    setError('');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form) return;
    try {
      setError('');
      const title = form.title.trim();
      if (!title) throw new Error('Bitte gib dem optionalen Posten einen Namen.');
      if (form.kind === 'income' && form.scope === 'shared') throw new Error('Optionale gemeinsame Einnahmen werden noch nicht unterstützt.');
      const amount_cents = parseMoney(form.amount);
      const installment_count = Math.max(1, Math.min(60, Math.floor(Number(form.installmentCount) || 1)));
      const scope = form.kind === 'income' ? 'personal' : form.scope;
      let shares: Share[] = [];
      let allocation_mode: 'selected' | 'all' = 'selected';
      if (scope === 'shared') {
        if (form.shareMode === 'all') {
          allocation_mode = 'all';
        } else {
          const memberIds = [...new Set(form.selectedMembers)].filter(id => activeMembers.some(member => member.id === id));
          if (!memberIds.length) throw new Error('Wähle mindestens eine aktive Person für die Aufteilung.');
          shares = form.shareMode === 'selected_equal'
            ? splitEqual(amount_cents, memberIds)
            : memberIds.map(member_id => ({ member_id, amount_cents: parseMoney(form.fixedAmounts[member_id] || '') }));
          if (shares.reduce((sum, share) => sum + share.amount_cents, 0) !== amount_cents) throw new Error('Die festen Personenbeträge müssen zusammen genau dem Gesamtbetrag entsprechen.');
        }
      }
      const payload: Record<string, unknown> = {
        owner_member_id: snapshot.me,
        kind: form.kind,
        scope,
        title,
        category: 'Sonstiges',
        notes: '',
        visibility: scope === 'shared' ? 'group' : 'private',
        amount_cents,
        date: form.date,
        recurrence: installment_count > 1 ? 'once' : form.recurrence,
        end_date: null,
        installment_count,
        allocation_mode,
        shares,
      };
      if (editing) { payload.id = editing.id; payload.version = editing.version; }
      await onSave(payload);
      setForm(null);
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Der optionale Posten konnte nicht gespeichert werden.');
    }
  };

  const toggleMember = (id: string) => setForm(current => current ? {
    ...current,
    selectedMembers: current.selectedMembers.includes(id) ? current.selectedMembers.filter(memberId => memberId !== id) : [...current.selectedMembers, id],
  } : current);

  return <div className="scenario-planner">
    <div className="card card-pad">
      <div className="card-head"><div><h2>Was wäre, wenn?</h2><p>Optionale Posten bleiben vom normalen Budget getrennt. Hake nur an, was du für {month} mitrechnen willst.</p></div><button className="btn secondary small" onClick={startNew}><Plus />Optionalen Posten vormerken</button></div>
      <div className="scenario-summary-grid">
        <div className="scenario-summary"><span>Normaler Monatsrest</span><strong>{displayAmount(base.planned_remaining)}</strong></div>
        <div className="scenario-summary"><span>Mit ausgewählten Optionen</span><strong>{displayAmount(scenario.planned_remaining)}</strong></div>
        <div className="scenario-summary"><span>Veränderung</span><strong>{displayAmount(scenario.planned_remaining - base.planned_remaining)}</strong></div>
      </div>
      <p className="help">Die Auswahl wirkt nur auf diese Was-wäre-wenn-Rechnung. Zahlungen, Salden und das normale Monatsbudget bleiben unverändert.</p>
      {planItems.length ? <div className="scenario-items">{planItems.map(item => {
        const occurrence = occurrencesForMonth(item, month, snapshot.membership_periods)[0];
        const checked = selectedSet.has(item.id);
        const ownsItem = item.owner_member_id === snapshot.me;
        const canActivate = ownsItem || item.scope === 'shared' && (myRole === 'owner' || myRole === 'manager');
        const split = occurrence?.shares.map(share => `${snapshot.members.find(member => member.id === share.member_id)?.name || 'Ehemaliges Mitglied'} ${displayAmount(share.amount_cents)}`).join(' · ');
        return <div className={`scenario-item ${checked ? 'selected' : ''}`} key={item.id}>
          <label className="scenario-check"><input type="checkbox" checked={checked} onChange={() => onToggle(item.id)} /><span><strong>{item.title}</strong><small>{item.scope === 'shared' ? 'Gemeinsamer Posten' : `Für ${snapshot.members.find(member => member.id === item.owner_member_id)?.name || 'Mitglied'}`} · {item.installment_count > 1 ? `${item.installment_count} Monatsraten` : recurrenceText[item.recurrence]}</small></span></label>
          <div className="scenario-item-amount">{occurrence ? <><strong>{displayAmount(occurrence.amount_cents)}</strong><small>{split || 'Im ausgewählten Monat'}</small></> : <><strong>0,00 €</strong><small>Im ausgewählten Monat nicht fällig</small></>}</div>
        {(canActivate || ownsItem) && <div className="scenario-item-actions">{canActivate && <button className="btn ghost small" title="In den Bestand übernehmen" aria-label="In den Bestand übernehmen" onClick={() => onActivate(item)}><CheckCircle2 /></button>}{ownsItem && <><button className="btn ghost small" title="Bearbeiten" aria-label="Bearbeiten" onClick={() => startEdit(item)}><Pencil /></button><button className="btn ghost small" title="Archivieren" aria-label="Archivieren" onClick={() => onArchive(item)}><Archive /></button></>}</div>}
        </div>;
      })}</div> : <div className="empty-state"><strong>Noch keine optionalen Posten</strong><p>Lege einen Kandidaten an, vergleiche den Monatsrest und wähle dann aus, ob er in die Rechnung soll.</p></div>}
      {planItems.length > 0 && <div className="scenario-members"><h3>Auswirkung je Person</h3><div className="table-wrap"><table><thead><tr><th>Person</th><th>Normaler Rest</th><th>Mit Optionen</th><th>Veränderung</th></tr></thead><tbody>{snapshot.members.map(member => {
        const before = base.members.find(row => row.member_id === member.id)?.planned_remaining || 0;
        const after = scenario.members.find(row => row.member_id === member.id)?.planned_remaining || 0;
        return <tr key={member.id}><td>{member.name}</td><td>{displayAmount(before)}</td><td><strong>{displayAmount(after)}</strong></td><td>{displayAmount(after - before)}</td></tr>;
      })}</tbody></table></div></div>}
    </div>

    {form && <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setForm(null); }}><div className="modal card scenario-modal" role="dialog" aria-modal="true" aria-labelledby="scenario-form-title">
      <div className="modal-head"><div><h2 id="scenario-form-title">{editing ? 'Optionalen Posten bearbeiten' : 'Optionalen Posten vormerken'}</h2><p>Er wird separat gespeichert und zählt erst mit, wenn du ihn anhakst.</p></div><button className="icon-btn" onClick={() => setForm(null)} aria-label="Schließen"><X /></button></div>
      <form onSubmit={submit} className="form-grid">
        <label>Bezeichnung<input autoFocus maxLength={100} value={form.title} onChange={event => setForm({ ...form, title: event.target.value })} required /></label>
        <div className="form-row"><label>Art<select value={form.kind} onChange={event => setForm({ ...form, kind: event.target.value as DraftForm['kind'], scope: event.target.value === 'income' ? 'personal' : form.scope })}><option value="expense">Ausgabe</option><option value="income">Einnahme</option></select></label><label>Gesamtbetrag (€)<input type="number" inputMode="decimal" min="0.01" step="0.01" value={form.amount} onChange={event => setForm({ ...form, amount: event.target.value })} required /></label></div>
        <div className="form-row"><label>Startdatum<input type="date" value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} required /></label><label>Auf wie viele Monatsraten?<input type="number" min="1" max="60" step="1" value={form.installmentCount} onChange={event => setForm({ ...form, installmentCount: event.target.value })} /><small>1 = voller Betrag, 2 = Hälfte, 4 = Viertel pro Monat.</small></label></div>
        {Number(form.installmentCount) <= 1 && <label>Wiederholung<select value={form.recurrence} onChange={event => setForm({ ...form, recurrence: event.target.value as Entry['recurrence']})}><option value="once">Einmalig</option><option value="monthly">Monatlich</option><option value="quarterly">Vierteljährlich</option><option value="semiannual">Halbjährlich</option><option value="yearly">Jährlich</option></select></label>}
        {form.kind === 'expense' && <label>Art der Aufteilung<select value={form.scope} onChange={event => setForm({ ...form, scope: event.target.value as DraftForm['scope'] })}><option value="personal">Persönlich</option><option value="shared">Gemeinsam teilen</option></select></label>}
        {form.scope === 'shared' && form.kind === 'expense' && <>
          <label>Verteilung<select value={form.shareMode} onChange={event => setForm({ ...form, shareMode: event.target.value as ShareMode })}><option value="all">Alle aktiven Mitglieder, gleichmäßig</option><option value="selected_equal">Ausgewählte Mitglieder, gleichmäßig</option><option value="selected_fixed">Feste Beträge je Mitglied</option></select></label>
          {form.shareMode !== 'all' && <div className="scenario-member-select"><strong>Wer trägt den Posten?</strong>{activeMembers.map(member => <label key={member.id} className="scenario-member-option"><input type="checkbox" checked={form.selectedMembers.includes(member.id)} onChange={() => toggleMember(member.id)} /><span>{member.name}</span>{form.shareMode === 'selected_fixed' && form.selectedMembers.includes(member.id) && <input aria-label={`Fester Betrag für ${member.name}`} type="number" inputMode="decimal" min="0.01" step="0.01" placeholder="€" value={form.fixedAmounts[member.id] || ''} onChange={event => setForm({ ...form, fixedAmounts: { ...form.fixedAmounts, [member.id]: event.target.value } })} />}</label>)}</div>}
        </>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions"><button type="button" className="btn secondary" onClick={() => setForm(null)}>Abbrechen</button><button type="submit" className="btn">{editing ? 'Änderungen speichern' : 'Optionalen Posten speichern'}</button></div>
      </form>
    </div></div>}
  </div>;
}
