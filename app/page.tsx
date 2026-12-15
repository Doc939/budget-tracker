'use client';
// Anmeldung, Laden der Gruppe und der Rahmen der App. Die Bereiche und Formulare liegen in components/app.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { rpc, type Action } from '../lib/api';
import { calculateMonth, currentMonth } from '../lib/domain';
import type { GroupSummary, Snapshot } from '../lib/types';
import { InstallAppButton } from '../components/InstallAppButton';
import { Splash } from '../components/Splash';
import { Sheet, type SheetPage } from '../components/app/Sheet';
import { Start } from '../components/app/flow';
import { useNewGroup } from '../components/app/group';
import { AppContext, Card, Err, Icon, Text, errorText, type Act, type AppState, type IconName, type Tab } from '../components/app/kit';
import { Balance, Bookings, Overview, Planning } from '../components/app/views';

const TABS: [Tab, string, IconName][] = [['monat', 'Übersicht', 'home'], ['buch', 'Buchungen', 'list'], ['aus', 'Ausgleich', 'swap'], ['plan', 'Planen', 'goal']];
const SEEN = 'zusammen-tour';
const remember = (key: string, value?: string) => { try { if (value !== undefined) localStorage.setItem(key, value); return localStorage.getItem(key); } catch { return null; } };

type Mode = 'login' | 'signup' | 'reset' | 'recovery';
function Auth({ client, initialRecovery, invitePending }: { client: SupabaseClient; initialRecovery: boolean; invitePending: boolean }) {
  const [mode, setMode] = useState<Mode>(initialRecovery ? 'recovery' : 'login'), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [name, setName] = useState(''), [email, setEmail] = useState(''), [password, setPassword] = useState('');
  useEffect(() => { if (initialRecovery) setMode('recovery'); }, [initialRecovery]);
  const change = (next: Mode) => { setMode(next); setError(''); setMessage(''); setPassword(''); };
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setMessage('');
    const mail = email.trim();
    if (mode === 'signup' && !name.trim()) { setError('Wie heißt du?'); return; }
    if (mode !== 'recovery' && !/^\S+@\S+\.\S+$/.test(mail)) { setError('Bitte gib deine E-Mail-Adresse ein.'); return; }
    if (mode !== 'reset' && password.length < (mode === 'login' ? 1 : 10)) { setError(mode === 'login' ? 'Bitte gib dein Passwort ein.' : 'Das Passwort braucht mindestens 10 Zeichen.'); return; }
    setBusy(true);
    try {
      if (mode === 'login') { const { error: err } = await client.auth.signInWithPassword({ email: mail, password }); if (err) throw err; }
      if (mode === 'signup') {
        const { data, error: err } = await client.auth.signUp({ email: mail, password, options: { emailRedirectTo: window.location.origin, data: { display_name: name.trim() } } });
        if (err) throw err; if (!data.session) setMessage('Fast fertig. Öffne den Link in der E-Mail, die wir dir geschickt haben, und melde dich dann hier an.' + (invitePending ? ' Öffne danach noch einmal deinen Einladungslink.' : ''));
      }
      if (mode === 'reset') { const { error: err } = await client.auth.resetPasswordForEmail(mail, { redirectTo: window.location.origin }); if (err) throw err; setMessage('Wenn es ein Konto mit dieser Adresse gibt, bekommst du gleich eine E-Mail mit einem Link.'); }
      if (mode === 'recovery') { const { error: err } = await client.auth.updateUser({ password }); if (err) throw err; await client.auth.signOut(); change('login'); setMessage('Dein Passwort ist geändert. Melde dich jetzt damit an.'); }
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  const title = { login: 'Sakinly Budget', signup: 'Konto erstellen', reset: 'Passwort vergessen?', recovery: 'Neues Passwort' }[mode], action = { login: 'Anmelden', signup: 'Konto erstellen', reset: 'Link anfordern', recovery: 'Speichern' }[mode];
  return <main id="main" className="gate" tabIndex={-1}><div className="mark" aria-hidden="true" /><h1>{title}</h1><p className="lead">{invitePending ? 'Du bist eingeladen. Melde dich an oder erstelle ein Konto, dann bist du dabei.' : { login: 'Euer Geld gemeinsam im Blick.', signup: 'Danach gründest du eine Gruppe oder trittst einer bei.', reset: 'Wir schicken dir einen Link.', recovery: 'Wähle mindestens 10 Zeichen.' }[mode]}</p>
    <form onSubmit={submit} noValidate><div><Card>
      {mode === 'signup' && <Text label="Name" name="name" autoComplete="given-name" placeholder="Alex" maxLength={70} value={name} onChange={setName} />}
      {mode !== 'recovery' && <Text label="E-Mail" name="email" type="email" autoComplete="email" placeholder="du@beispiel.de" value={email} onChange={setEmail} />}
      {mode !== 'reset' && <Text label="Passwort" name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} placeholder={mode === 'login' ? '' : 'Mindestens 10 Zeichen'} value={password} onChange={setPassword} />}
    </Card><Err>{error}</Err></div>{message && <p className="warn" role="status">{message}</p>}<button className="btn" disabled={busy}>{busy ? 'Einen Moment …' : action}</button></form>
    <div className="acts">{mode === 'login' ? <><button type="button" className="text" onClick={() => change('signup')}>Neues Konto erstellen</button><button type="button" className="text" onClick={() => change('reset')}>Passwort vergessen?</button></> : <button type="button" className="text" onClick={() => change('login')}>Zur Anmeldung</button>}</div>
    <InstallAppButton /></main>;
}

