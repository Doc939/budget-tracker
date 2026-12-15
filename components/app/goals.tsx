'use client';
// Sparziele mit optionalem Monatsplan sowie Ideen zum Durchrechnen.
import { useState } from 'react';
import { calculateGoalPlan, occurrencesForMonth } from '../../lib/domain';
import type { Goal, PlanItem } from '../../lib/types';
import { added, contributions, nextOpenOccurrence, savedFor } from './data';
import { EntryForm } from './entry';
import { Amount, Card, Confirm, DateField, Err, Group, MoneyField, More, Page, Progress, Row, Seg, Select, Switch, Text, amountError, cents, dayName, eur, rhythm, today, useApp } from './kit';

export function GoalPage({ id }: { id: string }) {
  const app = useApp(), { s } = app, goal = s.goals.find(g => g.id === id);
  const inPlan = !!goal?.monthly_plan?.member_ids.includes(s.me);
  const [amount, setAmount] = useState(''), [date, setDate] = useState(today()), [type, setType] = useState<'monthly' | 'special'>(inPlan ? 'monthly' : 'special'), [error, setError] = useState('');
  if (!goal) return <Page title="Sparziel"><p className="none">Dieses Sparziel gibt es nicht mehr.</p></Page>;
  const saved = savedFor(s, goal), plan = calculateGoalPlan(goal, contributions(s), today()), list = contributions(s).filter(c => c.goal_id === id).sort((a, b) => b.date.localeCompare(a.date));
  const canVoid = (c: typeof list[number]) => c.member_id === s.me && (!goal.linked_entry_id || c.cycle_period === goal.cycle_period) && !s.month_closings?.some(m => m.contribution_id === c.id);
  const save = () => {
    const bad = amountError(amount); if (bad) { setError(bad); return; }
    return app.act({ msg: `${eur(cents(amount))} gespart`, run: () => app.perform('add_contribution', { goal_id: id, amount_cents: cents(amount), date: date || today(), type, ...(goal.linked_entry_id ? { cycle_period: goal.cycle_period } : {}) }), undo: async (b, a) => { for (const c of added(b.contributions, a.contributions)) await app.perform('void_contribution', { contribution_id: c.id }); } });
  };
  const open = !goal.archived_at && !goal.cycle_finished;
  return <Page title={goal.name} action={open ? 'Einzahlen' : undefined} onSubmit={save}>
    <div className="sum"><b className="x">{eur(saved)}</b><span className="s">von {eur(goal.target_cents)}{goal.due_date ? ` bis ${dayName(goal.due_date)}` : ''}</span><Progress value={saved} max={goal.target_cents} /></div>
    {open && <div><Amount label="Wie viel legst du zurück?" value={amount} onChange={v => { setAmount(v); setError(''); }} error={error} /><p className="say">Der Betrag geht von deinem freien Geld ab. Die App überweist nichts.</p></div>}
    {plan && <Group title="Monatsplan" foot={plan.status === 'active' ? 'Der Plan ist eine Empfehlung. Es zählt nur, was ihr wirklich einzahlt.' : undefined}>
      {plan.status === 'finished' ? <Row t="Alle Termine bezahlt" val={eur(goal.carryover_cents || 0)} s="So viel bleibt im Spartopf" /> : plan.status === 'overdue' ? <Row t="Zieldatum vorbei" s="So viel fehlt noch" val={eur(plan.remaining_cents)} vk="late" /> : plan.status === 'reached' ? <Row t="Geschafft" s={goal.linked_entry_id ? 'Nach der Zahlung startet der nächste Zeitraum.' : 'Ihr müsst nichts mehr einzahlen.'} /> : <>
        <Row t="Diesen Monat noch" val={eur(plan.current_month_gap_cents)} />
        {plan.member_monthly_amounts.map(m => <Row key={m.member_id} t={app.name(m.member_id)} s="Richtwert in diesem Monat" val={eur(m.amount_cents)} />)}
        {plan.future_months_remaining > 0 && <Row t="Ab nächstem Monat" s="Zusammen pro Monat nötig" val={eur(plan.future_monthly_required_cents)} />}
        {goal.monthly_plan?.mode === 'custom' && plan.shortfall_cents > 0 && <Row t="In eurer Aufteilung fehlen" s="Pro Monat" val={eur(plan.shortfall_cents)} vk="late" />}
        {goal.monthly_plan?.mode === 'custom' && plan.surplus_cents > 0 && <Row t="Mehr als nötig" s="Pro Monat" val={eur(plan.surplus_cents)} vk="ok" />}
      </>}
    </Group>}
    {open && <More label="Anderes Datum"><DateField label="Zurückgelegt am" value={date} max={today()} onChange={setDate} />{goal.monthly_plan && inPlan && <Select label="Art" value={type} onChange={setType} options={[['monthly', 'Monatlicher Beitrag'], ['special', 'Extra']]} />}</More>}
    {list.length > 0 && <Group title="Eingezahlt">{list.slice(0, 30).map(c => <Row key={c.id} t={app.name(c.member_id)} s={`${eur(c.amount_cents)} · ${dayName(c.date)}${c.type === 'special' && goal.monthly_plan ? ' · Extra' : ''}`} extra={canVoid(c) ? <button type="button" className="pill" aria-label={`${eur(c.amount_cents)} zurücknehmen`} onClick={() => app.act({ msg: 'Einzahlung zurückgenommen', run: () => app.perform('void_contribution', { contribution_id: c.id }) })}><span>Zurücknehmen</span></button> : undefined} />)}</Group>}
    {!goal.archived_at && <Card><Row k="lk" t="Bearbeiten" onClick={() => app.push(<GoalForm goal={goal} />)} /><Row k="del" t="Ziel beenden" onClick={() => app.push(<Confirm title="Sparziel beenden?" text="Das Ziel verschwindet aus der Liste. Was ihr eingezahlt habt, bleibt gespeichert und zählt weiter als gespart." action="Beenden" act={{ msg: 'Sparziel beendet', run: () => app.perform('archive_goal', { goal_id: id, version: goal.version }) }} />)} /></Card>}
  </Page>;
}

