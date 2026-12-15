'use client';
// Rechenweg, Monatsabschluss, Auslagen und Ausgleich.
import { useState } from 'react';
import { calculateMonth, freeMoney, monthClosing } from '../../lib/domain';
import type { DebtItem } from '../../lib/debts';
import type { Debt, Snapshot } from '../../lib/types';
import { activeGoals, added, contributions, myPairs, type Pair } from './data';
import { Amount, Avatar, Card, Confirm, DateField, Err, Field, Group, Icon, MoneyField, More, Page, Row, Seg, Select, Text, amountError, cents, dayName, eur, lastDay, monthName, shiftMonth, today, useApp, type AppState } from './kit';

export const COLORS = { items: 'var(--gray)', saved: 'var(--indigo)', free: 'var(--green)' };
const thisMonth = () => today().slice(0, 7);

/* ---------- So wird gerechnet ---------- */
export function CalcPage() {
  const app = useApp(), { s, month } = app, f = freeMoney(s, month, s.me, app.summary);
  const line = (label: string, value: number, sign = '', total = false) => <div className={`fr ${total ? 't' : ''}`}><span>{label}</span><b className="n">{sign} {eur(Math.abs(value))}</b></div>;
  const points = [-5, -4, -3, -2, -1, 0].map(k => { const m = shiftMonth(month, k); return { m, ...freeMoney(s, m, s.me) }; });
  const max = Math.max(1, ...points.map(p => p.items + p.saved + Math.max(0, p.spent))), h = (v: number) => Math.max(0, v) / max * 112;
  return <Page title={monthName(month)}><p className="big">So wird gerechnet</p>
    <div><Card className="calc">{line('Deine Einnahmen', f.income)}{f.carry !== 0 && line(`Rest aus ${monthName(shiftMonth(month, -1))}`, f.carry, f.carry > 0 ? '+' : '−')}{line('Deine Posten', f.items, '−')}{line('Gespart', f.saved, '−')}{line(f.free < 0 ? 'Dir fehlen' : 'Frei verfügbar', f.free, '', true)}</Card><p className="foot">Bei gemeinsamen Posten zählt nur dein Anteil. Das freie Geld zählt als ausgegeben, bis du am Monatsende einen Rest einträgst.</p></div>
    <Group title="Dein freies Geld" foot="Beträge in Euro. Grau sind deine Posten, Violett ist Gespartes, Grün ist frei. Tippe auf einen Monat, um ihn zu öffnen."><div className="chart">{points.map(p => <button key={p.m} type="button" aria-current={p.m === month || undefined} aria-label={`${monthName(p.m)}: frei ${eur(p.spent)}, Posten ${eur(p.items)}, gespart ${eur(p.saved)}`} onClick={() => { app.setMonth(p.m); app.go('monat'); app.close(); }}><b className="n">{Math.round(p.spent / 100).toLocaleString('de-DE')}</b><span className="c"><i style={{ height: h(p.items), background: COLORS.items }} />{p.saved > 0 && <i style={{ height: h(p.saved), background: COLORS.saved }} />}<i style={{ height: h(p.spent), background: COLORS.free }} /></span>{monthName(p.m, 'short')}</button>)}</div></Group>
  </Page>;
}

/* ---------- Monatsabschluss ---------- */
const hasBudget = (s: Snapshot, month: string) => { const f = freeMoney(s, month, s.me); return f.income > 0 || f.items > 0; };
/** Monate, an deren Abschluss die Übersicht erinnert: der letzte und kurz vor Schluss der laufende. */
export function monthsToClose(s: Snapshot, shown: string): string[] {
  const now = thisMonth(), late = Number(today().slice(8)) > lastDay(now) - 5;
  return (shown < now ? [shown] : shown === now ? [shiftMonth(now, -1), ...(late ? [now] : [])] : []).filter(m => !monthClosing(s, m, s.me) && hasBudget(s, m));
}
export const defaultCloseMonth = (s: Snapshot) => { const last = shiftMonth(thisMonth(), -1); return !monthClosing(s, last, s.me) && hasBudget(s, last) ? last : thisMonth(); };