function Welcome({ create, signOut, error }: { create: (name: string, member: string) => Promise<void>; signOut: () => void; error: string }) {
  const [busy, setBusy] = useState(false), form = useNewGroup(create);
  return <main id="main" className="gate" tabIndex={-1}><div className="mark" aria-hidden="true" /><h1>Willkommen</h1><p className="lead">Gründe eure Gruppe. Wurdest du eingeladen, öffne stattdessen deinen Einladungslink.</p>
    <form noValidate onSubmit={async e => { e.preventDefault(); if (busy) return; setBusy(true); try { await form.submit(); } catch (err) { form.setError(errorText(err)); } finally { setBusy(false); } }}>{form.fields}<Err>{error}</Err><button className="btn" disabled={busy}>{busy ? 'Einen Moment …' : 'Gruppe erstellen'}</button></form>
    <div className="acts"><button type="button" className="text" onClick={signOut}>Abmelden</button></div></main>;
}

export default function Page() { const [ready, setReady] = useState(false); const onReady = useCallback(() => setReady(true), []); return <><Splash ready={ready} /><BudgetApp onReady={onReady} /></>; }

function BudgetApp({ onReady }: { onReady: () => void }) {
  const [client, setClient] = useState<SupabaseClient | null>(null); const [configError, setConfigError] = useState('');
  const [session, setSession] = useState<Session | null>(null); const [authReady, setAuthReady] = useState(false); const [recovery, setRecovery] = useState(false);
  const [groups, setGroups] = useState<GroupSummary[]>([]); const [snapshot, setSnapshot] = useState<Snapshot | null>(null); const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState(''); const [invitePending, setInvitePending] = useState(false);
  const [tab, setTab] = useState<Tab>('monat'); const [month, setMonth] = useState(currentMonth()); const [filter, setFilter] = useState('alle'); const [plan, setPlan] = useState<'ziele' | 'ideen'>('ziele'); const [picked, setPicked] = useState<string[]>([]); const [seen, setSeenState] = useState(true);
  const [stack, setStack] = useState<SheetPage[]>([]); const [closing, setClosing] = useState(false); const [busy, setBusy] = useState(false); const [sheetError, setSheetError] = useState('');
  const [toast, setToast] = useState<{ id: number; message: string; undo?: () => void } | null>(null);
  const pageKey = useRef(0); const draft = useRef<{ amount?: string; title?: string; date?: string }>({});
  const say = useCallback((message: string, undo?: () => void) => setToast({ id: ++pageKey.current, message, undo }), []);
  const closeSheet = useCallback(() => setClosing(true), []);
  const sheetOpen = stack.length > 0;
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 7000); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { setSeenState(remember(SEEN) === '1'); }, []);
  useEffect(() => { setPicked([]); setFilter('alle'); }, [snapshot?.group.id]);
  useEffect(() => { const onScroll = () => document.body.classList.toggle('scr', window.scrollY > 4); onScroll(); window.addEventListener('scroll', onScroll, { passive: true }); return () => window.removeEventListener('scroll', onScroll); }, []);
  const initializedUser = useRef(''); const inviteRunning = useRef(false); const inviteGeneration = useRef(-1); const currentGroup = useRef<string | null>(null); const groupRequest = useRef(0); const authUser = useRef<string | null>(null); const authGeneration = useRef(0); const mutationBusy = useRef(false);
  useEffect(() => {
    let active = true; let unsubscribe: (() => void) | undefined;
    setInvitePending(new URLSearchParams(window.location.hash.slice(1)).has('invite'));
    fetch('/api/config', { cache: 'no-store' }).then(async response => { if (!response.ok) throw new Error('Die Verbindung zur Datenbank ist noch nicht eingerichtet.'); return response.json(); }).then(async config => {
      if (!active) return; if (!config.url || !config.key) throw new Error('Die Verbindung zur Datenbank ist noch nicht eingerichtet.');
      const db = createClient(config.url, config.key); setClient(db);
      const { data: { subscription } } = db.auth.onAuthStateChange((event, currentSession) => { if (!active) return; if (event === 'PASSWORD_RECOVERY') setRecovery(true); if (event === 'SIGNED_OUT') setRecovery(false); if (authUser.current !== (currentSession?.user.id || null)) { authUser.current = currentSession?.user.id || null; authGeneration.current++; groupRequest.current++; currentGroup.current = null; setSnapshot(null); setGroups([]); closeSheet(); setToast(null); setLoading(!!currentSession); } setSession(currentSession); setAuthReady(true); });
      unsubscribe = () => subscription.unsubscribe();
      const authRequest = authGeneration.current; const { data: { session: currentSession }, error } = await db.auth.getSession(); if (error) throw error;
      if (active && authRequest === authGeneration.current) { authUser.current = currentSession?.user.id || null; setSession(currentSession); setAuthReady(true); }
    }).catch(err => { if (active) setConfigError(errorText(err)); });
    return () => { active = false; unsubscribe?.(); };
  }, []);
  const acceptSnapshot = useCallback((next: Snapshot) => { if (!authUser.current || next.members.find(member => member.id === next.me)?.user_id !== authUser.current) return; setSnapshot(next); currentGroup.current = next.group.id; localStorage.setItem('zusammen-group', next.group.id); }, []);
  const refreshGroups = useCallback(async () => { if (!client) return []; const user = authUser.current; const generation = authGeneration.current; const result = await rpc<GroupSummary[]>(client, 'list_groups'); if (user !== authUser.current || generation !== authGeneration.current) return []; setGroups(result); return result; }, [client]);
  const loadGroup = useCallback(async (id: string) => {
    if (!client || !authUser.current) return; const request = ++groupRequest.current; const user = authUser.current; const generation = authGeneration.current; currentGroup.current = id; setLoading(true); setLoadError('');
    const isCurrent = () => request === groupRequest.current && currentGroup.current === id && authUser.current === user && authGeneration.current === generation;
    try { const result = await rpc<Snapshot>(client, 'get_group', { group_id: id }); if (isCurrent()) acceptSnapshot(result); }
    catch (err) { if (isCurrent()) setLoadError(errorText(err)); } finally { if (isCurrent()) setLoading(false); }
  }, [client, acceptSnapshot]);
  const redeemInvitation = useCallback(async (): Promise<boolean> => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get('invite');
    if (!token || !client || !authUser.current) return false; if (inviteRunning.current && inviteGeneration.current === authGeneration.current) return true;
    inviteRunning.current = true; const user = authUser.current; const generation = authGeneration.current; inviteGeneration.current = generation; const request = ++groupRequest.current; setLoading(true);
    try {
      const result = await rpc<Snapshot>(client, 'accept_invite', { token });
      if (authUser.current !== user || authGeneration.current !== generation) return true;
      if (groupRequest.current === request) acceptSnapshot(result);
      if (new URLSearchParams(window.location.hash.slice(1)).get('invite') === token) { window.history.replaceState(null, '', window.location.pathname + window.location.search); setInvitePending(false); }
      say('Willkommen in eurer Gruppe!'); await refreshGroups(); return true;
    } catch (err) { if (authUser.current === user && authGeneration.current === generation) say(errorText(err)); return false; }
    finally {
      if (inviteGeneration.current === generation) inviteRunning.current = false; if (groupRequest.current === request && authUser.current === user && authGeneration.current === generation) setLoading(false);
      const nextToken = new URLSearchParams(window.location.hash.slice(1)).get('invite');
      if (nextToken && nextToken !== token && authUser.current) window.dispatchEvent(new Event('hashchange'));
    }
  }, [client, acceptSnapshot, refreshGroups, say]);
  useEffect(() => {
    const handleHash = () => { const hasInvite = new URLSearchParams(window.location.hash.slice(1)).has('invite'); setInvitePending(hasInvite); if (hasInvite && authUser.current) void redeemInvitation(); };
    window.addEventListener('hashchange', handleHash); return () => window.removeEventListener('hashchange', handleHash);
  }, [redeemInvitation]);
  useEffect(() => {
    if (!authReady || !client) return;
    if (!session) { groupRequest.current++; setSnapshot(null); setGroups([]); initializedUser.current = ''; currentGroup.current = null; setLoading(false); return; }
    if (initializedUser.current === session.user.id) return;
    initializedUser.current = session.user.id; const user = session.user.id; const generation = authGeneration.current; setLoading(true); setLoadError('');
    (async () => {
      try {
        if (await redeemInvitation()) return;
        const found = await refreshGroups(); if (authUser.current !== user || authGeneration.current !== generation) return;
        const preferred = localStorage.getItem('zusammen-group'); const selected = found.find(g => g.id === preferred) || found[0];
        if (selected) await loadGroup(selected.id);
      } catch (err) { if (authUser.current === user && authGeneration.current === generation) setLoadError(errorText(err)); } finally { if (authUser.current === user && authGeneration.current === generation) setLoading(false); }
    })();
  }, [authReady, client, session, loadGroup, redeemInvitation, refreshGroups]);
  useEffect(() => {
    if (!client || !session || !snapshot) return;
    const refresh = async () => { if (document.visibilityState !== 'visible' || sheetOpen || inviteRunning.current) return; const id = currentGroup.current; const request = groupRequest.current; const user = authUser.current; const generation = authGeneration.current; if (!id || !user) return; try { const next = await rpc<Snapshot>(client, 'get_group', { group_id: id }); if (currentGroup.current === id && groupRequest.current === request && authUser.current === user && authGeneration.current === generation) acceptSnapshot(next); } catch { /* Keep the current screen available during a temporary connection loss. */ } };
    const timer = setInterval(refresh, 30000); window.addEventListener('focus', refresh); return () => { clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [client, session, snapshot?.group.id, sheetOpen, acceptSnapshot]);
  const perform = useCallback(async (action: Action, payload: Record<string, unknown> = {}) => {
    if (!client || !authUser.current) throw new Error('Bitte melde dich erneut an.');
    if (mutationBusy.current) throw new Error('Eine Änderung wird bereits gespeichert. Bitte warte einen Moment.');
    mutationBusy.current = true; const user = authUser.current; const generation = authGeneration.current; const group = currentGroup.current; const request = ++groupRequest.current;
    try {
      const result = await rpc<Snapshot>(client, action, { group_id: group, ...payload });
      if (authUser.current === user && authGeneration.current === generation && currentGroup.current === group && groupRequest.current === request) acceptSnapshot(result);
      return result;
    } finally { mutationBusy.current = false; }
  }, [client, acceptSnapshot]);
  const summary = useMemo(() => snapshot ? calculateMonth(snapshot, month) : null, [snapshot, month]);

  // Die Startanimation gibt die App erst frei, wenn der richtige Bildschirm feststeht.
  const settled = !!configError || !!loadError || !!snapshot || (authReady && (!session || recovery || !loading));
  useEffect(() => { if (settled) onReady(); }, [settled, onReady]);

  if (configError) return <main id="main" className="gate" tabIndex={-1}><div className="mark" aria-hidden="true" /><h1>Gerade nicht erreichbar</h1><p className="lead">{configError}</p><button type="button" className="btn" onClick={() => window.location.reload()}>Noch einmal versuchen</button></main>;
  const waiting = <div className="wait" role="status"><span className="spin" aria-hidden="true" />Dein Budget wird geladen</div>;
  if (!client || !authReady) return waiting;
  if (!session || recovery) return <Auth client={client} initialRecovery={recovery} invitePending={invitePending} />;
  const signOut = () => { void client.auth.signOut(); };
  const reload = () => { initializedUser.current = ''; setLoadError(''); setSession(current => current ? { ...current } : current); };
  const me = snapshot?.members.find(m => m.id === snapshot.me);
  if (!snapshot || !summary || !me) {
    if (loading) return waiting;
    if (loadError) return <main id="main" className="gate" tabIndex={-1}><div className="mark" aria-hidden="true" /><h1>Das hat nicht geklappt</h1><p className="lead">{loadError}</p><button type="button" className="btn" onClick={reload}>Noch einmal versuchen</button><div className="acts"><button type="button" className="text" onClick={signOut}>Abmelden</button></div></main>;
    return <Welcome error={loadError} signOut={signOut} create={async (name, member_name) => { const next = await rpc<Snapshot>(client, 'create_group', { name, member_name, currency: 'EUR' }); groupRequest.current++; acceptSnapshot(next); await refreshGroups().catch(() => undefined); say('Eure Gruppe ist bereit. Lade die anderen im Profil ein.'); }} />;
  }

  const show = (node: ReactNode): SheetPage => ({ key: ++pageKey.current, node });
  const act = async ({ run, msg, undo, then }: Act) => {
    if (busy) return; const before = snapshot, fromSheet = sheetOpen && !closing; setBusy(true); setSheetError('');
    try {
      const after = await run(); if (fromSheet) closeSheet();
      say(msg, undo ? () => { setToast(null); setBusy(true); void undo(before, after).then(() => say('Rückgängig gemacht'), err => say(errorText(err))).finally(() => setBusy(false)); } : undefined);
      then?.();
    } catch (err) { if (fromSheet) setSheetError(errorText(err)); else say(errorText(err)); } finally { setBusy(false); }
  };
  const others = snapshot.members.filter(m => m.status === 'active' && m.id !== me.id);
  const go = (next: Tab, nextFilter?: string) => { if (nextFilter) setFilter(nextFilter); if (next !== tab) window.scrollTo(0, 0); setTab(next); };
  const app: AppState = {
    s: snapshot, me, admin: me.role !== 'member', others, them: others.length === 1 ? others[0].name : 'die anderen', month, summary, client, groups, setMonth, tab, go, filter, setFilter, picked, setPicked, plan, setPlan,
    name: id => snapshot.members.find(m => m.id === id)?.name || 'Ehemaliges Mitglied', index: id => Math.max(0, snapshot.members.findIndex(m => m.id === id)),
    perform, act, say, draft, seen, setSeen: () => { remember(SEEN, '1'); setSeenState(true); },
    open: node => { setSheetError(''); setClosing(false); setStack([show(node)]); }, push: node => { setSheetError(''); setStack(list => [...list, show(node)]); }, close: closeSheet,
    switchGroup: id => { void loadGroup(id); }, accept: next => { groupRequest.current++; acceptSnapshot(next); }, refreshGroups, signOut,
    refresh: () => { void loadGroup(snapshot.group.id); void refreshGroups().catch(() => undefined); },
    leave: async () => {
      const group = snapshot.group.id, user = authUser.current, generation = authGeneration.current, request = ++groupRequest.current, current = () => authUser.current === user && authGeneration.current === generation && groupRequest.current === request;
      setBusy(true); setSheetError('');
      try { await rpc(client, 'leave_group', { group_id: group }); if (!current()) return; setStack([]); setClosing(false); setSnapshot(null); currentGroup.current = null; const found = await refreshGroups(); if (!current()) return; if (found[0]) await loadGroup(found[0].id); say('Du hast die Gruppe verlassen'); }
      catch (err) { setSheetError(errorText(err)); } finally { setBusy(false); }
    },
  };
  const View = { monat: Overview, buch: Bookings, aus: Balance, plan: Planning }[tab];
  return <AppContext.Provider value={app}>
    <nav className="tabs" aria-label="Hauptbereiche"><div className="logo">Sakinly Budget</div>{TABS.map(([id, label, icon], i) => <Fragment key={id}>{i === 2 && <button type="button" className="add" aria-label="Neuer Eintrag" onClick={() => { draft.current = {}; app.open(<Start />); }}><i><Icon n="plus" /></i><span>Neuer Eintrag</span></button>}<button type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => tab === id ? window.scrollTo({ top: 0, behavior: 'smooth' }) : go(id)}><Icon n={icon} /><span>{label}</span></button></Fragment>)}</nav>
    <main id="main" tabIndex={-1} aria-busy={loading || busy}>{loadError && <p className="warn late" role="alert" style={{ margin: 16 }}>{loadError}</p>}<View key={tab} /></main>
    <Sheet stack={stack} closing={closing} busy={busy} error={sheetError} fail={setSheetError} back={() => { setSheetError(''); setStack(list => list.slice(0, -1)); }} onCloseStart={closeSheet} onClosed={() => { setStack([]); setClosing(false); setSheetError(''); }} />
    {toast && <div id="toast" role="status"><span>{toast.message}</span>{toast.undo && <button type="button" onClick={toast.undo}>Rückgängig</button>}</div>}
  </AppContext.Provider>;
}
