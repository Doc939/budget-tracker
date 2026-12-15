'use client';
// Profil, Gruppe, Mitglieder, Einladungen, Verlauf und Exporte.
import { useState } from 'react';
import { buildAnalysisExport } from '../../lib/analysis-export';
import { rpc } from '../../lib/api';
import type { Entry, Member, Snapshot } from '../../lib/types';
import { InstallAppButton } from '../InstallAppButton';
import { EntryDetail } from './entry';
import { Help } from './flow';
import { Avatar, Badge, Card, Confirm, EntryBadge, Err, Group, Icon, Page, Row, Seg, Text, dayName, eur, monthName, rhythm, useApp, type AppState } from './kit';

const roleName = (m: Member) => m.status === 'invited' ? 'Eingeladen' : m.status === 'inactive' ? 'Nicht mehr dabei' : m.role === 'owner' ? 'Verwaltung' : m.role === 'manager' ? 'Verwalter' : 'Mitglied';

export function Menu() {
  const app = useApp(), { s, me } = app;
  return <Page title="Profil">
    <div className="sum"><Avatar name={me.name} index={app.index(me.id)} large /><p className="big">{me.name}</p></div>
    <Card><Row icon={<Badge n="user" c="#007aff" />} t="Name ändern" onClick={() => app.push(<NameForm member={me} />)} />
      <Row icon={<Badge n="people" c="#8944ab" />} t="Gruppe" s={`${s.group.name}, ${s.members.filter(m => m.status === 'active').length} Personen`} onClick={() => app.push(<GroupPage />)} />
      <Row icon={<Badge n="star" c="#5856d6" />} t="KI verbinden" s="DOT, ChatGPT, Claude und andere" onClick={() => app.push(<ConnectAi />)} />
      <Row icon={<Badge n="list" c="#8e8e93" />} t="Verlauf" s="Wer hat was geändert?" onClick={() => app.push(<History />)} />
      <Row icon={<Badge n="save" c="#28a745" />} t="Exportieren" s="Dateien für Excel oder eine Auswertung" onClick={() => app.push(<Exports />)} /></Card>
    <Help />
    <InstallAppButton />
    <Card><Row k="lk" plain t="Aktualisieren" onClick={() => { app.refresh(); app.close(); }} /><Row k="lk" t="Andere Gruppe" s={app.groups.length > 1 ? `${app.groups.length} Gruppen` : undefined} onClick={() => app.push(<Groups />)} /><Row k="del" plain t="Abmelden" onClick={app.signOut} /></Card>
  </Page>;
}

/** Verbindungsadresse für KI-Apps. Jede Person verbindet ihre KI mit dem eigenen Konto und damit mit den eigenen Rechten. */
function ConnectAi() {
  const app = useApp(), [copied, setCopied] = useState(false), [error, setError] = useState(''), link = `${window.location.origin}/api/mcp`;
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setError(''); } catch { setError('Kopieren ging nicht. Halte die Adresse gedrückt und kopiere sie selbst.'); } };
  return <Page title="KI verbinden" action={copied ? 'Adresse ist kopiert' : 'Adresse kopieren'} onSubmit={copy}>
    <p className="big">Lass dir beim Eintragen helfen</p>
    <p className="link" tabIndex={0}>{link}</p><Err>{error}</Err>
    <Group title="So geht’s"><Row t="1. Adresse in deiner KI einfügen" s="Dort heißt das meist „Konnektor“ oder „MCP-Server“ hinzufügen." /><Row t="2. Hier anmelden und erlauben" s="Dein Passwort gibst du nur in dieser App ein, nie im Chat." /><Row t="3. Einfach schreiben" s="„Trag 45 € für Strom ein“ oder „Was ist diesen Monat noch offen?“" /></Group>
    <p className="lead s">Die KI sieht und darf genau das, was du in der App siehst und darfst. Vor dem Speichern soll sie dir eine Vorschau zeigen. Mitglieder und Einladungen verwaltest nur du selbst.</p>
    <Card><Row k="del" t="Alle KIs trennen" onClick={() => app.push(<Confirm title="Alle KIs trennen?" text="Das meldet auch deine anderen Geräte ab. Hier bleibst du angemeldet. Spätestens nach einer Stunde hat keine verbundene KI mehr Zugriff." action="Trennen" act={{ msg: 'Alle anderen Zugänge getrennt', run: async () => { const { error: err } = await app.client.auth.signOut({ scope: 'others' }); if (err) throw err; return app.s; } }} />)} /></Card>
  </Page>;
}