type Outcome = 'rest' | 'none' | 'over';
export function CloseMonth({ month }: { month: string }) {
  const app = useApp(), { s } = app, f = freeMoney(s, month, s.me), next = monthName(shiftMonth(month, 1)), old = f.closing;
  const saved = old?.contribution_id ? contributions(s).find(c => c.id === old.contribution_id) : undefined;
  // Ein bereits gesparter Rest steckt schon in „Gespart“ und wird für den Vergleich zurückgerechnet.
  const free = f.free + (saved?.amount_cents || 0), before = saved?.amount_cents ?? old?.rest_cents ?? 0;
  const [state, setState] = useState<Outcome>(old && !before ? 'none' : before < 0 ? 'over' : 'rest');
  const [amount, setAmount] = useState(before ? eur(Math.abs(before)) : ''), [to, setTo] = useState(saved?.goal_id || 'next'), [error, setError] = useState('');
  const goals = activeGoals(s).filter(g => !g.cycle_finished), c = cents(amount), goal = state === 'rest' ? goals.find(g => g.id === to) : undefined;
  const save = () => {
    if (state !== 'none') { const bad = amountError(amount) || (state === 'rest' && c > free ? `Höchstens ${eur(Math.max(0, free))}. Fehlt vielleicht eine Einnahme?` : ''); if (bad) { setError(bad); return; } }
    const rest = state === 'none' ? 0 : state === 'over' ? -c : c;
    return app.act({
      msg: goal ? `${eur(c)} für „${goal.name}“ gespart` : rest > 0 ? `${eur(rest)} in den ${next} mitgenommen` : rest < 0 ? `${eur(-rest)} vom ${next} abgezogen` : `${monthName(month)} abgeschlossen`,
      run: () => app.perform('close_month', { month, rest_cents: rest, ...(goal ? { goal_id: goal.id } : {}) }),
      undo: async (_, a) => { const now = monthClosing(a, month, a.me); if (old) await app.perform('close_month', { month, rest_cents: before, ...(saved ? { goal_id: saved.goal_id } : {}) }); else if (now) await app.perform('void_month_closing', { closing_id: now.id }); },
    });
  };
  const closedBy = app.others.filter(m => monthClosing(s, month, m.id));
  return <Page title={`${monthName(month)} abschließen`} action="Monat abschließen" onSubmit={save}>
    <p className="big">Was ist noch übrig?</p>
    <p className="lead">{free < 0 ? `Deine Posten lagen ${eur(-free)} über deinen Einnahmen.` : `Du ${month === thisMonth() ? 'hast' : 'hattest'} ${eur(free)} frei verfügbar.`} Schau kurz auf dein Konto.</p>
    <Seg<Outcome> label="Wie ist der Monat ausgegangen?" value={state} onChange={v => { setState(v); setError(''); }} options={[['rest', 'Rest übrig'], ['none', 'Alles weg'], ['over', 'Überzogen']]} />
    {state !== 'none' && <Amount value={amount} onChange={v => { setAmount(v); setError(''); }} error={error} />}
    <div>{state === 'rest' && <Card><Select label="Wohin damit?" value={to} onChange={setTo} options={[['next', `In den ${next}`], ...goals.map(g => [g.id, `Sparen: ${g.name}`] as [string, string])]} /></Card>}
      <p className="say" aria-live="polite">{state === 'none' ? free > 0 ? <><b className="n">{eur(free)}</b> gelten als ausgegeben.</> : 'Der Monat ist damit fertig.' : c > 0 ? state === 'over' ? <>Im {next} hast du <b className="n">{eur(c)}</b> weniger frei.</> : goal ? <><b className="n">{eur(c)}</b> gehen in dein Sparziel.</> : <>Im {next} hast du <b className="n">{eur(c)}</b> mehr frei.</> : null}</p></div>
    {old && <Card><Row k="lk" plain t="Abschluss zurücknehmen" onClick={() => app.act({ msg: `${monthName(month)} ist wieder offen`, run: () => app.perform('void_month_closing', { closing_id: old.id }) })} /></Card>}
    {app.others.length > 0 && <p className="lead s">{closedBy.length ? `${closedBy.map(m => m.name).join(', ')} ${closedBy.length > 1 ? 'haben' : 'hat'} schon abgeschlossen.` : 'Jeder trägt den eigenen Rest selbst ein.'}</p>}
  </Page>;
}