export function GoalForm({ goal }: { goal?: Goal }) {
  const app = useApp(), { s } = app, active = s.members.filter(m => m.status === 'active');
  const bills = s.entries.filter(e => e.scope === 'shared' && e.kind === 'expense' && !['once', 'weekly'].includes(e.recurrence) && e.installment_count === 1 && !e.archived_at && (e.id === goal?.linked_entry_id || !s.goals.some(g => g.linked_entry_id === e.id && !g.archived_at) && nextOpenOccurrence(s, e)));
  const [amount, setAmount] = useState(goal ? eur(goal.target_cents) : ''), [name, setName] = useState(goal?.name || ''), [due, setDue] = useState(goal?.due_date || '');
  const [planned, setPlanned] = useState(!!goal?.monthly_plan), [linked, setLinked] = useState(goal?.linked_entry_id || ''), [mode, setMode] = useState<'equal' | 'custom'>(goal?.monthly_plan?.mode || 'equal');
  const [ids, setIds] = useState<string[]>(goal?.monthly_plan?.member_ids || active.map(m => m.id)), [own, setOwn] = useState<Record<string, string>>(Object.fromEntries((goal?.monthly_plan?.monthly_amounts || []).map(a => [a.member_id, eur(a.amount_cents)])));
  const [bad, setBad] = useState<{ amount?: string; name?: string; plan?: string }>({});
  const bill = bills.find(e => e.id === linked), fixed = !!goal?.linked_entry_id, free = !!goal && !fixed;
  const turn = bill && planned ? goal?.linked_entry_id === bill.id && goal.cycle_period ? occurrencesForMonth(bill, goal.cycle_period, s.membership_periods)[0] : nextOpenOccurrence(s, bill) : null;
  const save = () => {
    const members = ids.filter(id => active.some(m => m.id === id)), p: typeof bad = {};
    if (!turn) p.amount = amountError(amount); if (!name.trim()) p.name = 'Wofür spart ihr?';
    if (planned) { if (!turn && !free) p.plan = 'Wähle die Rechnung, für die ihr spart.'; else if (!turn && !due) p.plan = 'Für einen Monatsplan braucht ihr ein Zieldatum.'; else if (!members.length) p.plan = 'Wähle mindestens eine Person.'; else if (mode === 'custom' && members.some(id => !(cents(own[id] || '') > 0))) p.plan = 'Trage für jede ausgewählte Person einen Betrag ein.'; }
    setBad(p); if (p.amount || p.name || p.plan) return;
    const id = goal?.id || crypto.randomUUID();
    return app.act({
      msg: goal ? 'Gespeichert' : 'Sparziel angelegt', then: () => { app.setPlan('ziele'); if (!goal) app.go('plan'); },
      run: () => app.perform('save_goal', { goal: { id, ...(goal ? { version: goal.version } : {}), name: name.trim(), target_cents: turn ? turn.amount_cents : cents(amount), due_date: turn ? turn.date : due || null, linked_entry_id: turn ? linked : null, cycle_period: turn ? turn.period : null, monthly_plan: planned ? { mode, member_ids: members, monthly_amounts: mode === 'custom' ? members.map(member_id => ({ member_id, amount_cents: cents(own[member_id]) })) : [] } : null } }),
      undo: goal ? undefined : async (_, a) => { const g = a.goals.find(x => x.id === id); if (g) await app.perform('archive_goal', { goal_id: id, version: g.version }); },
    });
  };
  return <Page title={goal ? 'Sparziel ändern' : 'Neues Sparziel'} action={goal ? 'Änderungen speichern' : 'Anlegen'} onSubmit={save}>
    {turn ? <div className="sum"><b className="x">{eur(turn.amount_cents)}</b><span className="s">fällig am {dayName(turn.date)}</span></div> : <Amount label="Wie viel braucht ihr?" value={amount} onChange={v => { setAmount(v); setBad(x => ({ ...x, amount: '' })); }} error={bad.amount} autoFocus={!goal} />}
    <div><Card><Text label="Wofür?" value={name} maxLength={100} placeholder="Waschmaschine" aria-invalid={!!bad.name} onChange={v => { setName(v); setBad(x => ({ ...x, name: '' })); }} />{!turn && <DateField label="Bis wann?" value={due} onChange={setDue} />}</Card><Err>{bad.name}</Err></div>
    {(bills.length > 0 || goal?.monthly_plan || free) && <div><Card>
      <Switch label="Für eine Rechnung sparen" hint="Die App teilt sie auf die Monate bis zum Termin auf" checked={planned} disabled={fixed} onChange={v => { setPlanned(v); setBad(x => ({ ...x, plan: '' })); if (v && !linked && !free && bills[0]) { setLinked(bills[0].id); if (!name) setName(bills[0].title); } }} />
      {planned && <><Select label="Rechnung" value={linked} disabled={fixed} onChange={v => { setLinked(v); if (!name) setName(bills.find(e => e.id === v)?.title || ''); }} options={[...(free || !bills.length ? [['', 'Keine'] as [string, string]] : []), ...bills.map(e => [e.id, `${e.title}, ${rhythm(e)}`] as [string, string])]} />
        {active.map(m => <Switch key={m.id} label={m.name + (m.id === s.me ? ' (du)' : '')} hint="zahlt mit" checked={ids.includes(m.id)} onChange={v => setIds(list => v ? [...list, m.id] : list.filter(x => x !== m.id))} />)}</>}
    </Card><Err>{bad.plan}</Err></div>}
    {planned && <div><Seg label="Beitrag pro Monat" value={mode} onChange={setMode} options={[['equal', 'Gleich geteilt'], ['custom', 'Eigene Beträge']]} />{mode === 'custom' && <div style={{ marginTop: 12 }}><Card>{active.filter(m => ids.includes(m.id)).map(m => <MoneyField key={m.id} label={m.name} hint="pro Monat" value={own[m.id] || ''} onChange={v => setOwn(o => ({ ...o, [m.id]: v }))} />)}</Card></div>}</div>}
    {!goal && <p className="lead s">Das Anlegen legt noch kein Geld zurück. Es zählt erst, was ihr einzahlt.</p>}
  </Page>;
}

