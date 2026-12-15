'use client';
// Freigabeseite für KI-Apps (MCP). Anmeldung mit dem eigenen Konto direkt hier im Browser;
// Zugangsdaten gelangen nie in den Chat. Es entsteht eine eigene Sitzung, die die Browser-Sitzung nicht berührt.
import { useEffect, useState, type FormEvent } from 'react';
import { createClient } from '@supabase/supabase-js';
import { Card, Err, Text } from '@/components/app/kit';
import { redirectTarget, validRedirect } from '@/lib/mcp/redirect';

function readClient(id: string): { name: string; redirects: string[] } {
  // Nur für die Anzeige; die Signatur prüft der Server.
  try {
    const bytes = Uint8Array.from(atob(id.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)), info = JSON.parse(new TextDecoder().decode(bytes));
    return { name: typeof info.n === 'string' ? info.n : '', redirects: Array.isArray(info.r) ? info.r : [] };
  } catch { return { name: '', redirects: [] }; }
}

export default function Authorize() {
  const [params, setParams] = useState<URLSearchParams | null>(null), [email, setEmail] = useState(''), [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { setParams(new URLSearchParams(window.location.search)); }, []);
  if (!params) return <main id="main" className="gate" />;
  const id = params.get('client_id') || '', app = readClient(id), requested = params.get('redirect_uri') || '', state = params.get('state') || '';
  // Die client_id ist hier noch ungeprüft, deshalb zählt zusätzlich die Adressprüfung (kein javascript:, data: usw.).
  const redirect = app.redirects.includes(requested) && validRedirect(requested) ? requested : '', name = app.name || 'Eine KI-App';

  async function approve(event: FormEvent) {
    event.preventDefault(); setError('');
    if (!email.trim() || !password) { setError('Bitte E-Mail und Passwort eingeben.'); return; }
    setBusy(true);
    try {
      const config = await fetch('/api/config').then(r => r.json());
      if (!config.url) throw new Error(config.error || 'Gerade nicht erreichbar. Bitte versuche es später noch einmal.');
      const supabase = createClient(config.url, config.key, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data, error: loginError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (loginError || !data.session) throw new Error('E-Mail oder Passwort stimmt nicht.');
      const res = await fetch('/api/oauth/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        client_id: id, redirect_uri: redirect, state, code_challenge: params!.get('code_challenge') || '', code_challenge_method: params!.get('code_challenge_method') || '',
        access_token: data.session.access_token, refresh_token: data.session.refresh_token,
      }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Das hat nicht geklappt.');
      window.location.assign(body.redirect);
    } catch (err) { setError(err instanceof Error ? err.message : 'Das hat nicht geklappt.'); setBusy(false); }
  }
  const deny = () => { const u = new URL(redirect); u.searchParams.set('error', 'access_denied'); if (state) u.searchParams.set('state', state); window.location.assign(u.toString()); };

  if (!redirect || params.get('response_type') !== 'code') return <main id="main" className="gate"><div className="mark" aria-hidden="true" /><h1>Link ungültig</h1><p className="lead">Diese Verbindungsanfrage ist unvollständig. Starte die Verbindung in deiner KI-App noch einmal.</p></main>;
  return <main id="main" className="gate"><div className="mark" aria-hidden="true" /><h1>{name} verbinden?</h1>
    <p className="lead">Die KI sieht und darf danach genau das, was du in der App siehst und darfst: Buchungen, Schulden und Sparziele lesen, eintragen, ändern und löschen.</p>
    <form onSubmit={approve} noValidate><div><Card><Text label="E-Mail" name="email" type="email" autoComplete="email" placeholder="du@beispiel.de" value={email} onChange={setEmail} /><Text label="Passwort" name="password" type="password" autoComplete="current-password" value={password} onChange={setPassword} /></Card><Err>{error}</Err></div>
      <button className="btn" disabled={busy}>{busy ? 'Einen Moment …' : 'Anmelden und erlauben'}</button></form>
    <div className="acts"><button type="button" className="text" onClick={deny}>Ablehnen</button></div>
    <p className="lead s">Danach geht es zurück an <b>{redirectTarget(redirect)}</b>. Erlaube das nur, wenn du die Verbindung gerade selbst gestartet hast. Trennen kannst du sie im Profil unter „KI verbinden“.</p></main>;
}
