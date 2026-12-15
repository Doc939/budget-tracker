'use client';
// Eintrag anlegen, ändern, bezahlen und ansehen. Ideen zum Durchrechnen nutzen dasselbe Formular.
import { useEffect, useRef, useState } from 'react';
import { monthClosing, occurrencesForMonth, splitEqual, splitWeighted } from '../../lib/domain';
import type { Entry, PlanItem, Share } from '../../lib/types';
import { added, monthLines, nextDateAfterThisMonth, rights, type Line } from './data';
import { Amount, CATEGORIES, Card, Confirm, DateField, Err, Field, Group, Icon, MoneyField, More, Page, RHYTHM, Row, Seg, Select, Switch, Text, amountError, cents, dayName, eur, monthName, onDay, rhythm, today, useApp, type AppState } from './kit';

type Rec = Entry['recurrence'] | 'rates';
export interface Preset { inc?: boolean; shared?: boolean; split?: boolean; rec?: Rec; title?: string; category?: string }
type Method = 'equal' | 'amount' | 'percent';
interface Problems { amount?: string; title?: string; split?: string; rows?: string; date?: string }
const IDEAS = {
  once: [['Wocheneinkauf', 'Lebensmittel'], ['Drogerie', 'Haushalt'], ['Restaurant', 'Freizeit'], ['Tanken', 'Mobilität']],
  fix: [['Miete', 'Wohnen'], ['Strom', 'Wohnen'], ['Internet', 'Haushalt'], ['Versicherung', 'Versicherungen'], ['Streaming', 'Abonnements']],
  inc: [['Gehalt', 'Gehalt'], ['Nebenjob', 'Gehalt'], ['Rückerstattung', 'Sonstiges']],
};
const FIXED_SPLIT = 'Die Anteile müssen zusammen den ganzen Betrag ergeben.';
const sameShares = (a: Share[], b: Share[]) => a.length === b.length && a.every(x => b.some(y => y.member_id === x.member_id && y.amount_cents === x.amount_cents));