function Groups() {
  const app = useApp();
  return <Page title="Gruppen"><Card>{app.groups.map(g => <Row key={g.id} t={g.name} val={g.id === app.s.group.id ? 'Geöffnet' : undefined} plain={g.id === app.s.group.id} onClick={() => { if (g.id !== app.s.group.id) app.switchGroup(g.id); app.close(); }} />)}<Row k="lk" t="Neue Gruppe" onClick={() => app.push(<NewGroup />)} /></Card></Page>;
}

/** Felder für eine neue Gruppe; auch der Startbildschirm ohne Gruppe nutzt sie. */
export const useNewGroup = (create: (name: string, member: string) => Promise<void>) => {
  const [name, setName] = useState(''), [member, setMember] = useState(''), [error, setError] = useState('');
  return { error, setError, fields: <div><Card><Text label="Gruppe" value={name} onChange={setName} placeholder="Zuhause" maxLength={70} /><Text label="Dein Name" value={member} onChange={setMember} placeholder="Alex" maxLength={70} /></Card><Err>{error}</Err></div>, submit: async () => { if (!name.trim() || !member.trim()) { setError('Bitte beide Felder ausfüllen.'); return; } setError(''); await create(name.trim(), member.trim()); } };
};
function NewGroup() {
  const app = useApp();
  const form = useNewGroup((name, member_name) => app.act({ msg: 'Gruppe erstellt', then: () => { void app.refreshGroups().catch(() => undefined); }, run: async () => { const next = await rpc<Snapshot>(app.client, 'create_group', { name, member_name, currency: 'EUR' }); app.accept(next); return next; } }));
  return <Page title="Neue Gruppe" action="Gruppe erstellen" onSubmit={form.submit}><p className="big">Mit wem teilst du Kosten?</p>{form.fields}<p className="lead s">Danach lädst du die anderen mit einem eigenen Link ein.</p></Page>;
}

export function GroupPage() {
  const app = useApp(), { s, me } = app, owner = me.role === 'owner';
  return <Page title="Gruppe">
    <Group title={s.group.name} foot="Alle sehen die Beträge. Private Details sehen nur die Person selbst und die Gruppenverwaltung.">{s.members.map(m => <Row key={m.id} icon={<Avatar name={m.name} index={app.index(m.id)} />} t={m.name + (m.id === me.id ? ' (du)' : '')} s={roleName(m)} onClick={() => app.push(<MemberPage id={m.id} />)} />)}{owner && <Row k="lk" t="Jemanden einladen" onClick={() => app.push(<InvitePage />)} />}</Group>
    {owner && <Card><Row k="lk" t="Gruppe umbenennen" onClick={() => app.push(<GroupName />)} /></Card>}
    {!owner && <Card><Row k="del" t="Gruppe verlassen" onClick={() => app.push(<LeavePage />)} /></Card>}
  </Page>;
}

function LeavePage() {
  const app = useApp();
  return <Page title="Gruppe verlassen" action="Gruppe verlassen" tone="r" onSubmit={app.leave}><p className="big">Gruppe verlassen?</p><p className="lead">Du kommst danach nicht mehr an die Daten dieser Gruppe. Deine früheren Beiträge bleiben für die Abrechnung erhalten.</p></Page>;
}

