'use client';
// Der geführte Weg hinter „+“: eine Frage je Seite. Dazu Beispiele und die kurze Einführung.
import type { ReactNode } from 'react';
import type { Entry } from '../../lib/types';
import { activeGoals, myPairs, savedFor } from './data';
import { EntryForm, type Preset } from './entry';
import { GoalForm, GoalPage } from './goals';
import { CloseMonth, DebtForm, PickPair, SettlePage, defaultCloseMonth } from './money';
import { Badge, Card, Group, Icon, Page, Row, eur, useApp, type IconName } from './kit';

type Rec = Entry['recurrence'] | 'rates';

export function Start() {
  const app = useApp(), alone = !app.others.length;
  const tiles: [string, string, IconName, string, () => void][] = [
    ['Ausgabe', 'Miete, Abo, Einkauf', 'out', '#f0590c', () => app.push(alone ? <HowOften preset={{}} /> : <ForWhom />)],
    ['Einnahme', 'Gehalt, Nebenjob', 'in', '#28a745', () => app.push(<HowOften preset={{ inc: true }} />)],
    ['Auslage', 'Für jemanden bezahlt', 'hand', '#007aff', () => app.push(<WhoPaid />)],
    ['Sparen', 'In ein Ziel einzahlen', 'goal', '#5856d6', () => app.push(<SaveWhere />)],
  ];
  const settle = () => { const { pairs } = myPairs(app.s); if (!pairs.length) { app.close(); app.say('Ihr seid quitt. Nichts auszugleichen.'); } else app.push(pairs.length === 1 ? <SettlePage id={pairs[0].id} /> : <PickPair />); };
  return <Page title="Neuer Eintrag">
    <p className="big">Was möchtest du eintragen?</p>
    <div className="tiles">{tiles.map(([t, s, n, c, go]) => <button key={t} type="button" className="tile" onClick={go}><Badge n={n} c={c} /><b>{t}</b><small>{s}</small></button>)}</div>
    <details className="card"><summary><span>Mehr</span><Icon n="r" /></summary>
      {!alone && <Row t="Geld zurückgezahlt" s="Wer hat wem etwas gegeben?" onClick={settle} />}
      <Row t="Rest vom Monat" s="Eintragen, was übrig geblieben ist" onClick={() => app.push(<CloseMonth month={defaultCloseMonth(app.s)} />)} />
      <Row t="Nur durchrechnen" s="Zählt noch nicht mit" onClick={() => app.push(<EntryForm idea preset={{ rec: 'monthly', category: 'Sonstiges' }} />)} />
    </details>
    <Card><Row icon={<Badge n="what" c="#8e8e93" />} t="Unsicher?" s="Beispiele ansehen" onClick={() => app.push(<Examples />)} /></Card>
  </Page>;
}

function ForWhom() {
  const app = useApp(), go = (preset: Preset) => app.push(<HowOften preset={preset} />);
  const two = app.others.length === 1;
  return <Page title="Ausgabe"><p className="big">Für wen ist die Ausgabe?</p><Card>
    <Row icon={<Badge n="user" c="#007aff" />} t="Nur für mich" s="Andere sehen nur den Betrag" onClick={() => go({})} />
    <Row icon={<Badge n="people" c="#8944ab" />} t="Gemeinsam, gleich geteilt" s={two ? `Du und ${app.them} zahlen je die Hälfte` : 'Alle zahlen gleich viel'} onClick={() => go({ shared: true })} />
    <Row icon={<Badge n="people" c="#8944ab" />} t="Gemeinsam, anders geteilt" s={two ? 'Du legst deinen Anteil fest' : 'Du legst die Anteile fest'} onClick={() => go({ shared: true, split: true })} />
  </Card></Page>;
}

function HowOften({ preset }: { preset: Preset }) {
  const app = useApp(); const row = (rec: Rec, t: string, s?: string) => <Row t={t} s={s} onClick={() => app.push(<EntryForm preset={{ ...preset, rec }} />)} />;
  return <Page title={preset.inc ? 'Einnahme' : 'Ausgabe'}><p className="big">{preset.inc ? 'Wie oft kommt das Geld?' : 'Wie oft fällt sie an?'}</p>
    <Card>{row('once', 'Einmalig')}{row('weekly', 'Jede Woche')}{row('monthly', 'Jeden Monat')}</Card>
    <Card>{row('quarterly', 'Alle drei Monate')}{row('semiannual', 'Jedes halbe Jahr')}{row('yearly', 'Jedes Jahr')}</Card>
    {!preset.inc && <Card>{row('rates', 'In Raten', 'Ein Gesamtbetrag, auf Termine verteilt')}</Card>}
  </Page>;
}

function WhoPaid() {
  const app = useApp(), them = app.others.length === 1 ? app.them : 'jemanden', they = app.others.length === 1 ? app.them : 'Jemand';
  return <Page title="Auslage"><p className="big">Wer hat bezahlt?</p><Card>
    <Row icon={<Badge n="user" c="#007aff" />} t={`Ich für ${them}`} s="Du bekommst den vollen Betrag zurück" onClick={() => app.push(<DebtForm mine />)} />
    <Row icon={<Badge n="user" c="#8944ab" />} t={`${they} für mich`} s="Du schuldest den vollen Betrag" onClick={() => app.push(<DebtForm />)} />
  </Card><p className="lead s">Teilt ihr euch die Kosten? Dann nimm „Ausgabe“ und „Gemeinsam“.</p></Page>;
}