/* ---------- Auslagen ---------- */
const EXTERNAL = 'extern';
/** mine: ich habe bezahlt und bekomme Geld zurück. */
export function DebtForm({ mine, debt }: { mine?: boolean; debt?: Debt }) {
  const app = useApp(), { s } = app;
  const lent = debt ? debt.creditor_member_id === s.me : !!mine;
  const people = s.members.filter(m => m.id !== s.me && m.status !== 'inactive');
  const [who, setWho] = useState(people[0]?.id || EXTERNAL), [ext, setExt] = useState(''), [amount, setAmount] = useState(debt ? eur(debt.amount_cents) : ''), [reason, setReason] = useState(debt?.reason || '');
  const [date, setDate] = useState(debt?.date || today()), [due, setDue] = useState(debt?.due_date || ''), [linked, setLinked] = useState(debt?.linked_entry_id || ''), [notes, setNotes] = useState(debt?.notes || '');
  const [bad, setBad] = useState<{ amount?: string; reason?: string; ext?: string }>({});
  const name = debt ? (lent ? debt.debtor_member_id ? app.name(debt.debtor_member_id) : debt.debtor_name : debt.creditor_member_id ? app.name(debt.creditor_member_id) : debt.creditor_name) || '' : who === EXTERNAL ? ext.trim() : app.name(who);
  const save = () => {
    const p = { amount: amountError(amount), reason: reason.trim() ? '' : 'Wofür war es? Ein Wort genügt.', ext: !debt && who === EXTERNAL && !ext.trim() ? 'Wie heißt die Person?' : '' };
    setBad(p); if (p.amount || p.reason || p.ext) return;
    const them = who === EXTERNAL ? { id: null, name: ext.trim() } : { id: who, name: null }, meSide = { id: s.me, name: null }, [debtor, creditor] = lent ? [them, meSide] : [meSide, them], id = debt?.id || crypto.randomUUID();
    const sides = debt ? { debtor_member_id: debt.debtor_member_id, debtor_name: debt.debtor_name, creditor_member_id: debt.creditor_member_id, creditor_name: debt.creditor_name } : { debtor_member_id: debtor.id, debtor_name: debtor.name, creditor_member_id: creditor.id, creditor_name: creditor.name };
    return app.act({
      msg: debt ? 'Gespeichert' : 'Auslage gespeichert', run: () => app.perform('save_debt', { debt: { id, ...(debt ? { version: debt.version } : {}), ...sides, amount_cents: cents(amount), date: date || today(), reason: reason.trim(), due_date: due || null, notes: notes.trim(), visibility: debt?.visibility || 'group', linked_entry_id: linked || null } }),
      undo: debt ? undefined : async (_, a) => { const d = a.debts?.find(x => x.id === id); if (d) await app.perform('archive_debt', { debt_id: id, version: d.version }); },
    });
  };
  const shared = s.entries.filter(e => e.scope === 'shared' && (!e.archived_at || e.id === linked)).sort((a, b) => b.date.localeCompare(a.date));
  return <Page title={debt ? 'Auslage ändern' : lent ? 'Ich habe bezahlt' : 'Jemand hat bezahlt'} action="Speichern" onSubmit={save}>
    <Amount value={amount} onChange={v => { setAmount(v); setBad(x => ({ ...x, amount: '' })); }} error={bad.amount} autoFocus={!debt} />
    <div><Card>
      {!debt && <Select label={lent ? 'Für wen?' : 'Wer hat bezahlt?'} value={who} onChange={setWho} options={[...people.map(m => [m.id, m.name] as [string, string]), [EXTERNAL, 'Jemand anderes']]} />}
      {!debt && who === EXTERNAL && <Text label="Name" value={ext} maxLength={80} placeholder="Oma" onChange={v => { setExt(v); setBad(x => ({ ...x, ext: '' })); }} />}
      <Text label="Wofür?" value={reason} maxLength={160} placeholder="Kinokarte" aria-invalid={!!bad.reason} onChange={v => { setReason(v); setBad(x => ({ ...x, reason: '' })); }} />
    </Card><Err>{bad.ext || bad.reason}</Err><p className="say">{name ? lent ? `${name} schuldet dir den vollen Betrag.` : `Du schuldest ${name} den vollen Betrag.` : ''}</p></div>
    <More open={!!debt}><DateField label="Datum" value={date} onChange={setDate} /><DateField label="Zurück bis" value={due} onChange={setDue} />
      {shared.length > 0 && who !== EXTERNAL && <Select label="Ersetzt den Anteil aus" value={linked} onChange={setLinked} options={[['', 'Nichts'], ...shared.map(e => [e.id, `${e.title}, ${eur(e.amount_cents)}`] as [string, string])]} />}
      <label className="fr col1"><span>Notiz</span><textarea value={notes} maxLength={1000} placeholder="Optional" onChange={e => setNotes(e.target.value)} /></label></More>
  </Page>;
}

