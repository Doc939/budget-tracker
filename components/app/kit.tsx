'use client';
// Bausteine der Oberfläche: Symbole, Listen, Felder, Datums- und Geldanzeige.
import { createContext, useContext, useId, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Action } from '../../lib/api';
import { formatMoney, parseMoney } from '../../lib/domain';
import type { Entry, GroupSummary, Member, MonthSummary, Snapshot } from '../../lib/types';

/* ---------- Symbole ---------- */
const PATHS = {
  home: '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>', list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>', swap: '<path d="M4 8h15l-4-4M20 16H5l4 4"/>', goal: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/>', plus: '<path d="M12 5v14M5 12h14"/>', l: '<path d="M15 5l-7 7 7 7"/>', r: '<path d="M9 5l7 7-7 7"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', in: '<path d="M12 4v14M6 12l6 6 6-6"/>', out: '<path d="M12 20V6M6 12l6-6 6 6"/>', bill: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9.5 8h5M9.5 12h5"/>', cart: '<path d="M3 4h2l2.5 11h10L20 7H6"/><circle cx="9" cy="19" r="1.3"/><circle cx="16" cy="19" r="1.3"/>', hand: '<path d="M12 15V4M8 8l4-4 4 4M4 14v6h16v-6"/>', wallet: '<path d="M4 7h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12v3M16 13.5h.01"/>', cal: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M9 15l2 2 4-4"/>', what: '<path d="M8.5 8.5a3.5 3.5 0 1 1 5 3.2c-1 .5-1.500 1.200-1.500 2.300M12 18h.01"/>', box: '<path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8"/>', car: '<path d="M4 16v-4l2-5h12l2 5v4zM4 12h16M7 16v2M17 16v2"/>', shield: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>', loop: '<path d="M5 11a7 7 0 0 1 12-4l2 2M19 5v4h-4M19 13a7 7 0 0 1-12 4l-2-2M5 19v-4h4"/>', heart: '<path d="M12 20C5 15 3 12 3 8.8A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 9 1.8C21 12 19 15 12 20z"/>', star: '<path d="M12 4l2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.800-5 2.800 1.100-5.500L4 9.700 9.600 9z"/>', dots: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="3.2"/>', find: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>', people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-4 3-6 6.500-6s6.500 2 6.500 6M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.500c2.200.8 3.500 2.700 3.500 5.500"/>', user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.5 3.500-7 8-7s8 2.500 8 7"/>', save: '<path d="M12 4v11M7 11l5 5 5-5M4 20h16"/>', exit: '<path d="M14 4h5v16h-5M4 12h11M11 8l4 4-4 4"/>',
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ n }: { n: IconName }) => <svg viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PATHS[n] }} />;
export const Badge = ({ n, c }: { n: IconName; c: string }) => <span className="ic" style={{ ['--c' as string]: c }}><Icon n={n} /></span>;
export const CATEGORIES: Record<string, [IconName, string]> = { Haushalt: ['box', '#a2845e'], Lebensmittel: ['cart', '#28a745'], Wohnen: ['home', '#5856d6'], Mobilität: ['car', '#007aff'], Versicherungen: ['shield', '#1f9bb3'], Abonnements: ['loop', '#af52de'], Gesundheit: ['heart', '#ff2d55'], Freizeit: ['star', '#f08600'], Gehalt: ['in', '#28a745'], Sonstiges: ['dots', '#8e8e93'] };
export const EntryBadge = ({ entry }: { entry: Entry }) => { const [n, c] = entry.kind === 'income' ? CATEGORIES.Gehalt : CATEGORIES[entry.category] || CATEGORIES.Sonstiges; return <Badge n={n} c={c} />; };
export const initials = (name: string) => { const parts = name.trim().split(/\s+/); return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.trim().slice(0, 2)).toUpperCase() || '?'; };
export const Avatar = ({ name, index = 0, large }: { name: string; index?: number; large?: boolean }) => <span className={`av c${index % 5} ${large ? 'avs' : ''}`} aria-hidden="true">{initials(name)}</span>;

