'use client';
// Freigabeseite für KI-Chats (MCP). Anmeldung mit dem Budget-Tracker-Konto direkt hier im Browser;
// Zugangsdaten gelangen nie in den Chat. Es entsteht eine eigene Sitzung, die die Browser-Sitzung nicht berührt.
import { useEffect, useState } from 'react';
import { createClient } from '@supabase/supabase-js';

export default function Authorize() {
  const [params, setParams] = useState<URLSearchParams | null>(null);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(() => { setParams(new URLSearchParams(window.location.search)); }, []);
  const client = params?.get('client_id') || '';
  let appName = 'KI-Chat'; let allowed: string[] = [];
  try { const info = JSON.parse(atob(client.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))); appName = info.n || appName; allowed = info.r || []; } catch { /* Server prüft die Signatur */ }
  const requested = params?.get('redirect_uri') || '';
  const redirect = allowed.includes(requested) ? requested : '';

  async function approve(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      if (!params || params.get('response_type') !== 'code') throw new Error('Ungültige Anfrage.');
      const config = await fetch('/api/config').then(r => r.json());
      if (!config.url) throw new Error(config.error || 'Konfiguration fehlt.');
      const supabase = createClient(config.url, config.key, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data, error: loginError } = await supabase.auth.signInWithPassword({ email, password });
      if (loginError || !data.session) throw new Error('Anmeldung fehlgeschlagen.');
      const res = await fetch('/api/oauth/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        client_id: client, redirect_uri: redirect, state: params.get('state') || '', code_challenge: params.get('code_challenge') || '', code_challenge_method: params.get('code_challenge_method') || '',
        access_token: data.session.access_token, refresh_token: data.session.refresh_token,
      }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Freigabe fehlgeschlagen.');
      window.location.assign(body.redirect);
    } catch (err) { setError(err instanceof Error ? err.message : 'Fehler'); setBusy(false); }
  }

  return <main style={{ maxWidth: 420, margin: '8vh auto', padding: '0 16px', fontFamily: 'system-ui, sans-serif' }}>
    <h1 style={{ fontSize: 22 }}>KI-Chat mit Budget Tracker verbinden</h1>
    <p><strong>{appName}</strong> möchte in deinem Namen Buchungen und Schulden lesen und ändern – mit denselben Rechten wie du in der App. Private Details anderer Mitglieder bleiben verborgen.</p>
    <p style={{ fontSize: 13, color: '#666' }}>Weiterleitung nach: {redirect ? new URL(redirect).host : '–'}</p>
    <form onSubmit={approve} style={{ display: 'grid', gap: 10 }}>
      <input type="email" autoComplete="email" placeholder="E-Mail" value={email} onChange={e => setEmail(e.target.value)} required />
      <input type="password" autoComplete="current-password" placeholder="Passwort" value={password} onChange={e => setPassword(e.target.value)} required />
      <button className="btn" disabled={busy || !client || !redirect}>{busy ? 'Wird verbunden …' : 'Anmelden und Zugriff erlauben'}</button>
      <button type="button" className="btn secondary" onClick={() => { if (redirect) { const u = new URL(redirect); u.searchParams.set('error', 'access_denied'); if (params?.get('state')) u.searchParams.set('state', params.get('state')!); window.location.assign(u.toString()); } }}>Ablehnen</button>
    </form>
    {error && <p role="alert" style={{ color: '#b00' }}>{error}</p>}
  </main>;
}