/* ---------- Ausgleich ---------- */
export const pairName = (app: AppState, id: string) => id.startsWith('ext:') ? id.slice(4) : app.name(id);
export const pairText = (app: AppState, p: Pair) => p.net > 0 ? `${pairName(app, p.id)} schuldet dir` : p.net < 0 ? `Du schuldest ${pairName(app, p.id)}` : `Du und ${pairName(app, p.id)} seid quitt`;

export function PickPair() {
  const app = useApp();
  return <Page title="Ausgleichen"><p className="big">Mit wem?</p><Card>{myPairs(app.s).pairs.map(p => <Row key={p.id} icon={<Avatar name={pairName(app, p.id)} index={app.index(p.id)} />} t={pairName(app, p.id)} s={pairText(app, p)} val={eur(Math.abs(p.net))} onClick={() => app.push(<SettlePage id={p.id} />)} />)}</Card></Page>;
}

/** Nimmt alles zurück, was ein Schritt im Ausgleich neu angelegt hat. */
const undoSettle = (app: AppState) => async (b: Snapshot, a: Snapshot) => {
  for (const x of added(b.settlements, a.settlements)) await app.perform(x.debt_ref ? 'void_debt_payment' : 'void_settlement', { id: x.id });
  for (const x of added(b.debt_payments, a.debt_payments)) await app.perform('void_debt_payment', { id: x.id });
  for (const x of added(b.offsets, a.offsets)) await app.perform('void_offset', { offset_id: x.id });
};