/** `idea`: zählt nicht mit. `follow`: löst einen laufenden Eintrag ab dem Folgemonat mit neuem Betrag ab. */
export function EntryForm({ entry: base, preset = {}, idea, follow }: { entry?: Entry | PlanItem; preset?: Preset; idea?: boolean; follow?: boolean }) {
  const app = useApp(), { s, me } = app;
  const editing = !!base && !follow, locked = editing && !idea && rights(s, base!).locked;
  const inc = base ? base.kind === 'income' : !!preset.inc, draft = base ? {} : app.draft.current;
  const start = follow ? nextDateAfterThisMonth(s, base!) || today() : base?.date || draft.date || (app.month === today().slice(0, 7) ? today() : `${app.month}-01`);
  const [amount, setAmount] = useState(base ? eur(base.amount_cents) : draft.amount || '');
  const [title, setTitle] = useState(base?.title || draft.title || preset.title || '');
  const [date, setDate] = useState(start);
  const [scope, setScope] = useState<'me' | 'all'>((base ? base.scope === 'shared' : preset.shared) ? 'all' : 'me');
  const [rec, setRec] = useState<Rec>(base ? base.installment_count > 1 || base.payment_schedule?.length ? 'rates' : base.recurrence : preset.rec || 'once');
  const [plan, setPlan] = useState<'same' | 'own'>(base?.payment_schedule?.length ? 'own' : 'same');
  const [count, setCount] = useState(String(base && base.installment_count > 1 ? base.installment_count : 6));
  const [rows, setRows] = useState<{ id: string; date: string; amount: string }[]>(() => base?.payment_schedule?.map(r => ({ id: r.id, date: r.date, amount: eur(r.amount_cents) })) || [{ id: crypto.randomUUID(), date: start, amount: '' }]);
  const [end, setEnd] = useState(base?.end_date || '');
  const [category, setCategory] = useState(base?.category || preset.category || (inc ? 'Gehalt' : 'Haushalt'));
  const [notes, setNotes] = useState(base?.notes || ''), [reference, setReference] = useState(base?.reference || '');
  const [secret, setSecret] = useState(base ? base.visibility === 'private' : true);
  const [owner, setOwner] = useState(base?.owner_member_id || me.id);
  const [paid, setPaid] = useState<boolean | null>(null), [bad, setBad] = useState<Problems>({});
  const clear = (key: keyof Problems) => setBad(x => ({ ...x, [key]: '' }));
  const titleField = useRef<HTMLInputElement>(null);

  // Beim Zurückgehen im geführten Weg bleiben Betrag, Name und Datum erhalten.
  const live = useRef({ amount, title, date }); live.current = { amount, title, date };
  useEffect(() => () => { if (!base) app.draft.current = live.current; }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const shared = scope === 'all' && !inc;
  const people = s.members.filter(m => m.status === 'active' || base?.shares.some(x => x.member_id === m.id));
  const even = !!base?.shares.length && sameShares(base.shares, splitEqual(base.amount_cents, base.shares.map(x => x.member_id)));
  const [mode, setMode] = useState<'all' | 'selected'>(base?.scope === 'shared' ? base.allocation_mode || 'selected' : preset.split ? 'selected' : 'all');
  const [method, setMethod] = useState<Method>(even ? 'equal' : 'amount');
  const [picked, setPicked] = useState<string[]>(base?.shares.length ? base.shares.map(x => x.member_id) : people.map(m => m.id));
  const [weights, setWeights] = useState<Record<string, string>>(() => Object.fromEntries((even ? [] : base?.shares || []).map(x => [x.member_id, eur(x.amount_cents)])));
  const two = people.length === 2 && people.some(m => m.id === me.id), other = people.find(m => m.id !== me.id);

  const rates = rec === 'rates' && !inc, ownDates = rates && plan === 'own';
  const total = cents(amount), valid = total > 0, n = Math.max(2, Math.min(360, Number.parseInt(count, 10) || 0));
  const percent = (id: string) => Number((weights[id] || '').replace(/%/g, '').replace(',', '.').trim() || 0);
  const typed = (id: string) => weights[id]?.trim() ? cents(weights[id]) : 0;
  const shares = ((): Share[] => {
    if (!shared || !valid) return [];
    if (mode === 'all') return splitEqual(total, people.filter(m => m.status === 'active').map(m => m.id));
    if (method === 'equal') return picked.length ? splitEqual(total, picked) : [];
    if (method === 'percent') { const list = people.map(m => ({ member_id: m.id, weight: percent(m.id) })).filter(x => x.weight > 0); return list.length ? splitWeighted(total, list) : []; }
    if (two) { if (!weights[me.id]?.trim()) return []; const own = cents(weights[me.id]); return own >= 0 && own <= total ? [{ member_id: me.id, amount_cents: own }, { member_id: other!.id, amount_cents: total - own }].filter(x => x.amount_cents > 0) : []; }
    return people.map(m => ({ member_id: m.id, amount_cents: typed(m.id) })).filter(x => x.amount_cents !== 0);
  })();
  const spread = shares.reduce((sum, x) => sum + x.amount_cents, 0), rowSum = rows.reduce((sum, r) => sum + (cents(r.amount) || 0), 0);
  const canPay = !base && !idea && owner === me.id, isPaid = canPay && (paid ?? (rec === 'once' && date <= today()));

  function build(): Record<string, unknown> | null {
    const p: Problems = {};
    if (!valid) p.amount = amountError(amount);
    else if (rates && !ownDates && total < n) p.amount = 'Der Betrag ist zu klein für so viele Raten.';
    if (!title.trim()) p.title = inc ? 'Woher kommt das Geld?' : 'Wofür ist es? Ein Wort genügt.';
    if (!date && !ownDates) p.date = 'Bitte ein Datum wählen.'; else if (end && rec !== 'once' && !rates && end < date) p.date = 'Das Ende liegt vor dem ersten Termin.';
    if (valid && !locked && ownDates && (rows.some(r => !r.date || !(cents(r.amount) > 0)) || rowSum !== total)) p.rows = `Jeder Termin braucht Datum und Betrag, zusammen ${eur(total)}.`;
    if (valid && !locked && shared && mode === 'selected') {
      if (method === 'percent' && Math.abs(people.reduce((sum, m) => sum + percent(m.id), 0) - 100) > .0001) p.split = 'Die Prozentwerte müssen zusammen 100 ergeben.';
      else if (!shares.length) p.split = method === 'equal' ? 'Wähle mindestens eine Person.' : two ? `Dein Anteil liegt zwischen 0 und ${eur(total)}.` : FIXED_SPLIT;
      else if (spread !== total) p.split = FIXED_SPLIT;
    }
    setBad(p); if (Object.keys(p).length) { if (!p.amount && p.title) titleField.current?.focus(); return null; }
    const details = { title: title.trim(), category, notes: notes.trim(), reference: reference.trim(), visibility: shared ? 'group' : secret ? 'private' : 'group' };
    if (locked) return { id: base!.id, version: base!.version, kind: base!.kind, scope: base!.scope, amount_cents: base!.amount_cents, date: base!.date, recurrence: base!.recurrence, end_date: base!.end_date, installment_count: base!.installment_count, allocation_mode: base!.allocation_mode || 'selected', shares: base!.shares, ...(base!.payment_schedule ? { payment_schedule: base!.payment_schedule } : {}), ...details };
    const schedule = ownDates ? rows.map(r => ({ id: r.id, date: r.date, amount_cents: cents(r.amount) })).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) : null;
    return {
      ...(editing ? { id: base!.id, version: base!.version } : { id: crypto.randomUUID() }), ...(!editing && !idea && !shared && owner !== me.id ? { target_member_id: owner } : {}),
      kind: inc ? 'income' : 'expense', scope: shared ? 'shared' : 'personal', ...details, amount_cents: total, date: schedule ? schedule[0].date : date,
      recurrence: rates ? 'once' : rec, end_date: rates || rec === 'once' ? null : end || null, installment_count: rates && !ownDates ? n : 1, ...(schedule ? { payment_schedule: schedule } : {}),
      allocation_mode: shared ? mode : 'selected', shares: shared && mode === 'selected' ? shares : [],
    };
  }
  async function save() {
    const e = build(); if (!e) return; const id = e.id as string, period = String(e.date).slice(0, 7);
    if (idea) return app.act({
      msg: editing ? 'Idee geändert' : 'Idee hinzugefügt', run: () => app.perform('save_plan_item', { plan_item: e }),
      undo: editing ? undefined : async (_, a) => { const item = a.plan_items?.find(x => x.id === id); if (item) await app.perform('archive_plan_item', { plan_item_id: id, version: item.version }); },
      then: () => { if (!editing) app.setPicked([...app.picked, id]); app.setPlan('ideen'); app.go('plan'); },
    });
    if (follow) return app.act({
      msg: `Neuer Betrag ab ${monthName(period)}`,
      run: async () => { await app.perform('archive_entry', { entry_id: base!.id, version: base!.version }); try { return await app.perform('save_entry', { entry: e }); } catch (err) { await app.perform('restore_entry', { entry_id: base!.id }).catch(() => undefined); throw err; } },
    });
    if (editing) return app.act({ msg: 'Gespeichert', run: () => app.perform('save_entry', { entry: e }) });
    let missed = false;
    return app.act({
      msg: `„${title.trim()}“ gespeichert`, then: () => { app.setMonth(period); if (missed) app.say('Gespeichert, aber die Zahlung fehlt noch. Tippe beim Eintrag auf „Bezahlt“.'); },
      run: async () => {
        const after = await app.perform('save_entry', { entry: e }), saved = after.entries.find(x => x.id === id);
        const first = isPaid && saved ? occurrencesForMonth(saved, period, after.membership_periods)[0] : undefined; if (!first) return after;
        try { return await app.perform('add_payment', { entry_id: id, ...(first.occurrence_id ? { occurrence_id: first.occurrence_id } : {}), amount_cents: first.amount_cents, date: first.date > today() ? today() : first.date, period }); } catch { missed = true; return after; }
      },
      undo: async (_, a) => { let now = a; for (const p of a.payments.filter(x => x.entry_id === id && !x.voided_at)) now = await app.perform('void_payment', { payment_id: p.id }); const x = now.entries.find(y => y.id === id); if (x) await app.perform('delete_entry', { entry_id: id, version: x.version }); },
    });
  }

  const chips = inc ? IDEAS.inc : rec === 'once' ? IDEAS.once : IDEAS.fix, ownShare = shares.find(x => x.member_id === me.id)?.amount_cents || 0, rest = spread - ownShare;
  const hint = rates && valid && !ownDates ? <>Je Monat etwa <b className="n">{eur(Math.round(total / n))}</b>.</>
    : shared && valid && spread === total ? <>Du trägst <b className="n">{eur(ownShare)}</b>{app.others.length ? <>, {app.them} <b className="n">{eur(rest)}</b></> : null}.{isPaid && rec === 'once' && rest > 0 ? app.others.length === 1 ? ` ${app.them} schuldet dir danach diesen Anteil.` : ' Das schulden sie dir danach.' : ''}</>
      : base || idea || rates ? null : rec !== 'once' ? 'Steht ab jetzt automatisch in jedem passenden Monat.' : inc || shared ? null : 'Kleine Einkäufe musst du nicht eintragen.';
  const word = rates ? 'Gesamtbetrag' : 'Betrag', label = base || idea ? word : `${word} · ${inc ? '' : shared ? 'Gemeinsam · ' : 'Nur für mich · '}${rec === 'rates' ? 'In Raten' : RHYTHM[rec]}`;
  const changeScope = (editing || idea) && !locked && !inc && (!base || base.owner_member_id === me.id);
  const follows = locked && base!.recurrence !== 'once' && rights(s, base!).end ? nextDateAfterThisMonth(s, base!) : null;
  const nameOf = (id: string, text: string) => text + (id === me.id ? ' (du)' : '');

  return <Page title={idea ? editing ? 'Idee ändern' : 'Idee durchrechnen' : follow ? 'Neuer Betrag' : editing ? 'Bearbeiten' : inc ? 'Neue Einnahme' : 'Neue Ausgabe'} action={editing ? 'Änderungen speichern' : idea ? 'Hinzufügen' : 'Speichern'} onSubmit={save}>
    {locked && <div className="warn"><b>Betrag und Termine sind fest</b><span className="s">Es gibt schon Zahlungen oder frühere Monate. So bleibt euer Verlauf richtig.</span>{follows && <button type="button" className="text" style={{ justifySelf: 'start', padding: 0 }} onClick={() => app.push(<EntryForm entry={base} follow />)}>Neuer Betrag ab {monthName(follows.slice(0, 7))}</button>}</div>}
    {follow && <p className="lead s">Der alte Eintrag endet mit diesem Monat. Der neue übernimmt ab dem ersten Termin.</p>}
    <Amount label={label} value={amount} onChange={v => { setAmount(v); clear('amount'); }} error={bad.amount} disabled={locked} autoFocus={!base && !amount} />
    <div><Card>
      <Field label={idea ? 'Was?' : inc ? 'Woher?' : 'Wofür?'}><input ref={titleField} autoComplete="off" maxLength={100} value={title} placeholder={idea ? 'Musikschule' : inc ? 'Gehalt' : rates ? 'Laptop' : rec === 'once' ? 'Wocheneinkauf' : 'Miete'} aria-invalid={!!bad.title} onChange={e => { setTitle(e.target.value); clear('title'); }} /></Field>
      {!base && !rates && !idea && <div className="chips">{chips.map(([t, c]) => <button key={t} type="button" onClick={() => { setTitle(t); setCategory(c); clear('title'); }}>{t}</button>)}</div>}
    </Card><Err>{bad.title}</Err></div>
    {changeScope && <Seg label="Für wen?" value={scope} onChange={setScope} options={[['me', 'Nur für mich'], ['all', 'Gemeinsam']]} />}
    <div><Card>
      {!ownDates && <DateField label={rates ? 'Erste Rate' : rec !== 'once' ? editing ? 'Beginn' : 'Zum ersten Mal' : base || idea ? 'Datum' : 'Wann?'} value={date} disabled={locked} onChange={v => { setDate(v); clear('date'); }} />}
      {(base || idea) && <Select<Rec> label="Wiederholung" value={rec} disabled={locked} onChange={setRec} options={[...Object.entries(RHYTHM) as [Rec, string][], ...(inc ? [] : [['rates', 'In Raten'] as [Rec, string]])]} />}
      {rates && !ownDates && <Field label="Anzahl der Raten"><input inputMode="numeric" value={count} disabled={locked} onChange={e => setCount(e.target.value.replace(/\D/g, '').slice(0, 3))} onBlur={() => setCount(String(n))} /></Field>}
      {canPay && <Switch label={inc ? 'Schon erhalten' : shared ? 'Schon von dir bezahlt' : 'Schon bezahlt'} hint={rates ? 'Gilt für die erste Rate' : rec !== 'once' ? 'Gilt für den ersten Termin' : 'Wird gleich mit erfasst'} checked={isPaid} onChange={setPaid} />}
    </Card><Err>{bad.date}</Err>{hint && <p className="say" aria-live="polite">{hint}</p>}</div>
    {rates && !idea && <div><Seg label="Wie sind die Raten?" value={plan} disabled={locked} onChange={setPlan} options={[['same', 'Monatlich gleich'], ['own', 'Eigene Termine']]} />
      {ownDates && <div style={{ marginTop: 12 }}><Card>
        {rows.map((r, i) => { const set = (v: Partial<typeof r>) => { setRows(list => list.map(x => x.id === r.id ? { ...x, ...v } : x)); clear('rows'); }; return <div className="fr" key={r.id}><input type="date" aria-label={`Datum von Termin ${i + 1}`} value={r.date} disabled={locked} style={{ margin: 0 }} onChange={e => set({ date: e.target.value })} /><input inputMode="decimal" aria-label={`Betrag von Termin ${i + 1}`} placeholder="0,00 €" value={r.amount} disabled={locked} onFocus={() => set({ amount: r.amount.replace(/\s*€/, '') })} onBlur={() => { if (cents(r.amount) > 0) set({ amount: eur(cents(r.amount)) }); }} onChange={e => set({ amount: e.target.value })} />{rows.length > 1 && !locked && <button type="button" className="round" aria-label={`Termin ${i + 1} entfernen`} onClick={() => setRows(list => list.filter(x => x.id !== r.id))}><Icon n="x" /></button>}</div>; })}
        {!locked && rows.length < 360 && <Row k="lk" plain t="Termin hinzufügen" onClick={() => setRows(list => [...list, { id: crypto.randomUUID(), date: '', amount: valid && total > rowSum ? eur(total - rowSum) : '' }])} />}
      </Card><Err>{bad.rows}</Err><p className="say n">{eur(rowSum)} von {eur(valid ? total : 0)} verteilt</p></div>}</div>}
    {shared && (base || idea || preset.split) && <section className="grp"><h2>Aufteilung</h2>
      <Seg label="Wer teilt sich die Kosten?" value={mode} disabled={locked} onChange={setMode} options={[['all', 'Alle gleich'], ['selected', 'Anders teilen']]} />
      {mode === 'all' ? <p className="foot">Alle Mitglieder zahlen gleich viel. Wer später dazukommt, teilt ab dann mit.</p> : <div style={{ marginTop: 12 }}><Card>
        <Select<Method> label="Wie?" value={method} disabled={locked} onChange={v => { setMethod(v); setWeights({}); clear('split'); }} options={[['amount', 'In Euro'], ['percent', 'In Prozent'], ['equal', 'Gleich, nur Ausgewählte']]} />
        {method === 'equal' ? people.map(m => <Switch key={m.id} label={nameOf(m.id, m.name)} hint={picked.includes(m.id) && valid ? eur(shares.find(x => x.member_id === m.id)?.amount_cents || 0) : undefined} checked={picked.includes(m.id)} disabled={locked} onChange={v => setPicked(list => v ? [...list, m.id] : list.filter(x => x !== m.id))} />)
          : method === 'amount' && two ? <><MoneyField label="Dein Anteil" value={weights[me.id] || ''} disabled={locked} onChange={v => { setWeights({ [me.id]: v }); clear('split'); }} /><Row t={`Anteil von ${other!.name}`} val={shares.length ? eur(total - ownShare) : 'Der Rest'} /></>
            : people.map(m => method === 'amount' ? <MoneyField key={m.id} label={nameOf(m.id, m.name)} value={weights[m.id] || ''} disabled={locked} onChange={v => { setWeights(w => ({ ...w, [m.id]: v })); clear('split'); }} /> : <Field key={m.id} label={nameOf(m.id, m.name)}><input inputMode="decimal" placeholder="0 %" value={weights[m.id] || ''} disabled={locked} onChange={e => { setWeights(w => ({ ...w, [m.id]: e.target.value })); clear('split'); }} /></Field>)}
      </Card><Err>{bad.split}</Err></div>}</section>}
    <More open={editing && !!(base?.notes || base?.reference)}>
      {!inc && <Select label="Kategorie" value={category in CATEGORIES ? category : 'Sonstiges'} onChange={setCategory} options={Object.keys(CATEGORIES).filter(c => c !== 'Gehalt').map(c => [c, c])} />}
      {rec !== 'once' && !rates && !idea && <DateField label="Letzter Termin" value={end} min={date} disabled={locked} onChange={v => { setEnd(v); clear('date'); }} />}
      {!base && !shared && !idea && app.admin && app.others.length > 0 && <Select label="Für wen eintragen?" value={owner} onChange={setOwner} options={s.members.filter(m => m.status === 'active').map(m => [m.id, m.id === me.id ? 'Für mich' : m.name])} />}
      {!idea && <Text label="Rechnungsnummer" value={reference} onChange={setReference} maxLength={120} placeholder="Optional" />}
      <label className="fr col1"><span>Notiz</span><textarea value={notes} maxLength={1000} placeholder="Optional" onChange={e => setNotes(e.target.value)} /></label>
      {!shared && <Switch label="Details verbergen" hint="Andere sehen nur den Betrag. Die Gruppenverwaltung kann auch private Details öffnen." checked={secret} onChange={setSecret} />}
    </More>
  </Page>;
}

