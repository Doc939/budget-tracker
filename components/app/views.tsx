'use client';
// Die vier Bereiche: Übersicht, Buchungen, Ausgleich, Planen.
import { useMemo, useState, type ReactNode } from 'react';
import { freeMoney, monthClosing, occurrencesForMonth, settlementSuggestions } from '../../lib/domain';
import { calculateScenarioMonth } from '../../lib/scenario';
import type { Occurrence } from '../../lib/types';
import { activeGoals, monthLines, myPairs, savedFor, type Line } from './data';
import { EntryDetail, EntryForm, pay } from './entry';
import { Tour } from './flow';
import { GoalForm, GoalPage, IdeaPage } from './goals';
import { AllEntries, Menu } from './group';
import { COLORS, CalcPage, CloseMonth, DebtForm, DebtPage, Household, PickPair, SettlePage, monthsToClose, pairName, pairText } from './money';
import { Avatar, Badge, Card, EntryBadge, Group, Icon, Page, Progress, Row, Seg, dayName, eur, eur0, lastDay, monthName, onDay, rhythm, shiftMonth, today, useApp } from './kit';

const thisMonth = () => today().slice(0, 7);

function Head({ title, month }: { title?: string; month?: boolean }) {
  const app = useApp(), year = app.month.slice(0, 4);
  return <header><div className="in">
    <h1>{month ? <button type="button" onClick={() => app.open(<MonthPicker />)} aria-label={`${monthName(app.month)} ${year}, Monat wählen`}>{monthName(app.month)}{year !== thisMonth().slice(0, 4) && <span>{year}</span>}<Icon n="r" /></button> : title}</h1>
    {month && <><button type="button" className="round" onClick={() => app.setMonth(shiftMonth(app.month, -1))} aria-label="Vorheriger Monat"><Icon n="l" /></button><button type="button" className="round" onClick={() => app.setMonth(shiftMonth(app.month, 1))} aria-label="Nächster Monat"><Icon n="r" /></button></>}
    <button type="button" className="round" onClick={() => app.open(<Menu />)} aria-label="Profil, Gruppe und Hilfe"><Avatar name={app.me.name} index={app.index(app.me.id)} /></button>
  </div></header>;
}
const BackToNow = () => { const app = useApp(), now = thisMonth(); return app.month === now ? null : <button type="button" className="text wide" style={{ justifySelf: 'start' }} onClick={() => app.setMonth(now)}>Zurück zu {monthName(now)}</button>; };

