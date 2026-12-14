import { useEffect, useState } from 'react';

/** Redraws the caller every minute while the page is visible, and as soon as it becomes visible again. */
export function useMinuteRedraw(): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const redraw = () => setTick(n => n + 1);
    function follow() {
      clearInterval(timer);
      if (document.visibilityState !== 'visible') return;
      redraw();
      timer = setInterval(redraw, 60_000);
    }
    follow();
    document.addEventListener('visibilitychange', follow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', follow);
    };
  }, []);
}