/** Zahlung auf eine Zeile eintragen; auch für den Schnellknopf „Bezahlt“. */
export const pay = (app: AppState, line: Line, amount = line.next, date = today()) => app.act({
  msg: `${line.entry.title}: ${eur(amount)} ${line.entry.kind === 'income' ? 'erhalten' : 'bezahlt'}`,
  run: () => app.perform('add_payment', { entry_id: line.entry.id, ...(line.occurrenceId ? { occurrence_id: line.occurrenceId } : {}), amount_cents: amount, date, period: line.period }),
  undo: async (b, a) => { for (const p of added(b.payments, a.payments)) await app.perform('void_payment', { payment_id: p.id }); },
});

export function EntryDetail({ id, line }: { id: string; line?: Line }) {
  const app = useApp(), { s } = app, entry = s.entries.find(e => e.id === id);
  const now = entry && line ? monthLines(s, { occurrences: occurrencesForMonth(entry, line.period, s.membership_periods) }).find(l => l.key === line.key) || line : undefined;
  const [amount, setAmount] = useState(now ? eur(now.next) : ''), [date, setDate] = useState(today()), [error, setError] = useState(''), [open, setOpen] = useState(false);
  if (!entry) return <Page title="Eintrag"><p className="none">Diesen Eintrag gibt es nicht mehr.</p></Page>;
  const can = rights(s, entry), inc = entry.kind === 'income', canPay = !!now && can.pay && now.rest > 0, shares = now?.shares.length ? now.shares : entry.shares;
  const valid = s.payments.filter(p => p.entry_id === id && !p.voided_at), contract = entry.installment_count > 1 || !!entry.payment_schedule?.length;
  const shown = valid.filter(p => !now || p.period === now.period && (!now.occurrenceId || p.occurrence_id === now.occurrenceId)).sort((a, b) => b.date.localeCompare(a.date));
  const late = !!now && now.rest > 0 && now.date < today();
  const state = !now ? entry.archived_at ? 'Beendet' : rhythm(entry) : now.rest <= 0 ? inc ? 'Erhalten' : 'Bezahlt' : now.rest < now.amount ? `Noch ${eur(now.rest)} offen` : late ? inc ? 'Noch nicht erhalten' : 'Überfällig' : `Fällig ${onDay(now.date)}`;
  async function submit() { const c = cents(amount); if (!(c > 0 && c <= now!.rest)) { setOpen(true); setError(`Höchstens ${eur(now!.rest)} sind offen.`); return; } await pay(app, now!, c, date || today()); }
  return <Page title={entry.title} action={canPay ? inc ? 'Als erhalten markieren' : 'Als bezahlt markieren' : undefined} onSubmit={submit}>
    <div className="sum"><b className="x">{eur(now?.amount ?? entry.amount_cents)}</b><span className={now && now.rest > 0 ? late ? 'late' : 'due' : 'ok'}>{state}</span></div>
    <Card>
      <Row t={now ? 'Datum' : 'Beginn'} val={dayName(now?.date || entry.date)} /><Row t="Rhythmus" val={now?.info && entry.recurrence !== 'weekly' ? now.info : rhythm(entry)} />{now && entry.recurrence === 'weekly' && <Row t="In diesem Monat" val={now.info} />}
      {entry.scope === 'shared' ? shares.length ? shares.map(x => <Row key={x.member_id} t={x.member_id === s.me ? 'Dein Anteil' : `Anteil von ${app.name(x.member_id)}`} val={eur(x.amount_cents)} />) : <Row t="Aufteilung" val="Alle gleich" /> : <Row t="Gehört zu" val={app.name(entry.owner_member_id)} />}
      {contract && <><Row t="Gesamtbetrag" val={eur(entry.amount_cents)} /><Row t="Davon noch offen" val={eur(Math.max(0, entry.amount_cents - valid.reduce((sum, p) => sum + p.amount_cents, 0)))} /></>}
      {entry.end_date && <Row t="Letzter Termin" val={dayName(entry.end_date)} />}{entry.archived_at && entry.archive_reason !== 'paid' && <Row t="Endet" val={dayName(entry.archived_at)} />}
      {entry.category && !inc && <Row t="Kategorie" val={entry.category} />}{entry.reference && <Row t="Rechnungsnummer" val={entry.reference} />}{entry.notes && <Row t="Notiz" s={entry.notes} />}
    </Card>
    {shown.length > 0 && <Group title={inc ? 'Eingänge' : 'Zahlungen'}>{shown.slice(0, 24).map(p => <Row key={p.id} t={app.name(p.member_id)} s={`${eur(p.amount_cents)} · ${dayName(p.date)}`} extra={p.member_id === s.me ? <button type="button" className="pill" aria-label={`${eur(p.amount_cents)} zurücknehmen`} onClick={() => app.act({ msg: inc ? 'Eingang zurückgenommen' : 'Zahlung zurückgenommen', run: () => app.perform('void_payment', { payment_id: p.id }) })}><span>Zurücknehmen</span></button> : undefined} />)}</Group>}
    {canPay && <div><details className="card" open={open} onToggle={e => setOpen(e.currentTarget.open)}><summary><span>Anderer Betrag oder anderes Datum</span><Icon n="r" /></summary><MoneyField label="Betrag" value={amount} onChange={v => { setAmount(v); setError(''); }} /><DateField label="Datum" value={date} max={today()} onChange={setDate} /></details><Err>{error}</Err></div>}
    {can.edit || can.end || can.remove || can.resume ? <Card>
      {can.edit && <Row k="lk" t="Bearbeiten" onClick={() => app.push(<EntryForm entry={entry} />)} />}
      {can.resume && <Row k="lk" plain t="Doch weiterführen" onClick={() => app.act({ msg: 'Läuft weiter', run: () => app.perform('restore_entry', { entry_id: id }) })} />}
      {can.end && (contract
        ? <Row k="lk" t="Eintrag beenden" onClick={() => app.push(<Confirm title="Eintrag beenden?" text="Der Eintrag wird abgelegt. Vereinbarte Raten bleiben trotzdem fällig und zählen weiter mit." action="Beenden" act={{ msg: 'Eintrag beendet', run: () => app.perform('archive_entry', { entry_id: id, version: entry.version }) }} />)} />
        : <Row k="lk" plain t="Ab nächstem Monat beenden" onClick={() => app.act({ msg: `„${entry.title}“ endet nach ${monthName(today().slice(0, 7))}`, run: () => app.perform('archive_entry', { entry_id: id, version: entry.version }), undo: () => app.perform('restore_entry', { entry_id: id }) })} />)}
      {can.remove && <Row k="del" plain t="Löschen" onClick={() => app.act({ msg: `„${entry.title}“ gelöscht`, run: () => app.perform('delete_entry', { entry_id: id, version: entry.version }), undo: () => app.perform('restore_entry', { entry_id: id }) })} />}
    </Card> : <p className="lead s">{entry.archived_at ? 'Dieser Eintrag ist beendet.' : `Diesen Eintrag verwaltet ${app.name(entry.owner_member_id)}.`}</p>}
    {now && can.edit && monthClosing(s, now.period, s.me) && <p className="lead s">Du hast diesen Monat schon abgeschlossen. Prüfe nach einer Änderung auch deinen Rest.</p>}
  </Page>;
}
