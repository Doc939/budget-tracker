'use client';
// Tab „Schulden & Ausgleich“: offene Schulden, gegenseitige Forderungen,
// Verrechnungen (ohne Geldfluss) und tatsächliche Zahlungen.
import { useMemo, useState, type FormEvent } from 'react';
import { ArrowLeftRight, HandCoins, Scale } from 'lucide-react';
import type { Action } from '../lib/api';
import { debtItems, offsetProposal, pairSummaries, partyName, type DebtItem } from '../lib/debts';
import { formatMoney, parseMoney } from '../lib/domain';
import type { Snapshot } from '../lib/types';

interface Props { snapshot: Snapshot; perform: (action: Action, payload?: Record<string, unknown>) => Promise<unknown>; notify: (m: string, e?: boolean) => void; confirm: (title: string, description: string, action: () => Promise<void>) => void }
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());

export function DebtsTab({ snapshot: s, perform, notify, confirm }: Props) {
  const items = useMemo(() => debtItems(s), [s]);
  const [showSettled, setShowSettled] = useState(false);
  const [payFor, setPayFor] = useState<DebtItem | null>(null);
  const pairs = pairSummaries(items);
  const name = (id: string) => partyName(s, id);
  const visible = items.filter(i => showSettled || i.remaining_cents > 0);
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); notify(ok); } catch (e) { notify(e instanceof Error ? e.message : 'Fehler', true); } };

  return <>
    <div className="notice" style={{ marginBottom: 20 }}><Scale /><div><strong>Geldfluss, Schuld und Verrechnung sind drei Dinge.</strong> Eine gemeinsame Ausgabe bleibt in voller Höhe Ausgabe; für die Anteile anderer entsteht eine Forderung. Eine Verrechnung reduziert gegenseitige Posten ohne Geldfluss. Erst eine erfasste Zahlung bewegt Geld.</div></div>

    <div className="grid-two">
      {pairs.length ? pairs.map(p => {
        const proposal = p.offsettable_cents ? offsetProposal(items, p.a, p.b) : null;
        return <div className="card card-pad" key={`${p.a}|${p.b}`}>
          <div className="card-head"><div><h2>{name(p.a)} ↔ {name(p.b)}</h2><p>{p.net_from ? <><strong>{name(p.net_from)}</strong> zahlt {name(p.net_to!)} noch <strong>{formatMoney(p.net_cents)}</strong>{proposal ? ' nach Verrechnung' : ''}</> : 'Ausgeglichen'}</p></div><ArrowLeftRight size={20} color="#88a178" /></div>
          <div className="stack">
            <div className="row" style={{ justifyContent: 'space-between' }}><span>{name(p.a)} schuldet {name(p.b)}</span><strong>{formatMoney(p.a_owes_b)}</strong></div>
            <div className="row" style={{ justifyContent: 'space-between' }}><span>{name(p.b)} schuldet {name(p.a)}</span><strong>{formatMoney(p.b_owes_a)}</strong></div>
            {proposal && (p.a === s.me || p.b === s.me) && <button className="btn secondary small" onClick={() => confirm(`${formatMoney(proposal.amount_cents)} verrechnen?`,
              `${proposal.items.map(x => { const i = items.find(y => y.ref === x.ref)!; return `${name(i.debtor)} → ${name(i.creditor)}: ${i.reason} −${formatMoney(x.amount_cents)}`; }).join(' · ')}. Danach: ${proposal.remaining_from ? `${name(proposal.remaining_from)} zahlt ${name(proposal.remaining_to!)} noch ${formatMoney(proposal.remaining_cents)}` : 'ausgeglichen'}. Kein Geldfluss.`,
              async () => { await perform('add_offset', { member_a: proposal.member_a, member_b: proposal.member_b, items: proposal.items, date: today() }); notify('Verrechnung gespeichert.'); })}>Verrechnung bestätigen ({formatMoney(proposal.amount_cents)})</button>}
          </div>
        </div>;
      }) : <div className="card card-pad"><p>Keine offenen Schulden.</p></div>}
    </div>

    <div className="card card-pad" style={{ marginTop: 22 }}>
      <div className="card-head"><div><h2>Einzelposten</h2><p>Aus gemeinsamen Ausgaben automatisch, Darlehen und ältere Vereinbarungen manuell</p></div><label className="row" style={{ gap: 6 }}><input type="checkbox" checked={showSettled} onChange={e => setShowSettled(e.target.checked)} />Beglichene zeigen</label></div>
      <div style={{ overflowX: 'auto' }}><table><thead><tr><th>Datum</th><th>Wer → wem</th><th>Anlass</th><th>Ursprünglich</th><th>Rest</th><th>Status</th><th>Rückzahlung bis</th><th /></tr></thead><tbody>
        {visible.map(i => <tr key={i.ref}><td>{i.date}</td><td>{name(i.debtor)} → {name(i.creditor)}</td><td>{i.reason}{i.source === 'shared' ? <span className="badge" style={{ marginLeft: 6 }}>gemeinsam</span> : null}</td><td>{formatMoney(i.original_cents)}</td><td>{formatMoney(i.remaining_cents)}</td><td>{i.status}{i.offset_cents ? ` (verrechnet ${formatMoney(i.offset_cents)})` : ''}</td><td>{i.due_date || '–'}</td>
          <td>{i.remaining_cents > 0 && (i.debtor === s.me || i.creditor === s.me) && <button className="btn secondary small" onClick={() => setPayFor(i)}><HandCoins size={14} />Zahlung</button>}</td></tr>)}
      </tbody></table></div>
      {payFor && <PaymentForm item={payFor} label={`${name(payFor.debtor)} → ${name(payFor.creditor)}: ${payFor.reason}`} onCancel={() => setPayFor(null)} onSave={(amount, date) => run(async () => { await perform('add_debt_payment', { debt_ref: payFor.ref, amount_cents: amount, date }); setPayFor(null); }, 'Zahlung erfasst.')} />}
    </div>

    <div className="grid-two" style={{ marginTop: 22 }}>
      <ManualDebtForm s={s} onSave={debt => run(() => perform('save_debt', { debt }), 'Offener Posten gespeichert.')} />
      <div className="card card-pad"><div className="card-head"><div><h2>Verlauf</h2><p>Verrechnungen und Zahlungen auf Posten</p></div></div>
        <div className="stack">
          {(s.offsets || []).slice().reverse().map(o => <div className="row" key={o.id} style={{ justifyContent: 'space-between' }}><span>{o.date} · Verrechnung {name(o.member_a)} ↔ {name(o.member_b)} · {formatMoney(o.amount_cents)}{o.voided_at ? ' · storniert' : ''}</span>{!o.voided_at && [o.member_a, o.member_b].includes(s.me) && <button className="btn secondary small" onClick={() => confirm('Verrechnung stornieren?', 'Beide Posten werden wieder um den Betrag erhöht. Der Eintrag bleibt im Verlauf.', async () => { await perform('void_offset', { offset_id: o.id }); notify('Verrechnung storniert.'); })}>Stornieren</button>}</div>)}
          {s.settlements.filter(x => x.debt_ref).concat().reverse().map(x => <div className="row" key={x.id}><span>{x.date} · Zahlung {name(x.from_member_id)} → {name(x.to_member_id)} · {formatMoney(x.amount_cents)}{x.voided_at ? ' · storniert' : ''}</span></div>)}
          {(s.debt_payments || []).slice().reverse().map(x => { const i = items.find(y => y.ref === x.debt_ref); return <div className="row" key={x.id}><span>{x.date} · Zahlung {i ? `${name(i.debtor)} → ${name(i.creditor)}` : ''} · {formatMoney(x.amount_cents)}{x.voided_at ? ' · storniert' : ''}</span></div>; })}
          {!(s.offsets || []).length && !s.settlements.some(x => x.debt_ref) && !(s.debt_payments || []).length && <p>Noch keine Einträge.</p>}
        </div>
      </div>
    </div>
  </>;
}