/** Eine Idee: ändern, übernehmen oder verwerfen. */
export function IdeaPage({ item }: { item: PlanItem }) {
  const app = useApp(), own = item.owner_member_id === app.me.id || app.admin && item.scope === 'shared', done = () => app.setPicked(app.picked.filter(x => x !== item.id));
  return <Page title={item.title}>
    <div className="sum"><b className="x">{eur(item.amount_cents)}</b><span className="s">{rhythm(item)} ab {dayName(item.date)}</span></div>
    <Card><Row t="Gilt für" val={item.scope === 'shared' ? 'Alle gemeinsam' : app.name(item.owner_member_id)} />{item.notes && <Row t="Notiz" s={item.notes} />}</Card>
    {own ? <Card><Row k="lk" t="Übernehmen" onClick={() => app.push(<Confirm title={`„${item.title}“ übernehmen?`} text="Aus der Idee wird ein richtiger Eintrag. Ab dann zählt er in eurem Budget mit." action="Übernehmen" act={{ msg: `„${item.title}“ zählt jetzt mit`, then: done, run: () => app.perform('activate_plan_item', { plan_item_id: item.id, version: item.version }) }} />)} />
      <Row k="lk" t="Bearbeiten" onClick={() => app.push(<EntryForm entry={item} idea />)} />
      <Row k="del" t="Verwerfen" onClick={() => app.push(<Confirm title="Idee verwerfen?" text="Sie verschwindet aus der Liste. An eurem Budget ändert sich nichts." action="Verwerfen" act={{ msg: 'Idee verworfen', then: done, run: () => app.perform('archive_plan_item', { plan_item_id: item.id, version: item.version }) }} />)} /></Card> : <p className="lead s">Diese Idee verwaltet {app.name(item.owner_member_id)}.</p>}
  </Page>;
}