export function SettlePage({ id, suggest }: { id: string; suggest?: { from: string; cents: number } }) {
  const app = useApp(), { s } = app, who = pairName(app, id);
  const pair = myPairs(s).pairs.find(p => p.id === id) || { id, external: false, iOwe: 0, theyOwe: 0, surplus: 0, net: 0, items: [], offset: null };
  // Bei Außenstehenden werden beide Richtungen einzeln bezahlt; dort gibt es keine Verrechnung.
  const [toMe, setToMe] = useState(suggest ? suggest.from !== s.me : pair.net > 0), off = pair.external || suggest ? 0 : pair.offset?.amount_cents || 0;
  const limit = pair.external ? toMe ? pair.theyOwe : pair.iOwe : Infinity, start = suggest?.cents ?? (pair.external ? limit : Math.abs(pair.net));
  const [amount, setAmount] = useState(start ? eur(start) : ''), [date, setDate] = useState(today()), [error, setError] = useState('');
  const save = () => {
    const c = amount.trim() ? cents(amount) : 0; if (!(c >= 0) || c > limit || !c && !off) { setError(c > limit ? `Höchstens ${eur(limit)} sind offen.` : amountError(amount)); return; }
    return app.act({
      msg: !c ? `${eur(off)} verrechnet` : c === Math.abs(pair.net) && !suggest ? `Du und ${who} seid quitt` : 'Zahlung eingetragen', undo: undoSettle(app),
      run: async () => {
        let now = s;
        if (pair.external) { let left = c; for (const i of pair.items.filter(x => (x.creditor === s.me) === toMe)) { const part = Math.min(left, i.remaining_cents); if (part <= 0) break; now = await app.perform('add_debt_payment', { debt_ref: i.ref, amount_cents: part, date }); left -= part; } return now; }
        if (off && pair.offset) now = await app.perform('add_offset', { member_a: pair.offset.member_a, member_b: pair.offset.member_b, items: pair.offset.items, date });
        if (c) { try { now = await app.perform('add_settlement', { ...(toMe ? { from_member_id: id, to_member_id: s.me } : { to_member_id: id }), amount_cents: c, date }); } catch (err) { for (const x of added(s.offsets, now.offsets)) await app.perform('void_offset', { offset_id: x.id }).catch(() => undefined); throw err; } }
        return now;
      },
    });
  };
  const money = pair.net !== 0 || !!suggest || pair.external;
  return <Page title="Ausgleichen" action={money ? 'Zahlung eintragen' : off ? 'Verrechnen' : undefined} onSubmit={save}>
    {!suggest && <div><Card className="calc"><div className="fr"><span>{who} schuldet dir</span><b className="n">{eur(pair.theyOwe + Math.max(0, pair.surplus))}</b></div><div className="fr"><span>Du schuldest {who}</span><b className="n">{eur(pair.iOwe + Math.max(0, -pair.surplus))}</b></div><div className="fr t"><span>{pair.net > 0 ? `${who} zahlt dir` : pair.net < 0 ? `Du zahlst ${who}` : 'Ihr seid quitt'}</span><b className="n">{eur(Math.abs(pair.net))}</b></div></Card>{off > 0 && <p className="foot">{eur(off)} heben sich gegenseitig auf.</p>}</div>}
    {money && <>{(suggest || pair.external && pair.iOwe > 0 && pair.theyOwe > 0) && <Seg<'a' | 'b'> label="Wer hat bezahlt?" value={toMe ? 'b' : 'a'} onChange={v => { setToMe(v === 'b'); if (pair.external) setAmount(eur(v === 'b' ? pair.theyOwe : pair.iOwe)); }} options={[['a', 'Ich habe gezahlt'], ['b', `${who} hat gezahlt`]]} />}
      <Amount label={toMe ? `So viel hat ${who} dir gezahlt` : `So viel hast du ${who} gezahlt`} value={amount} onChange={v => { setAmount(v); setError(''); }} error={error} />
      <Card><DateField label="Wann?" value={date} max={today()} onChange={v => setDate(v || today())} /></Card></>}
    <p className="lead s">{money ? 'Trage nur ein, was schon bezahlt ist. Die App überweist nichts.' : off ? 'Es muss kein Geld fließen.' : 'Nichts offen.'}</p>
  </Page>;
}

/** Ein einzelner Posten: wie er entstand, was davon offen ist, und nur diesen bezahlen. */
export function DebtPage({ item: first }: { item: DebtItem }) {
  const app = useApp(), { s } = app, item = myPairs(s).items.find(i => i.ref === first.ref) || first, debt = s.debts?.find(d => d.id === item.debt_id && !d.archived_at), lent = item.creditor === s.me, who = pairName(app, lent ? item.debtor : item.creditor);
  const [amount, setAmount] = useState(eur(item.remaining_cents)), [date, setDate] = useState(today()), [error, setError] = useState('');
  const open = item.remaining_cents > 0, untouched = !item.offset_cents && !item.paid_cents;
  const pay = () => { const c = cents(amount); if (!(c > 0 && c <= item.remaining_cents)) { setError(`Höchstens ${eur(item.remaining_cents)} sind offen.`); return; } return app.act({ msg: 'Zahlung eingetragen', run: () => app.perform('add_debt_payment', { debt_ref: item.ref, amount_cents: c, date: date || today() }), undo: undoSettle(app) }); };
  return <Page title={item.reason} action={open ? lent ? 'Als erhalten eintragen' : 'Als gezahlt eintragen' : undefined} onSubmit={pay}>
    <div className="sum"><b className="x">{eur(item.remaining_cents)}</b><span className={open ? lent ? 'ok' : 'due' : 'ok'}>{!open ? 'Beglichen' : lent ? `${who} schuldet dir` : `Du schuldest ${who}`}</span></div>
    <Card><Row t="Entstanden aus" val={item.source === 'shared' ? 'Gemeinsamer Ausgabe' : 'Auslage'} /><Row t="Datum" val={dayName(item.date)} />{item.due_date && <Row t="Zurück bis" val={dayName(item.due_date)} />}<Row t="Ursprünglich" val={eur(item.original_cents)} />{item.offset_cents > 0 && <Row t="Verrechnet" val={`− ${eur(item.offset_cents)}`} />}{item.paid_cents > 0 && <Row t="Zurückgezahlt" val={`− ${eur(item.paid_cents)}`} />}{debt?.notes && <Row t="Notiz" s={debt.notes} />}</Card>
    {open && <div><details className="card"><summary><span>Anderer Betrag oder anderes Datum</span><Icon n="r" /></summary><MoneyField label="Betrag" value={amount} onChange={v => { setAmount(v); setError(''); }} /><DateField label="Datum" value={date} max={today()} onChange={setDate} /></details><Err>{error}</Err></div>}
    {debt && <Card><Row k="lk" t="Bearbeiten" onClick={() => app.push(<DebtForm debt={debt} />)} />{untouched && <Row k="del" t="Löschen" onClick={() => app.push(<Confirm title="Auslage löschen?" text={`${eur(debt.amount_cents)} für „${debt.reason}“ zählen dann nicht mehr mit.`} action="Löschen" act={{ msg: 'Auslage gelöscht', run: () => app.perform('archive_debt', { debt_id: debt.id, version: debt.version }) }} />)} />}</Card>}
  </Page>;
}