/* ---------- Datum und Geld ---------- */
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
export const shiftMonth = (month: string, offset: number) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + offset, 15)).toISOString().slice(0, 7); };
export const monthName = (month: string, style: 'long' | 'short' = 'long') => new Date(`${month}-15T12:00:00`).toLocaleDateString('de-DE', { month: style });
export const lastDay = (month: string) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
export const dayName = (date: string) => { const d = date.slice(0, 10), t = today(); return d === t ? 'heute' : new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', ...(d.slice(0, 4) !== t.slice(0, 4) ? { year: 'numeric' } : {}) }); };
export const onDay = (date: string) => date.slice(0, 10) === today() ? 'heute' : `am ${dayName(date)}`;
export const eur = (cents: number) => formatMoney(cents);
export const eur0 = (cents: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(cents / 100);
/** Liest 24,90 · 24.90 · 1.200 · 1.234,50 € und liefert sonst NaN. */
export const cents = (value: string) => { if (/^\s*0+([.,]0{1,2})?\s*€?\s*$/.test(value)) return 0; try { return parseMoney(value); } catch { return NaN; } };
export const RHYTHM: Record<Entry['recurrence'], string> = { once: 'Einmalig', weekly: 'Wöchentlich', monthly: 'Monatlich', quarterly: 'Alle 3 Monate', semiannual: 'Halbjährlich', yearly: 'Jährlich' };
export const rhythm = (e: Entry) => e.payment_schedule?.length ? `${e.payment_schedule.length} eigene Termine` : e.installment_count > 1 ? `${e.installment_count} Monatsraten` : RHYTHM[e.recurrence];
export const errorText = (err: unknown) => {
  const message = err instanceof Error ? err.message : 'Das hat nicht geklappt. Bitte versuche es noch einmal.';
  if (message.includes('Invalid login credentials')) return 'E-Mail-Adresse oder Passwort stimmen nicht.';
  if (message.includes('Email not confirmed')) return 'Bitte bestätige zuerst deine E-Mail-Adresse.';
  if (message.includes('rate limit')) return 'Zu viele Versuche in kurzer Zeit. Bitte warte einen Moment.';
  if (message.includes('Failed to fetch') || message.includes('NetworkError')) return 'Keine Verbindung. Prüfe dein Internet und versuche es noch einmal.';
  return message;
};

/* ---------- gemeinsamer Zustand ---------- */
export type Tab = 'monat' | 'buch' | 'aus' | 'plan';
export interface Act { run: () => Promise<Snapshot>; msg: string; undo?: (before: Snapshot, after: Snapshot) => Promise<unknown>; then?: () => void }
export interface AppState {
  s: Snapshot; me: Member; admin: boolean; others: Member[]; them: string; month: string; summary: MonthSummary; client: SupabaseClient; groups: GroupSummary[];
  setMonth: (m: string) => void; tab: Tab; go: (t: Tab, filter?: string) => void; filter: string; setFilter: (f: string) => void;
  picked: string[]; setPicked: (ids: string[]) => void; plan: 'ziele' | 'ideen'; setPlan: (p: 'ziele' | 'ideen') => void;
  name: (id: string) => string; index: (id: string) => number;
  perform: (action: Action, payload?: Record<string, unknown>) => Promise<Snapshot>;
  act: (a: Act) => Promise<void>; say: (message: string) => void;
  open: (page: ReactNode) => void; push: (page: ReactNode) => void; close: () => void;
  draft: { current: { amount?: string; title?: string; date?: string } };
  seen: boolean; setSeen: () => void;
  switchGroup: (id: string) => void; accept: (s: Snapshot) => void; refreshGroups: () => Promise<GroupSummary[]>; refresh: () => void; leave: () => Promise<void>; signOut: () => void;
}
export const AppContext = createContext<AppState | null>(null);
export const useApp = () => useContext(AppContext)!;
export interface SheetState { depth: number; busy: boolean; error: string; fail: (m: string) => void; back: () => void; requestClose: () => void; titleId: string }
export const SheetContext = createContext<SheetState | null>(null);
export const useSheet = () => useContext(SheetContext)!;

/** Eine Seite im Fenster: Kopf, scrollender Inhalt, feste Fußzeile. */
export function Page({ title, children, action, onSubmit, footer, tone = '' }: { title: string; children: ReactNode; action?: string; onSubmit?: () => void | Promise<void>; footer?: ReactNode; tone?: '' | 'r' }) {
  const sheet = useSheet();
  return <>
    <div className="dh">{sheet.depth > 1 ? <button type="button" className="bk" onClick={sheet.back}><Icon n="l" />Zurück</button> : <span />}<h2 id={sheet.titleId} tabIndex={-1}>{title}</h2><button type="button" className="x" onClick={sheet.requestClose} aria-label="Schließen"><i><Icon n="x" /></i></button></div>
    <form className="pg" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (!sheet.busy) void onSubmit?.(); }}>
      <div className="db">{children}</div>
      {(action || footer || sheet.error) && <div className="df"><p className="err" role="alert">{sheet.error}</p>{action && <button className={`btn ${tone}`} disabled={sheet.busy}>{sheet.busy ? 'Einen Moment …' : action}</button>}{footer}</div>}
    </form>
  </>;
}