function MemberPage({ id }: { id: string }) {
  const app = useApp(), { s, me } = app, m = s.members.find(x => x.id === id);
  if (!m) return <Page title="Mitglied"><p className="none">Nicht gefunden.</p></Page>;
  const owner = me.role === 'owner', self = id === me.id, manager = m.role === 'manager';
  const invite = s.invites.find(i => i.member_id === id && !i.used_at && !i.revoked_at && i.expires_at > new Date().toISOString());
  const change = (payload: Record<string, unknown>) => () => app.perform('update_member', { member_id: id, name: m.name, ...payload });
  return <Page title={m.name}>
    <div className="sum"><Avatar name={m.name} index={app.index(id)} large /><p className="big">{m.name}</p><span className="s">{roleName(m)}{m.status === 'invited' ? invite ? `, Link gilt bis ${dayName(invite.expires_at)}` : ', kein gültiger Link' : m.joined_at ? `, dabei seit ${dayName(m.joined_at)}` : ''}</span></div>
    <Card>
      {m.status !== 'invited' && <Row k="lk" t="Buchungen ansehen" onClick={() => { app.go('buch', self ? 'ich' : id); app.close(); }} />}
      {(self || owner && m.status !== 'active') && <Row k="lk" t="Name ändern" onClick={() => app.push(<NameForm member={m} />)} />}
      {owner && m.status === 'invited' && <Row k="lk" t={invite ? 'Neuen Link erstellen' : 'Link erstellen'} onClick={() => app.push(<InvitePage member={m} />)} />}
      {owner && invite && <Row k="del" t="Einladung zurückziehen" onClick={() => app.push(<Confirm title="Einladung zurückziehen?" text="Der bisherige Link funktioniert dann nicht mehr. Du kannst jederzeit einen neuen erstellen." action="Zurückziehen" act={{ msg: 'Einladung zurückgezogen', run: () => app.perform('revoke_invite', { invite_id: invite.id }) }} />)} />}
      {owner && !self && m.status === 'active' && m.role !== 'owner' && <><Row k="lk" t={manager ? 'Verwalterrechte entziehen' : 'Zum Verwalter machen'} onClick={() => app.push(<Confirm title={manager ? 'Rechte entziehen?' : `${m.name} zum Verwalter machen?`} text={manager ? `${m.name} verwaltet dann nur noch eigene Einträge.` : `${m.name} kann danach gemeinsame Einträge verwalten, Einträge für andere erfassen und auch deren private Details sehen.`} action={manager ? 'Entziehen' : 'Rechte geben'} act={{ msg: manager ? 'Rechte entzogen' : `${m.name} ist jetzt Verwalter`, run: change({ role: manager ? 'member' : 'manager' }) }} />)} />
        <Row k="del" t="Aus der Gruppe nehmen" onClick={() => app.push(<Confirm title={`${m.name} herausnehmen?`} text={`${m.name} verliert den Zugriff auf diese Gruppe. Frühere Abrechnungen bleiben erhalten, und du kannst das wieder ändern.`} action="Herausnehmen" act={{ msg: `${m.name} ist nicht mehr dabei`, run: change({ status: 'inactive' }) }} />)} /></>}
      {owner && m.status === 'inactive' && <Row k="lk" t="Wieder aufnehmen" onClick={() => app.push(<Confirm title={`${m.name} wieder aufnehmen?`} text="Der bisherige Zugang funktioniert dann wieder. Beendete Einträge starten nicht von selbst neu." action="Wieder aufnehmen" act={{ msg: `${m.name} ist wieder dabei`, run: change({ status: 'active' }) }} />)} />}
    </Card>
  </Page>;
}

function NameForm({ member }: { member: Member }) {
  const app = useApp(), [name, setName] = useState(member.name), [error, setError] = useState('');
  return <Page title="Name ändern" action="Speichern" onSubmit={() => name.trim() ? app.act({ msg: 'Name geändert', run: () => app.perform('update_member', { member_id: member.id, name: name.trim() }) }) : setError('Bitte einen Namen eingeben.')}><div><Card><Text label="Name" value={name} onChange={setName} maxLength={70} /></Card><Err>{error}</Err></div></Page>;
}
function GroupName() {
  const app = useApp(), [name, setName] = useState(app.s.group.name), [error, setError] = useState('');
  return <Page title="Gruppe umbenennen" action="Speichern" onSubmit={() => name.trim() ? app.act({ msg: 'Gruppe umbenannt', run: () => app.perform('update_group', { name: name.trim() }), then: () => { void app.refreshGroups().catch(() => undefined); } }) : setError('Bitte einen Namen eingeben.')}><div><Card><Text label="Name" value={name} onChange={setName} maxLength={70} /></Card><Err>{error}</Err><p className="say">Alle Beträge stehen in Euro.</p></div></Page>;
}

