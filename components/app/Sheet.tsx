'use client';
// Fenster von unten (Handy) oder in der Mitte (Desktop). Eine Feder treibt --p von 0 nach 1,
// deshalb lässt es sich jederzeit greifen, zurückziehen oder nach unten wegwischen.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent as Pointer, type ReactNode } from 'react';
import { SheetContext } from './kit';

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export interface SheetPage { key: number; node: ReactNode }

export function Sheet({ stack, closing, busy, error, fail, back, onCloseStart, onClosed }: { stack: SheetPage[]; closing: boolean; busy: boolean; error: string; fail: (m: string) => void; back: () => void; onCloseStart: () => void; onClosed: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), panel = useRef<HTMLDivElement>(null), titleId = useId();
  const motion = useRef({ p: 0, v: 0, raf: 0, timer: 0 as ReturnType<typeof setTimeout> | 0 });
  const drag = useRef<{ y: number; p: number; height: number; points: [number, number][] } | null>(null);
  const dirty = useRef(false), pressed = useRef<EventTarget | null>(null), depth = useRef(0), opener = useRef<HTMLElement | null>(null);
  const [asking, setAsking] = useState(false);

  const setP = (p: number) => { motion.current.p = p; dialog.current?.style.setProperty('--p', String(p)); };
  const halt = () => { cancelAnimationFrame(motion.current.raf); if (motion.current.timer) clearTimeout(motion.current.timer); };
  const spring = useCallback((to: number, v = 0, done?: () => void) => {
    const m = motion.current; halt(); m.v = v;
    const end = () => { halt(); m.v = 0; setP(to); done?.(); };
    if (calm()) { end(); return; }
    m.timer = setTimeout(end, 700); // sichert das Ende auch in einem Hintergrund-Tab
    const w = 2 * Math.PI / .36; let last = performance.now();
    const frame = (t: number) => { const dt = Math.min(.032, Math.max(0, (t - last) / 1000)); last = t; const x = m.p - to, b = m.v + w * x, e = Math.exp(-w * dt); m.v = (m.v - w * b * dt) * e; const n = (x + b * dt) * e; if (Math.abs(n) < .0008 && Math.abs(m.v) < .02) { end(); return; } setP(to + n); m.raf = requestAnimationFrame(frame); };
    m.raf = requestAnimationFrame(frame);
  }, []);

  const requestClose = useCallback((v = 0) => {
    if (busy) { spring(1, v); return; }
    if (dirty.current && dialog.current?.querySelector('.db :is(input,select,textarea)')) { spring(1, v); setAsking(true); return; }
    motion.current.v = v; onCloseStart();
  }, [busy, spring, onCloseStart]);

  const top = stack.at(-1)?.key;
  useLayoutEffect(() => {
    const node = dialog.current; if (!node) return;
    if (stack.length && !node.open) { opener.current = document.activeElement as HTMLElement; dirty.current = false; setP(0); const y = window.scrollY; node.showModal(); if (window.scrollY !== y) window.scrollTo({ top: y, behavior: 'instant' }); spring(1); }
    const step = Math.sign(stack.length - depth.current); const page = panel.current?.querySelector<HTMLElement>('.page-in:not([hidden])');
    if (page && depth.current && stack.length && step && !calm()) page.querySelector('.db')?.animate([{ opacity: 0, transform: `translateX(${step * 36}px)` }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.32,.72,0,1)' });
    if (page && !page.contains(document.activeElement)) page.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
    depth.current = stack.length;
  }, [top, stack.length, spring]);
  useEffect(() => {
    if (closing) { dirty.current = false; setAsking(false); spring(0, motion.current.v, () => { dialog.current?.close(); onClosed(); if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); else document.getElementById('main')?.focus({ preventScroll: true }); }); }
    else if (stack.length && dialog.current?.open && motion.current.p < 1) spring(1, motion.current.v);
  }, [closing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => halt(), []);
  // Der Hintergrund scrollt nicht mit: Wischen zählt nur, wo im Fenster wirklich etwas zu scrollen ist.
  useEffect(() => {
    const node = dialog.current; if (!node) return;
    const hold = (e: TouchEvent) => {
      if (!e.cancelable || e.touches.length > 1) return;
      for (let el = e.target as HTMLElement | null; el && el !== node; el = el.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(el);
        if ((/auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight) || (/auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth)) return;
      }
      e.preventDefault();
    };
    node.addEventListener('touchmove', hold, { passive: false });
    return () => node.removeEventListener('touchmove', hold);
  }, []);
  // Tastatur auf dem Handy: Fenster und Speichern-Knopf bleiben darüber sichtbar.
  useEffect(() => { const view = window.visualViewport; if (!view) return; const fit = () => { const keyboard = innerHeight - view.height > 80; dialog.current?.style.setProperty('--vv', keyboard ? `${view.height}px` : '100dvh'); dialog.current?.style.setProperty('--kb', keyboard ? `${Math.max(0, innerHeight - view.height - view.offsetTop)}px` : '0px'); }; view.addEventListener('resize', fit); return () => view.removeEventListener('resize', fit); }, []);

  const down = (e: Pointer) => { pressed.current = e.target; const head = (e.target as HTMLElement).closest('.dh'); if (!head || (e.target as HTMLElement).closest('button') || closing || matchMedia('(min-width: 860px)').matches) return; halt(); head.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, p: motion.current.p, height: panel.current!.offsetHeight, points: [[e.timeStamp, e.clientY]] }; };
  const move = (e: Pointer) => { const d = drag.current; if (!d) return; const p = d.p - (e.clientY - d.y) / d.height; setP(p > 1 ? 1 + (p - 1) * .12 : p); d.points.push([e.timeStamp, e.clientY]); if (d.points.length > 5) d.points.shift(); };
  const up = (e: Pointer) => { const d = drag.current; if (!d) return; drag.current = null; const a = d.points[0], b = d.points.at(-1)!; const v = e.timeStamp - b[0] < 80 && b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) * 1000 : 0; const landing = (1 - motion.current.p) * d.height + v / 1000 * .998 / .002; if (landing > d.height * .5) requestClose(-v / d.height); else spring(1, -v / d.height); };

  return <dialog ref={dialog} aria-labelledby={titleId} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
    onClick={e => { if (e.target === dialog.current && pressed.current === dialog.current) requestClose(); }}
    onClose={() => { if (!closing && stack.length && !dialog.current?.open) onClosed(); }}
    onCancel={e => { if (e.target !== dialog.current) return; e.preventDefault(); if (asking) setAsking(false); else requestClose(); }}
    onInput={e => { if ((e.target as HTMLElement).closest('form')?.querySelector('.df .btn')) dirty.current = true; if (error) fail(''); }}>
    <div className="sheet" ref={panel}>
      {stack.map((page, i) => <div key={page.key} className="page-in" hidden={i !== stack.length - 1} style={i === stack.length - 1 ? { display: 'contents' } : undefined}><SheetContext.Provider value={{ depth: i + 1, busy, error: i === stack.length - 1 ? error : '', fail, back, requestClose: () => requestClose(), titleId: i === stack.length - 1 ? titleId : `${titleId}-${i}` }}>{page.node}</SheetContext.Provider></div>)}
      {asking && <div className="ask" role="alertdialog" aria-label="Eingaben verwerfen?"><div className="card"><b>Eingaben verwerfen?</b><span className="s">Du hast noch nicht gespeichert.</span></div><button type="button" className="btn r" onClick={() => { dirty.current = false; setAsking(false); onCloseStart(); }}>Verwerfen</button><button type="button" className="btn g" autoFocus onClick={() => setAsking(false)}>Weiter bearbeiten</button></div>}
    </div>
  </dialog>;
}
