'use client';

import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { Check, CircleHelp, Loader2, X } from 'lucide-react';

export function Notice({ children, error = false, warning = false }: { children: ReactNode; error?: boolean; warning?: boolean }) {
  return <div role={error ? 'alert' : 'status'} className={`notice ${error ? 'error' : warning ? 'warning' : ''}`}><CircleHelp /><div>{children}</div></div>;
}

export function SubmitButton({ busy, children = 'Speichern' }: { busy: boolean; children?: ReactNode }) {
  return <button className="btn" type="submit" disabled={busy}>{busy ? <Loader2 className="spinner" /> : <Check size={15} />}{children}</button>;
}

/** Form body and footer for use inside a Modal. Blocks a second submit while the first one is still running. */
export function FormShell({ children, close, busy, error, submit, label = 'Speichern' }: { children: ReactNode; close: () => void; busy: boolean; error: string; submit: (e: FormEvent<HTMLFormElement>) => void | Promise<void>; label?: string }) {
  const submitPending = useRef(false);
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitPending.current) return;
    submitPending.current = true;
    void Promise.resolve(submit(event)).finally(() => { submitPending.current = false; });
  };
  return <form onSubmit={handleSubmit}>
    <div className="modal-body">{error && <div className="modal-error"><Notice error>{error}</Notice></div>}{children}</div>
    <div className="modal-footer"><button type="button" className="btn secondary" onClick={close} disabled={busy}>Abbrechen</button><SubmitButton busy={busy}>{label}</SubmitButton></div>
  </form>;
}

/**
 * Closing by accident (backdrop, Escape, X) asks first once something was entered.
 * The form's own "Abbrechen" button stays a deliberate, immediate cancel.
 */
export function Modal({ title, close, children, wide = false }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const changed = useRef(false);
  const lastField = useRef<HTMLElement | null>(null);
  // Read during the first render: an autoFocus field takes the focus before effects run.
  const [opener] = useState(() => typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null);
  const [asking, setAsking] = useState(false);

  const continueEditing = () => { setAsking(false); lastField.current?.focus(); };
  const requestClose = () => {
    if (asking) return;
    // Without a form (e.g. the finished invite link) there is no input left to lose.
    if (!changed.current || !root.current?.querySelector('form')) { close(); return; }
    lastField.current = root.current.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    setAsking(true);
  };
  const onEscape = useRef<() => void>(() => {});
  useEffect(() => { onEscape.current = asking ? continueEditing : requestClose; });
  useEffect(() => { if (asking) keepEditing.current?.focus(); }, [asking]);

  useEffect(() => {
    const before = document.body.style.overflow; document.body.style.overflow = 'hidden';
    if (!root.current?.contains(document.activeElement)) root.current?.querySelector<HTMLElement>('input:not([type=hidden]),select,button')?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onEscape.current();
      if (event.key === 'Tab' && root.current) {
        const elements = Array.from(root.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]')).filter(el => el.offsetParent !== null);
        const first = elements[0]; const last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => { document.body.style.overflow = before; document.removeEventListener('keydown', handleKey); opener?.focus(); };
  }, [opener]);

  const markChanged = () => { changed.current = true; };
  // Buttons inside the form body (add or remove a due date) change the draft as well.
  const markButtonChange = (event: MouseEvent<HTMLDivElement>) => { if ((event.target as HTMLElement).closest('form .modal-body button')) markChanged(); };

  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) { event.preventDefault(); requestClose(); } }}>
    <div className={`modal ${wide ? 'wide' : ''}`} ref={root} role="dialog" aria-modal="true" aria-labelledby="modal-title" onChange={markChanged} onClick={markButtonChange}>
      <div className="modal-head"><h2 id="modal-title">{title}</h2><button type="button" className="icon-btn" onClick={requestClose} aria-label="Schließen"><X /></button></div>
      {asking && <div className="modal-discard" role="alertdialog" aria-labelledby="modal-discard-title" aria-describedby="modal-discard-text">
        <div><strong id="modal-discard-title">Eingaben verwerfen?</strong><p id="modal-discard-text">Deine Änderungen sind noch nicht gespeichert.</p></div>
        <div className="modal-discard-actions"><button type="button" className="btn danger small" onClick={close}>Verwerfen</button><button type="button" className="btn small" ref={keepEditing} onClick={continueEditing}>Weiter bearbeiten</button></div>
      </div>}
      {children}
    </div>
  </div>;
}