function PaymentForm({ item, label, onSave, onCancel }: { item: DebtItem; label: string; onSave: (amount: number, date: string) => void; onCancel: () => void }) {
  const [amount, setAmount] = useState((item.remaining_cents / 100).toFixed(2).replace('.', ','));
  const [date, setDate] = useState(today());
  const submit = (e: FormEvent) => { e.preventDefault(); try { const c = parseMoney(amount); if (c > item.remaining_cents) throw new Error('Mehr als der offene Rest.'); onSave(c, date); } catch (err) { alert(err instanceof Error ? err.message : 'Fehler'); } };
  return <form onSubmit={submit} className="stack" style={{ marginTop: 16 }}><strong>Tatsächliche Zahlung: {label}</strong>
    <div className="row" style={{ gap: 10 }}><input value={amount} onChange={e => setAmount(e.target.value)} aria-label="Betrag" /><input type="date" value={date} onChange={e => setDate(e.target.value)} aria-label="Zahlungsdatum" /><button className="btn small">Erfassen</button><button type="button" className="btn secondary small" onClick={onCancel}>Abbrechen</button></div></form>;
}

function ManualDebtForm({ s, onSave }: { s: Snapshot; onSave: (debt: Record<string, unknown>) => void }) {
  const members = s.members.filter(m => m.status === 'active');
  const [debtor, setDebtor] = useState(s.me); const [creditor, setCreditor] = useState(members.find(m => m.id !== s.me)?.id || '__ext');
  const [ext, setExt] = useState(''); const [amount, setAmount] = useState(''); const [date, setDate] = useState(today());
  const [reason, setReason] = useState(''); const [due, setDue] = useState(''); const [linked, setLinked] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    try {
      const side = (v: string) => v === '__ext' ? { member_id: null, name: ext.trim() || null } : { member_id: v, name: null };
      const d = side(debtor), c = side(creditor);
      if ((!d.member_id && !d.name) || (!c.member_id && !c.name)) throw new Error('Bitte Namen der externen Person angeben.');
      onSave({ debtor_member_id: d.member_id, debtor_name: d.name, creditor_member_id: c.member_id, creditor_name: c.name, amount_cents: parseMoney(amount), date, reason: reason.trim(), due_date: due || null, notes: '', visibility: 'group', linked_entry_id: linked || null });
    } catch (err) { alert(err instanceof Error ? err.message : 'Fehler'); }
  };
  const opts = <>{members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}<option value="__ext">Externe Person …</option></>;
  return <form className="card card-pad stack" onSubmit={submit}><div className="card-head"><div><h2>Offenen Posten erfassen</h2><p>Darlehen oder ältere Vereinbarung – keine Zahlung</p></div></div>
    <label>Schuldner<select value={debtor} onChange={e => setDebtor(e.target.value)}>{opts}</select></label>
    <label>Gläubiger<select value={creditor} onChange={e => setCreditor(e.target.value)}>{opts}</select></label>
    {(debtor === '__ext' || creditor === '__ext') && <label>Name der externen Person<input value={ext} onChange={e => setExt(e.target.value)} /></label>}
    <label>Betrag<input value={amount} onChange={e => setAmount(e.target.value)} placeholder="50,00" required /></label>
    <label>Datum<input type="date" value={date} onChange={e => setDate(e.target.value)} required /></label>
    <label>Anlass<input value={reason} onChange={e => setReason(e.target.value)} maxLength={160} required /></label>
    <label>Rückzahlung bis (optional)<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
    <label>Verknüpfte Buchung (optional, verhindert Doppelzählung)<select value={linked} onChange={e => setLinked(e.target.value)}><option value="">–</option>{s.entries.filter(e => !e.archived_at).map(e => <option key={e.id} value={e.id}>{e.date} · {e.title} · {formatMoney(e.amount_cents)}</option>)}</select></label>
    <button className="btn">Speichern</button></form>;
}