/* ---------- Listen ---------- */
interface RowProps { t: ReactNode; s?: ReactNode; val?: ReactNode; vk?: string; icon?: ReactNode; onClick?: () => void; k?: string; plain?: boolean; extra?: ReactNode }
export function Row({ t, s, val, vk = '', icon, onClick, k = '', plain, extra }: RowProps) {
  const inner = <>{icon}<span className="tx"><b>{t}</b>{s && <small>{s}</small>}</span>{val !== undefined && <span className={`val n ${vk}`}>{val}</span>}{onClick && !plain && <Icon n="r" />}</>;
  return <div className={`row ${icon ? 'i' : ''}`}>{onClick ? <button type="button" className={`hit ${k}`} onClick={onClick}>{inner}</button> : <div className={`hit ${k}`}>{inner}</div>}{extra}</div>;
}
export const Card = ({ children, className = '' }: { children: ReactNode; className?: string }) => <div className={`card ${className}`}>{children}</div>;
export const Group = ({ title, right, foot, children }: { title?: string; right?: string; foot?: ReactNode; children: ReactNode }) => <section className="grp">{title && <h2>{title}{right && <span className="n">{right}</span>}</h2>}<Card>{children}</Card>{foot && <p className="foot">{foot}</p>}</section>;
export const Progress = ({ value, max }: { value: number; max: number }) => <span className="track" style={{ display: 'block' }}><i style={{ width: `${max > 0 ? Math.min(100, Math.max(0, value / max * 100)) : 0}%` }} /></span>;
export function Seg<T extends string>({ label, options, value, onChange, disabled }: { label: string; options: [T, string][]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  const name = useId();
  return <fieldset className="seg" aria-label={label} disabled={disabled} style={{ ['--k' as string]: options.length, ['--i' as string]: Math.max(0, options.findIndex(o => o[0] === value)), ...(options.some(o => o[0] === value) ? {} : { ['--thumb' as string]: 'transparent', boxShadow: 'none' }) }}>{options.map(([k, t]) => <label key={k}><input type="radio" name={name} checked={k === value} onChange={() => onChange(k)} />{t}</label>)}</fieldset>;
}

/* ---------- Felder ---------- */
export const Field = ({ label, hint, children, className = '' }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) => <label className={`fr ${className}`}><span>{label}{hint && <small>{hint}</small>}</span>{children}</label>;
export const Switch = ({ label, hint, checked, onChange, disabled }: { label: ReactNode; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => <Field label={label} hint={hint} className="sw"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} /></Field>;
export const Text = ({ label, value, onChange, ...rest }: { label: string; value: string; onChange: (v: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) => <Field label={label}><input autoComplete="off" value={value} onChange={e => onChange(e.target.value)} {...rest} /></Field>;
export const Select = <T extends string>({ label, value, onChange, options, disabled }: { label: string; value: T; onChange: (v: T) => void; options: [T, string][]; disabled?: boolean }) => <Field label={label}><select value={value} disabled={disabled} onChange={e => onChange(e.target.value as T)}>{options.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>;
const tidy = (value: string) => { const c = cents(value); return Number.isNaN(c) ? value : eur(c); };
const ONLY_NUMBERS = 'Bitte nur Zahlen, zum Beispiel 24,90.';
/** Großes Betragsfeld; meldet Tippfehler sofort beim Verlassen. */
export function Amount({ label = 'Betrag', value, onChange, error, disabled, autoFocus }: { label?: string; value: string; onChange: (v: string) => void; error?: string; disabled?: boolean; autoFocus?: boolean }) {
  const id = useId(); const [bad, setBad] = useState(false); const shown = error || (bad ? ONLY_NUMBERS : '');
  return <div><label className="card amt"><span>{label}</span><input inputMode="decimal" autoComplete="off" placeholder="0,00 €" value={value} disabled={disabled} autoFocus={autoFocus} aria-invalid={!!shown} aria-describedby={id} onFocus={() => onChange(value.replace(/\s*€/, ''))} onBlur={() => { setBad(!!value.trim() && Number.isNaN(cents(value))); onChange(tidy(value)); }} onChange={e => { setBad(false); onChange(e.target.value); }} /></label><p className="err" id={id} role="alert">{shown}</p></div>;
}
export const MoneyField = ({ label, hint, value, onChange, disabled, placeholder = '0,00 €' }: { label: ReactNode; hint?: ReactNode; value: string; onChange: (v: string) => void; disabled?: boolean; placeholder?: string }) => <Field label={label} hint={hint}><input inputMode="decimal" autoComplete="off" placeholder={placeholder} value={value} disabled={disabled} onFocus={() => onChange(value.replace(/\s*€/, ''))} onBlur={() => onChange(value.trim() ? tidy(value) : '')} onChange={e => onChange(e.target.value)} /></Field>;
export const DateField = ({ label, value, onChange, ...rest }: { label: string; value: string; onChange: (v: string) => void; max?: string; min?: string; disabled?: boolean }) => <Field label={label}><input type="date" value={value} onChange={e => onChange(e.target.value)} {...rest} /></Field>;
export const More = ({ label = 'Mehr Optionen', open, children }: { label?: string; open?: boolean; children: ReactNode }) => <details className="card" open={open}><summary><span>{label}</span><Icon n="r" /></summary>{children}</details>;
export const Err = ({ children }: { children?: string }) => <p className="err" role="alert">{children}</p>;
export const amountError = (value: string) => cents(value) > 0 ? '' : value.trim() ? ONLY_NUMBERS : 'Wie viel ist es? Zum Beispiel 24,90.';

/** Rückfrage vor Schritten, die sich nicht einfach zurücknehmen lassen. */
export function Confirm({ title, text, action, act }: { title: string; text: string; action: string; act: Act }) {
  const app = useApp();
  return <Page title={title} action={action} tone="r" onSubmit={() => app.act(act)}><p className="big">{title}</p><p className="lead">{text}</p></Page>;
}