function SaveWhere() {
  const app = useApp();
  return <Page title="Sparen"><p className="big">Wofür sparst du?</p><Card>
    {activeGoals(app.s).filter(g => !g.cycle_finished).map(g => <Row key={g.id} icon={<Badge n="goal" c="#5856d6" />} t={g.name} s={`${eur(savedFor(app.s, g))} von ${eur(g.target_cents)}`} onClick={() => app.push(<GoalPage id={g.id} />)} />)}
    <Row icon={<Badge n="plus" c="#8e8e93" />} t="Neues Sparziel" onClick={() => app.push(<GoalForm />)} />
  </Card></Page>;
}

export function Examples() {
  const app = useApp(), one = app.others.length === 1, them = app.them;
  const cases: [string, string, (() => ReactNode)?][] = [
    ['Miete, die ihr euch teilt', 'Ausgabe, Gemeinsam, Jeden Monat. Wer überweist, tippt beim Termin auf „Bezahlt“.', () => <EntryForm preset={{ shared: true, rec: 'monthly', title: 'Miete', category: 'Wohnen' }} />],
    ['Dein eigenes Abo', 'Ausgabe, Nur für mich, Jeden Monat. Die anderen sehen nur den Betrag.', () => <EntryForm preset={{ rec: 'monthly', title: 'Streaming', category: 'Abonnements' }} />],
    ['Ein Einkauf für alle', `Ausgabe, Gemeinsam, Einmalig. Lass „Schon von dir bezahlt“ an, dann ${one ? `schuldet ${them} dir die Hälfte` : 'schulden dir die anderen ihren Anteil'}.`, () => <EntryForm preset={{ shared: true, rec: 'once', title: 'Wocheneinkauf', category: 'Lebensmittel' }} />],
    ['Einer trägt mehr als der andere', 'Ausgabe, Gemeinsam, anders geteilt. Du legst die Anteile in Euro oder Prozent fest.', () => <EntryForm preset={{ shared: true, split: true, rec: 'monthly' }} />],
    ['Du streckst jemandem Geld vor', 'Auslage, Ich für jemanden. Du bekommst den vollen Betrag zurück.', () => <DebtForm mine />],
    ['Etwas auf Raten gekauft', 'Ausgabe, In Raten. Du gibst den Gesamtbetrag und die Zahl der Raten ein. Für Anzahlung und Schlussrate nimmst du „Eigene Termine“.', () => <EntryForm preset={{ rec: 'rates', category: 'Sonstiges' }} />],
    ['Versicherung einmal im Jahr', 'Ausgabe, Jedes Jahr. Sie zählt in dem Monat, in dem sie fällig ist.', () => <EntryForm preset={{ rec: 'yearly', title: 'Versicherung', category: 'Versicherungen' }} />],
    ['Kaffee und Kleinkram', 'Nicht eintragen. Dafür ist dein freies Geld da.'],
    ['Am Monatsende ist Geld übrig', 'Mehr, Rest vom Monat. Du nimmst ihn mit oder sparst ihn.', () => <CloseMonth month={defaultCloseMonth(app.s)} />],
  ];
  return <Page title="Beispiele"><p className="big">Wie trage ich was ein?</p><Card>{cases.map(([t, text, page]) => <details className="case" name="case" key={t}><summary><span>{t}</span><Icon n="r" /></summary><div><p className="s">{text}</p>{page && <button type="button" className="text" onClick={() => app.push(page())}>So eintragen</button>}</div></details>)}</Card></Page>;
}

export function Tour() {
  const app = useApp();
  const parts: [IconName, string, string, string][] = [
    ['bill', '#f0590c', 'Trag ein, was feststeht', 'Miete, Strom, Abos und Raten. Einmal eintragen genügt, danach stehen sie automatisch da.'],
    ['wallet', '#28a745', 'Der Rest ist frei verfügbar', 'Er zählt schon als ausgegeben. Kaffee und kleine Einkäufe musst du nicht eintragen.'],
    ['cal', '#f08600', 'Übriges nimmst du mit', 'Am Monatsende trägst du ein, was noch da ist. Es kommt in den neuen Monat oder in ein Sparziel.'],
    ['swap', '#007aff', 'Gemeinsames wird geteilt', 'Die App zeigt immer, wer wem am Ende etwas schuldet.'],
  ];
  return <Page title="" action="Verstanden" onSubmit={() => { app.setSeen(); app.close(); }}>
    <p className="big" style={{ fontSize: '1.8rem', paddingBottom: 10 }}>So funktioniert’s</p>
    <div className="feat">{parts.map(([n, c, t, text]) => <div key={t}><Badge n={n} c={c} /><b>{t}</b><p>{text}</p></div>)}</div>
  </Page>;
}

export const Help = () => { const app = useApp(); return <Group><Row icon={<Badge n="star" c="#007aff" />} t="So funktioniert’s" onClick={() => app.push(<Tour />)} /><Row icon={<Badge n="what" c="#f08600" />} t="Beispiele" onClick={() => app.push(<Examples />)} /></Group>; };
