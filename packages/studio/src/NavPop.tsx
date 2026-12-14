/** A panel beside the left column, level with the item that opened it. */
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { InOverlay, useOnlyOverlay } from './common.js';

export function NavPop({ anchor, close, children }: { anchor: string; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const self = useOnlyOverlay(close);
  // Re-placed on every render: the panel's height changes with its contents.
  useLayoutEffect(() => {
    const pop = box.current;
    const app = pop?.parentElement;
    // Ids come from the server, which only allows letters, digits, "-" and "_".
    const item = app?.querySelector<HTMLElement>(`[data-anchor="${anchor}"]`);
    const nav = app?.querySelector<HTMLElement>('.nav');
    if (!pop || !app || !item || !nav) return;
    const itemTop = item.getBoundingClientRect().top - app.getBoundingClientRect().top;
    const top = Math.max(8, Math.min(itemTop - 12, app.clientHeight - pop.offsetHeight - 8));
    pop.style.left = nav.offsetWidth + 8 + 'px';
    pop.style.top = top + 'px';
    pop.style.setProperty('--ay', itemTop - top + item.offsetHeight / 2 - 6 + 'px');
  });
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      const target = e.target as Element;
      if (target.isConnected && !target.closest('.navpop,[data-anchor],.mask')) close();
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [close]);
  return <div className="navpop" ref={box}><InOverlay.Provider value={self}>{children}</InOverlay.Provider></div>;
}