/* ---------- Haushalt gesamt ---------- */
export function Household() {
  const app = useApp(), { s, month } = app, t = app.summary, points = [-5, -4, -3, -2, -1, 0].map(k => calculateMonth(s, shiftMonth(month, k))), max = Math.max(1, ...points.flatMap(p => [p.income, p.expenses]));
  return <Page title={monthName(month)}><p className="big">Alle zusammen</p>
    <div><Card className="calc">{([['Einnahmen', t.income, ''], ['Posten', t.expenses, '−'], ['Gespart', t.reserved, '−']] as const).map(([l, v, sign]) => <div className="fr" key={l}><span>{l}</span><b className="n">{sign} {eur(v)}</b></div>)}<div className="fr t"><span>{t.planned_remaining < 0 ? 'Es fehlen' : 'Bleibt übrig'}</span><b className="n">{eur(Math.abs(t.planned_remaining))}</b></div></Card><p className="foot">Ohne mitgenommene Reste aus dem Vormonat.</p></div>
    {t.members.filter(m => m.income || m.expenses || m.shared || m.reserved).map(m => <Group key={m.member_id} title={app.name(m.member_id)}><Row t="Einnahmen" val={eur(m.income)} /><Row t="Eigene Posten" val={eur(m.expenses)} /><Row t="Anteil an Gemeinsamem" val={eur(m.shared)} />{m.reserved > 0 && <Row t="Gespart" val={eur(m.reserved)} />}</Group>)}
    <Group title="Sechs Monate" foot="Grün sind Einnahmen, Grau sind Posten. Beträge in Euro."><div className="chart">{points.map(p => <button key={p.month} type="button" aria-current={p.month === month || undefined} aria-label={`${monthName(p.month)}: Einnahmen ${eur(p.income)}, Posten ${eur(p.expenses)}`} onClick={() => { app.setMonth(p.month); app.close(); }}><span className="c" style={{ flexDirection: 'row', alignItems: 'end' }}><i style={{ width: 14, height: p.income / max * 112, background: COLORS.free }} /><i style={{ width: 14, height: p.expenses / max * 112, background: COLORS.items }} /></span>{monthName(p.month, 'short')}</button>)}</div></Group>
    <Group title="Wirklich geflossen" foot="Erhaltene Einnahmen minus bezahlte Posten in diesem Monat. Das ist kein Kontostand."><Field label="Geldfluss"><b className={`n ${t.cashflow < 0 ? 'late' : 'ok'}`} style={{ marginLeft: 'auto' }}>{t.cashflow < 0 ? '−' : '+'} {eur(Math.abs(t.cashflow))}</b></Field></Group>
  </Page>;
}
