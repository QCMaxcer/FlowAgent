/** A small box beside the button that opened it; Esc and a click elsewhere close it. */
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useOnlyOverlay, useUi } from './common.js';

/** The opening button and where it was; kept as numbers too because a refresh may remove it. */
export type Anchor = { left: number; right: number; top: number; bottom: number; trigger: Element };
export const anchorOf = (el: Element): Anchor => {
  const { left, right, top, bottom } = el.getBoundingClientRect();
  return { left, right, top, bottom, trigger: el };
};

/** What a box needs before it can show anything. */
export type Load = { url: string; done: (body: unknown, response: Response) => void };

export function Float({ anchor, close, label, className, place = 'beside', locked = false, load, children }: {
  anchor: Anchor; close: () => void; label: string; className?: string; place?: 'beside' | 'below-end'; locked?: boolean; load?: Load; children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const overlay = useOnlyOverlay(() => { if (!lockedRef.current) close(); });
  const { t, toast } = useUi();
  useEffect(() => {
    if (!load) return;
    const signal = overlay.signal();
    void (async () => {
      try {
        const response = await fetch(load.url, { cache: 'no-store', signal });
        const body = await response.json();
        // A box dismissed meanwhile must not show, close or say anything.
        if (signal.aborted) return;
        if (response.ok) return load.done(body, response);
        toast(`${t('readErr')}：${body?.error?.message ?? response.status}`, true);
      } catch {
        if (signal.aborted) return;
        toast(t('readErr'), true);
      }
      overlay.close();
    })();
  }, []);
  // Re-placed on every render: the size changes with the contents.
  useLayoutEffect(() => {
    const el = box.current!;
    const view = el.ownerDocument.documentElement;
    if (place === 'below-end') {
      const left = Math.min(anchor.right - el.offsetWidth, view.clientWidth - el.offsetWidth - 8);
      el.style.left = Math.max(8, left) + 'px';
      el.style.top = Math.max(8, Math.min(anchor.bottom + 6, view.clientHeight - el.offsetHeight - 8)) + 'px';
      return;
    }
    const right = anchor.right + 6;
    const left = right + el.offsetWidth <= view.clientWidth - 8 ? right : anchor.left - el.offsetWidth - 6;
    el.style.left = Math.max(8, left) + 'px';
    el.style.top = Math.max(8, Math.min(anchor.top - 4, view.clientHeight - el.offsetHeight - 8)) + 'px';
  });
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (lockedRef.current) return;
      const target = e.target as Element;
      if (target.isConnected && !box.current?.contains(target) && !anchor.trigger.contains(target)) overlay.close();
    };
    const escape = (e: KeyboardEvent) => { if (!lockedRef.current && e.key === 'Escape' && !e.isComposing) overlay.close(); };
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  return createPortal(<div className={'float' + (className ? ' ' + className : '')} ref={box} role="dialog" aria-label={label}
    onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation(); }}>{children}</div>,
  document.querySelector('.app') ?? document.body);
}

/** "Finish this run?" beside its button; Enter finishes. */
export function FinishPop({ anchor, confirm, close }: { anchor: Anchor; confirm: () => void; close: () => void }) {
  const { t } = useUi();
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => { yes.current?.focus(); }, []);
  return <Float anchor={anchor} close={close} label={t('finishRunT')} className="ask"><b>{t('finishRunT')}</b>
    <div className="t-sub">{t('finishRunBody')}</div>
    <div className="row"><button className="btn" onClick={close}>{t('cancel')}</button>
      <button className="btn pri" ref={yes} onClick={confirm}>{t('finish')}</button></div>
  </Float>;
}