function MonthPicker() {
  const app = useApp(), [year, setYear] = useState(Number(app.month.slice(0, 4)));
  return <Page title="Monat wählen"><div className="year"><button type="button" className="round" aria-label="Vorheriges Jahr" disabled={year <= 2000} onClick={() => setYear(year - 1)}><Icon n="l" /></button><b>{year}</b><button type="button" className="round" aria-label="Nächstes Jahr" disabled={year >= 2099} onClick={() => setYear(year + 1)}><Icon n="r" /></button></div>
    <div className="months">{Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`).map(m => <button type="button" key={m} aria-current={m === app.month ? 'date' : undefined} onClick={() => { app.setMonth(m); app.close(); }}>{monthName(m)}</button>)}</div></Page>;
}

/** Offene eigene und gemeinsame Posten aus früheren Monaten. */
function useEarlier(): Line[] {
  const { s } = useApp(), now = thisMonth();
  return useMemo(() => {
    const open: Line[] = [];
    for (const e of s.entries) {
      if (e.kind !== 'expense' || e.scope !== 'shared' && e.owner_member_id !== s.me || e.archive_reason === 'paid') continue;
      const last = e.payment_schedule?.length ? e.payment_schedule.at(-1)!.date.slice(0, 7) : e.installment_count > 1 ? shiftMonth(e.date.slice(0, 7), e.installment_count - 1) : e.recurrence === 'once' ? e.date.slice(0, 7) : now;
      for (let m = e.date.slice(0, 7), i = 0; m < now && m <= last && i < 600; m = shiftMonth(m, 1), i++) { const occurrences: Occurrence[] = occurrencesForMonth(e, m, s.membership_periods); if (occurrences.length) open.push(...monthLines(s, { occurrences }).filter(l => l.rest > 0)); }
    }
    return open;
  }, [s, now]);
}

export function Overview() {
  const app = useApp(), { s, month, summary } = app, now = thisMonth(), past = month < now, f = freeMoney(s, month, s.me, summary), earlier = useEarlier();
  const lines = useMemo(() => monthLines(s, summary), [s, summary]), { pairs } = useMemo(() => myPairs(s), [s]);
  const todo = [...(month === now ? earlier : []), ...lines.filter(l => l.entry.kind === 'expense' && l.rest > 0 && (l.entry.scope === 'shared' || l.entry.owner_member_id === s.me))].sort((a, b) => a.date.localeCompare(b.date));
  const [all, setAll] = useState(false), closing = monthsToClose(s, month), next = monthName(shiftMonth(month, 1)), rest = f.closing?.rest_cents || 0;
  const base = Math.max(1, f.income + Math.max(0, f.carry), f.items + f.saved), w = (v: number) => `${Math.max(0, v) / base * 100}%`;
  const title = f.free < 0 ? 'Dir fehlen' : f.closing || past ? 'Frei ausgegeben' : 'Frei verfügbar';
  const sub = f.free < 0 ? f.income ? 'Deine Posten sind höher als deine Einnahmen.' : 'Trag deine Einnahmen ein, dann stimmt die Rechnung.' : f.closing ? rest > 0 ? `${eur(rest)} mitgenommen in den ${next}` : rest < 0 ? `${eur(-rest)} überzogen` : 'Monat abgeschlossen' : past ? 'Noch nicht abgeschlossen' : `Rund ${eur0(f.free * 7 / lastDay(month))} pro Woche`;
  const tasks: ReactNode[] = [
    ...closing.map(m => <Row key={m} icon={<Badge n="cal" c="#f08600" />} t={`${monthName(m)} abschließen`} s="Ist Geld übrig geblieben?" onClick={() => app.open(<CloseMonth month={m} />)} />),
    ...(all ? todo : todo.slice(0, 4)).map(l => { const late = l.date < today(); return <Row key={l.key + l.period} plain icon={<EntryBadge entry={l.entry} />} t={l.entry.title} s={<><b className="n">{eur(l.next)}</b> · <span className={late ? 'late' : ''}>{late ? `Überfällig seit ${dayName(l.date)}` : dayName(l.date)}</span></>} onClick={() => app.open(<EntryDetail id={l.entry.id} line={l} />)} extra={<button type="button" className="pill" aria-label={`${l.entry.title} als bezahlt markieren`} onClick={() => void pay(app, l)}><span>Bezahlt</span></button>} />; }),
    ...(todo.length > 4 ? [<Row key="all" k="lk" plain t={all ? 'Weniger anzeigen' : `Alle ${todo.length} anzeigen`} onClick={() => setAll(!all)} />] : []),
    ...(month === now ? pairs.filter(p => p.net).slice(0, 3).map(p => <Row key={p.id} icon={<Badge n="swap" c="#007aff" />} t={`Ausgleich mit ${pairName(app, p.id)}`} s={pairText(app, p)} val={eur(Math.abs(p.net))} onClick={() => app.go('aus')} />) : []),
  ];
  const dot = (c: string, label: string, v: number) => <span><i style={{ background: c }} />{label}<b className="n">{eur0(v)}</b></span>;
  return <><Head month /><div className="in page two"><BackToNow />
    <button type="button" className="hero wide" onClick={() => app.open(<CalcPage />)}><span className="s">{title}</span><b>{eur(Math.abs(f.free < 0 ? f.free : f.spent))}</b><span className="s">{sub}</span>
      <div className="bar" aria-hidden="true"><i style={{ width: w(f.items), background: COLORS.items }} />{f.saved > 0 && <i style={{ width: w(f.saved), background: COLORS.saved }} />}<i style={{ flex: 1, background: COLORS.free }} /></div>
      <div className="leg">{dot(COLORS.items, 'Posten', f.items)}{dot(COLORS.saved, 'Gespart', f.saved)}{dot(COLORS.free, 'Frei', f.free)}</div><span className="more-l">So wird gerechnet<Icon n="r" /></span></button>
    {!app.seen && <div className="card wide"><Row icon={<Badge n="star" c="#007aff" />} t="Neu hier?" s="So funktioniert die App" onClick={() => app.open(<Tour />)} /></div>}
    <Group title="Jetzt zu tun">{tasks.length ? tasks : <p className="none">Alles erledigt</p>}</Group>
    <Group title="Eure Gruppe">
      {s.members.filter(m => m.status === 'active').map(m => { const o = freeMoney(s, month, m.id, summary), r = o.closing?.rest_cents || 0, low = o.free < 0, before = monthName(shiftMonth(month, -1)); return <Row key={m.id} icon={<Avatar name={m.name} index={app.index(m.id)} />} t={m.name + (m.id === s.me ? ' (du)' : '')} s={o.closing ? r > 0 ? `${eur(r)} mitgenommen` : r < 0 ? `${eur(-r)} überzogen` : 'Monat abgeschlossen' : o.carry ? `${o.carry > 0 ? 'Mit' : 'Ohne'} ${eur(Math.abs(o.carry))} aus ${before}` : low ? 'Zu wenig eingeplant' : past ? 'Frei ausgegeben' : 'Frei verfügbar'} val={eur(low ? o.free : o.spent)} vk={low ? 'late' : ''} onClick={() => app.go('buch', m.id === s.me ? 'ich' : m.id)} />; })}
      {month <= now && !closing.includes(month) && <Row k="lk" t={f.closing ? 'Abschluss ändern' : `${monthName(month)} abschließen`} onClick={() => app.open(<CloseMonth month={month} />)} />}
      <Row k="lk" t="Alle zusammen" onClick={() => app.open(<Household />)} />
    </Group>
  </div></>;
}

export function Bookings() {
  const app = useApp(), { s, month, summary, filter } = app, [find, setFind] = useState(''), now = thisMonth(), f = freeMoney(s, month, s.me, summary);
  const person = !['alle', 'gem', 'ich'].includes(filter) ? filter : '', q = find.trim().toLowerCase();
  const list = useMemo(() => monthLines(s, summary), [s, summary]).filter(({ entry: e }) => (filter === 'alle' || (filter === 'gem' ? e.scope === 'shared' : e.scope === 'personal' && e.owner_member_id === (person || s.me))) && `${e.title} ${e.category} ${e.notes} ${e.reference || ''} ${e.scope === 'shared' ? 'gemeinsam' : app.name(e.owner_member_id)}`.toLowerCase().includes(q));
  const row = (l: Line) => {
    const e = l.entry, inc = e.kind === 'income', late = l.rest > 0 && l.date < today() && !inc, tag = e.scope === 'shared' ? 'Gemeinsam' : e.owner_member_id !== s.me ? app.name(e.owner_member_id) : '';
    return <Row key={l.key} plain icon={<EntryBadge entry={e} />} t={e.title} s={<><span className={late ? 'late' : l.rest > 0 && !inc ? 'due' : ''}>{late ? 'Überfällig' : dayName(l.date)}</span>{tag && ` · ${tag}`}{l.info && ` · ${l.info}`}{l.rest > 0 && l.rest < l.amount && ` · von ${eur(l.amount)}`}</>} val={`${inc ? '+ ' : ''}${eur(l.rest > 0 ? l.rest : l.amount)}`} vk={inc ? 'ok' : ''} onClick={() => app.open(<EntryDetail id={e.id} line={l} />)} />;
  };
  const block = (title: string, rows: Line[], sum: (l: Line) => number) => rows.length > 0 && <Group title={title} right={eur(rows.reduce((t, l) => t + sum(l), 0))}>{rows.map(row)}</Group>;
  const cost = list.filter(l => l.entry.kind === 'expense'), free = !q && !person && filter !== 'gem' && f.spent > 0;
  return <><Head month /><div className="in page"><div className="narrow col" style={{ gap: 14 }}><BackToNow />
    <Seg label="Buchungen filtern" value={filter} onChange={app.setFilter} options={[['alle', 'Alle'], ['gem', 'Gemeinsam'], ['ich', 'Nur ich']]} />
    <label className="search"><Icon n="find" /><input type="search" aria-label="Buchungen durchsuchen" placeholder="Suchen" value={find} onChange={e => setFind(e.target.value)} /></label>
    {person && <Card><Row icon={<Avatar name={app.name(person)} index={app.index(person)} />} t={`Nur ${app.name(person)}`} extra={<button type="button" className="pill" onClick={() => app.setFilter('alle')}><span>Alle zeigen</span></button>} /></Card>}
  </div><div className="narrow col">
    {free && <Card><Row icon={<Badge n="wallet" c="#28a745" />} plain t={f.closing || month < now ? 'Frei ausgegeben' : 'Frei verfügbar'} s="Zählt als ausgegeben" val={eur(f.spent)} onClick={month <= now ? () => app.open(<CloseMonth month={month} />) : undefined} /></Card>}
    {block('Noch offen', cost.filter(l => l.rest > 0), l => l.rest)}{block('Bezahlt', cost.filter(l => l.rest <= 0), l => l.amount)}{block('Einnahmen', list.filter(l => l.entry.kind === 'income'), l => l.amount)}
    {!list.length && !free && <p className="none">{q ? 'Nichts gefunden' : 'In diesem Monat steht hier nichts.'}</p>}
    <Card><Row k="lk" t="Alle Einträge verwalten" s="Auch beendete und gerade nicht fällige" onClick={() => app.open(<AllEntries />)} /></Card>
  </div></div></>;
}

export function Balance() {
  const app = useApp(), { s } = app, { pairs, items } = useMemo(() => myPairs(s), [s]), net = pairs.reduce((sum, p) => sum + p.net, 0), one = pairs.length === 1 ? pairs[0] : null, [count, setCount] = useState(12);
  const open = pairs.flatMap(p => p.items).sort((a, b) => b.date.localeCompare(a.date)), tips = s.members.filter(m => m.status === 'active').length > 2 ? settlementSuggestions(s) : [];
  const title = one ? pairText(app, one) : !pairs.length ? app.others.length ? 'Ihr seid quitt' : 'Noch niemand da' : net > 0 ? 'Du bekommst insgesamt' : net < 0 ? 'Du schuldest insgesamt' : 'Unterm Strich ausgeglichen';
  const take = (text: string, run: () => Promise<import('../../lib/types').Snapshot>) => <button type="button" className="pill" aria-label={`${text} zurücknehmen`} onClick={() => void app.act({ msg: `${text} zurückgenommen`, run })}><span>Zurücknehmen</span></button>;
  const done = [
    ...s.settlements.filter(x => !x.voided_at).map(x => ({ id: x.id, at: x.date + x.created_at, t: `${app.name(x.from_member_id)} an ${app.name(x.to_member_id)}`, s: `${eur(x.amount_cents)} · ${dayName(x.date)}`, extra: x.from_member_id === s.me || x.recorded_by === s.me ? take('Zahlung', () => app.perform(x.debt_ref ? 'void_debt_payment' : 'void_settlement', { id: x.id })) : null })),
    ...(s.debt_payments || []).filter(x => !x.voided_at).map(x => { const i = items.find(y => y.ref === x.debt_ref); return { id: x.id, at: x.date + x.created_at, t: i ? `${pairName(app, i.debtor)} an ${pairName(app, i.creditor)}` : 'Rückzahlung', s: `${eur(x.amount_cents)} · ${dayName(x.date)}`, extra: x.recorded_by === s.me ? take('Zahlung', () => app.perform('void_debt_payment', { id: x.id })) : null }; }),
    ...(s.offsets || []).filter(x => !x.voided_at).map(x => ({ id: x.id, at: x.date + x.created_at, t: `${app.name(x.member_a)} und ${app.name(x.member_b)}`, s: `${eur(x.amount_cents)} verrechnet · ${dayName(x.date)}`, extra: [x.member_a, x.member_b].includes(s.me) ? take('Verrechnung', () => app.perform('void_offset', { offset_id: x.id })) : null })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return <><Head title="Ausgleich" /><div className="in page"><div className="narrow col">
    <div className="hero" style={{ textAlign: 'center', paddingBottom: 18 }}><span className="s">{title}</span><b>{eur(Math.abs(net))}</b>{pairs.length ? <button type="button" className="btn" style={{ marginTop: 14 }} onClick={() => app.open(one ? <SettlePage id={one.id} /> : <PickPair />)}>Ausgleichen</button> : <span className="s">Nichts offen</span>}</div>
    {pairs.length > 1 && <Group title="Mit wem?">{pairs.map(p => <Row key={p.id} icon={<Avatar name={pairName(app, p.id)} index={app.index(p.id)} />} t={pairName(app, p.id)} s={p.net > 0 ? 'Schuldet dir' : p.net < 0 ? 'Bekommt Geld von dir' : 'Lässt sich verrechnen'} val={eur(Math.abs(p.net))} vk={p.net > 0 ? 'ok' : ''} onClick={() => app.open(<SettlePage id={p.id} />)} />)}</Group>}
    {tips.length > 0 && <Group title="Kürzester Weg für alle" foot="So viele Zahlungen genügen, damit in der Gruppe alle quitt sind.">{tips.map((x, i) => { const mine = x.from_member_id === s.me || x.to_member_id === s.me, other = x.from_member_id === s.me ? x.to_member_id : x.from_member_id; return <Row key={i} t={`${app.name(x.from_member_id)} an ${app.name(x.to_member_id)}`} val={eur(x.amount_cents)} onClick={mine ? () => app.open(<SettlePage id={other} suggest={{ from: x.from_member_id, cents: x.amount_cents }} />) : undefined} />; })}</Group>}
    <Group title="Wie es sich zusammensetzt">{open.slice(0, count).map(i => { const lent = i.creditor === s.me, who = pairName(app, lent ? i.debtor : i.creditor); return <Row key={i.ref} t={i.reason} s={`${lent ? `${who} schuldet dir` : `Du schuldest ${who}`} · ${dayName(i.date)}${i.due_date ? ` · bis ${dayName(i.due_date)}` : ''}`} val={`${lent ? '+' : '−'} ${eur(i.remaining_cents)}`} vk={lent ? 'ok' : ''} onClick={() => app.open(<DebtPage item={i} />)} />; })}
      {pairs.filter(p => p.surplus).map(p => <Row key={`s${p.id}`} t="Zu viel gezahlt" s={p.surplus > 0 ? `Von dir an ${pairName(app, p.id)}` : `Von ${pairName(app, p.id)} an dich`} val={`${p.surplus > 0 ? '+' : '−'} ${eur(Math.abs(p.surplus))}`} />)}
      {open.length > count && <Row k="lk" plain t="Mehr anzeigen" onClick={() => setCount(count + 50)} />}<Row k="lk" t="Auslage eintragen" onClick={() => app.open(<NewDebt />)} /></Group>
    {done.length > 0 && <Group title="Erledigt">{done.slice(0, 12).map(d => <Row key={d.id} t={d.t} s={d.s} extra={d.extra} />)}{done.length > 12 && <Row k="lk" t={`Alle ${done.length} anzeigen`} onClick={() => app.open(<Page title="Erledigt"><Card>{done.map(d => <Row key={d.id} t={d.t} s={d.s} />)}</Card></Page>)} />}</Group>}
  </div></div></>;
}
function NewDebt() { const app = useApp(); return <Page title="Auslage"><p className="big">Wer hat bezahlt?</p><Card><Row icon={<Badge n="user" c="#007aff" />} t="Ich für jemanden" s="Du bekommst den vollen Betrag zurück" onClick={() => app.push(<DebtForm mine />)} /><Row icon={<Badge n="user" c="#8944ab" />} t="Jemand für mich" s="Du schuldest den vollen Betrag" onClick={() => app.push(<DebtForm />)} /></Card></Page>; }

export function Planning() {
  const app = useApp();
  return <><Head title="Planen" month={app.plan === 'ideen'} /><div className="in page"><div className="narrow col" style={{ gap: 20 }}><Seg label="Ansicht" value={app.plan} onChange={app.setPlan} options={[['ziele', 'Sparziele'], ['ideen', 'Durchrechnen']]} />{app.plan === 'ziele' ? <Goals /> : <Ideas />}</div></div></>;
}
function Goals() {
  const app = useApp(), { s } = app, goals = activeGoals(s);
  return <Group foot={goals.length ? 'Tippe auf ein Ziel, um etwas einzuzahlen.' : undefined}>{!goals.length && <p className="none">Wofür möchtet ihr sparen?</p>}
    {goals.map(g => { const saved = savedFor(s, g); return <Row key={g.id} t={g.name} s={<><Progress value={saved} max={g.target_cents} /><span className="n">{eur(saved)} von {eur(g.target_cents)}</span>{g.due_date && ` · bis ${dayName(g.due_date)}`}</>} onClick={() => app.open(<GoalPage id={g.id} />)} />; })}
    <Row k="lk" t="Neues Sparziel" onClick={() => app.open(<GoalForm />)} /></Group>;
}
function Ideas() {
  const app = useApp(), { s, month, picked } = app, items = (s.plan_items || []).filter(i => !i.archived_at), on = items.filter(i => picked.includes(i.id));
  const plan = useMemo(() => calculateScenarioMonth(s, month, on), [s, month, picked]); // eslint-disable-line react-hooks/exhaustive-deps
  const with_ = (id: string) => freeMoney(s, month, id, plan).free, without = (id: string) => freeMoney(s, month, id, app.summary).free, mine = with_(s.me), late = on.filter(i => !occurrencesForMonth(i, month, s.membership_periods).length);
  return <div className="col"><div className="hero" style={{ textAlign: 'center', paddingBottom: 18 }}><span className="s">Frei mit deiner Auswahl</span><b className={mine < 0 ? 'late' : ''}>{eur(mine)}</b><span className="s">Ohne Auswahl {eur(without(s.me))}</span></div>
    <Group title="Was wäre, wenn?" foot={late.length ? `${late.map(i => `„${i.title}“`).join(', ')} ${late.length > 1 ? 'fallen' : 'fällt'} in diesem Monat nicht an. Wähle oben einen anderen Monat.` : 'Nur zum Ausprobieren. Es zählt erst, wenn du es übernimmst.'}>{items.map(i => <Row key={i.id} plain t={i.title} s={`${eur(i.amount_cents)} · ${rhythm(i)} · ab ${onDay(i.date).replace('am ', '')}${i.scope === 'shared' ? ' · Gemeinsam' : i.owner_member_id !== s.me ? ` · ${app.name(i.owner_member_id)}` : ''}`} onClick={() => app.open(<IdeaPage item={i} />)} extra={<label className="sw"><span className="sr">{i.title} mitrechnen</span><input type="checkbox" role="switch" checked={picked.includes(i.id)} onChange={e => app.setPicked(e.target.checked ? [...picked, i.id] : picked.filter(x => x !== i.id))} /></label>} />)}
      <Row k="lk" t="Idee hinzufügen" onClick={() => app.open(<EntryForm idea preset={{ rec: 'monthly', category: 'Sonstiges' }} />)} /></Group>
    {on.length > 0 && app.others.length > 0 && <Group title="Das bleibt jedem frei">{s.members.filter(m => m.status === 'active').map(m => { const v = with_(m.id), d = v - without(m.id); return <Row key={m.id} icon={<Avatar name={m.name} index={app.index(m.id)} />} t={m.name + (m.id === s.me ? ' (du)' : '')} s={d ? `${eur(Math.abs(d))} ${d < 0 ? 'weniger' : 'mehr'}` : 'Ändert sich nicht'} val={eur(v)} vk={v < 0 ? 'late' : ''} />; })}</Group>}
  </div>;
}