export function InvitePage({ member }: { member?: Member }) {
  const app = useApp(), [name, setName] = useState(member?.name || ''), [link, setLink] = useState(''), [error, setError] = useState(''), [copied, setCopied] = useState(false), [busy, setBusy] = useState(false);
  const create = async () => {
    if (busy) return; if (!name.trim()) { setError('Wen möchtest du einladen?'); return; } setBusy(true); setError('');
    try { const r = await rpc<{ snapshot: Snapshot; token: string }>(app.client, 'invite_member', { group_id: app.s.group.id, name: name.trim(), ...(member ? { member_id: member.id } : {}) }); app.accept(r.snapshot); setLink(`${window.location.origin}/#invite=${encodeURIComponent(r.token)}`); }
    catch (err) { setError(err instanceof Error ? err.message : 'Das hat nicht geklappt.'); } finally { setBusy(false); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true); } catch { setError('Kopieren ging nicht. Halte den Link gedrückt und kopiere ihn selbst.'); } };
  if (link) return <Page title="Einladung" action={copied ? 'Link ist kopiert' : 'Link kopieren'} onSubmit={copy}><p className="big">Schick {name.trim()} diesen Link</p><p className="link" tabIndex={0}>{link}</p><p className="lead s">Er funktioniert nur einmal und ist nur jetzt sichtbar. Geht er verloren, erstellst du einfach einen neuen.</p><Err>{error}</Err></Page>;
  return <Page title="Einladen" action={busy ? 'Einen Moment …' : 'Link erstellen'} onSubmit={create}><p className="big">Wen lädst du ein?</p><div><Card><Text label="Name" value={name} onChange={v => { setName(v); setError(''); }} placeholder="Sam" maxLength={70} /></Card><Err>{error}</Err></div><p className="lead s">{member ? 'Ein bisheriger Link wird dadurch ungültig.' : 'Jede Person bekommt einen eigenen Link und einen eigenen Zugang.'}</p></Page>;
}

/* ---------- Verlauf ---------- */
const ACTIONS: Record<string, string> = { create_group: 'hat die Gruppe erstellt', invite_member: 'hat jemanden eingeladen', accept_invite: 'ist beigetreten', revoke_invite: 'hat eine Einladung zurückgezogen', save_entry: 'hat einen Eintrag gespeichert', archive_entry: 'hat einen Eintrag beendet', delete_entry: 'hat einen Eintrag gelöscht', restore_entry: 'hat einen Eintrag zurückgeholt', save_plan_item: 'hat eine Idee gespeichert', archive_plan_item: 'hat eine Idee verworfen', activate_plan_item: 'hat eine Idee übernommen', add_payment: 'hat eine Zahlung eingetragen', void_payment: 'hat eine Zahlung zurückgenommen', add_settlement: 'hat einen Ausgleich eingetragen', void_settlement: 'hat einen Ausgleich zurückgenommen', save_debt: 'hat eine Auslage gespeichert', archive_debt: 'hat eine Auslage gelöscht', add_debt_payment: 'hat eine Rückzahlung eingetragen', void_debt_payment: 'hat eine Rückzahlung zurückgenommen', add_offset: 'hat etwas verrechnet', void_offset: 'hat eine Verrechnung zurückgenommen', save_goal: 'hat ein Sparziel gespeichert', archive_goal: 'hat ein Sparziel beendet', add_contribution: 'hat etwas gespart', void_contribution: 'hat eine Einzahlung zurückgenommen', close_month: 'hat einen Monat abgeschlossen', void_month_closing: 'hat einen Abschluss zurückgenommen', update_member: 'hat ein Profil geändert', update_group: 'hat die Gruppe geändert', leave_group: 'hat die Gruppe verlassen' };
const FIELDS: Record<string, string> = { title: 'Name', category: 'Kategorie', notes: 'Notiz', visibility: 'Sichtbarkeit', amount_cents: 'Betrag', date: 'Datum', recurrence: 'Wiederholung', end_date: 'Letzter Termin', installment_count: 'Raten', shares: 'Aufteilung', kind: 'Art', scope: 'Zuordnung', name: 'Name', target_cents: 'Zielbetrag', due_date: 'Zieldatum', monthly_plan: 'Monatsplan', reference: 'Rechnungsnummer', payment_schedule: 'Termine', status: 'Status', role: 'Rolle' };
/** Beim Anlegen meldet die Datenbank alle Felder; interessant ist nur, was später geändert wurde. */
const fieldList = (fields?: string[]) => { const known = (fields || []).map(f => FIELDS[f]).filter(Boolean); return known.length && known.length < 6 ? ` · ${[...new Set(known)].join(', ')}` : ''; };
function History() {
  const app = useApp(), [count, setCount] = useState(40), list = app.s.activity.slice().reverse();
  return <Page title="Verlauf"><Card>{list.length ? list.slice(0, count).map(a => <Row key={a.id} t={`${app.name(a.actor_member_id)} ${ACTIONS[a.action] || 'hat etwas geändert'}`} s={`${dayName(a.created_at)}, ${new Date(a.created_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}${fieldList(a.changed_fields)}`} />) : <p className="none">Noch nichts passiert</p>}{list.length > count && <Row k="lk" plain t="Ältere anzeigen" onClick={() => setCount(count + 100)} />}</Card></Page>;
}

/* ---------- Exporte ---------- */
function download(content: BlobPart[], type: string, name: string) { const url = URL.createObjectURL(new Blob(content, { type })), a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
function exportCsv({ s, month, summary, name }: AppState) {
  const rows: (string | number)[][] = [['Monat', 'Mitglied', 'Art', 'Bezeichnung', 'Kategorie', 'Betrag EUR', 'Sichtbarkeit']];
  for (const o of summary.occurrences) { const e = s.entries.find(x => x.id === o.entry_id)!; rows.push([month, e.scope === 'shared' ? 'Gemeinsam' : name(e.owner_member_id), e.kind === 'income' ? 'Einnahme' : 'Ausgabe', e.title, e.category, (o.amount_cents / 100).toFixed(2), e.visibility === 'private' ? 'Details privat' : 'Gruppe']); }
  // Ein Apostroph verhindert, dass Excel Text wie „=…“ als Formel ausführt.
  const cell = (v: string | number) => { let text = String(v); if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`; return `"${text.replace(/"/g, '""')}"`; };
  download(['﻿' + rows.map(r => r.map(cell).join(';')).join('\r\n')], 'text/csv;charset=utf-8;', `budget-${month}.csv`);
}
function Exports() {
  const app = useApp(), label = `${monthName(app.month)} ${app.month.slice(0, 4)}`;
  return <Page title="Exportieren"><p className="big">{label}</p><Card>
    <Row icon={<Badge n="list" c="#28a745" />} t="Tabelle für Excel" s="Alle Buchungen dieses Monats mit Namen" onClick={() => { exportCsv(app); app.close(); app.say('Tabelle heruntergeladen'); }} />
    <Row icon={<Badge n="save" c="#5856d6" />} t="Datei für eine Auswertung" s="Nur Summen je Monat und Person, ohne Buchungsdetails" onClick={() => { download([JSON.stringify(buildAnalysisExport(app.s, app.month), null, 2)], 'application/json;charset=utf-8;', `budget-analyse-${app.month}.json`); app.close(); app.say('Auswertung heruntergeladen'); }} />
  </Card><p className="lead s">Den Monat wählst du vorher in der Übersicht. Die Datei bleibt auf deinem Gerät.</p></Page>;
}

/* ---------- Alle Einträge, auch beendete und gerade nicht fällige ---------- */
export function AllEntries() {
  const app = useApp(), [ended, setEnded] = useState<'nein' | 'ja'>('nein'), [find, setFind] = useState(''), [count, setCount] = useState(60);
  const list = app.s.entries.filter(e => !!e.archived_at === (ended === 'ja') && `${e.title} ${e.category} ${e.reference || ''} ${app.name(e.owner_member_id)}`.toLowerCase().includes(find.trim().toLowerCase())).sort((a, b) => Number(a.recurrence === 'once') - Number(b.recurrence === 'once') || b.date.localeCompare(a.date));
  const owner = (e: Entry) => e.scope === 'shared' ? 'Gemeinsam' : app.name(e.owner_member_id);
  return <Page title="Alle Einträge"><Seg label="Welche Einträge?" value={ended} onChange={setEnded} options={[['nein', 'Laufend'], ['ja', 'Beendet']]} /><label className="search"><Icon n="find" /><input type="search" aria-label="Einträge durchsuchen" placeholder="Suchen" value={find} onChange={e => setFind(e.target.value)} /></label>
    <Card>{list.length ? list.slice(0, count).map(e => <Row key={e.id} plain icon={<EntryBadge entry={e} />} t={e.title} s={`${rhythm(e)} · ${owner(e)}`} val={eur(e.amount_cents)} vk={e.kind === 'income' ? 'ok' : ''} onClick={() => app.push(<EntryDetail id={e.id} />)} />) : <p className="none">Nichts gefunden</p>}{list.length > count && <Row k="lk" plain t="Mehr anzeigen" onClick={() => setCount(count + 100)} />}</Card></Page>;
}
