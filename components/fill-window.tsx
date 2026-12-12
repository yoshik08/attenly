'use client';

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Space kept under the content, and the page's own bottom padding it cancels out. */
const BOTTOM_GAP = 10;
const PAGE_BOTTOM_PAD = 72;
/** Side margin kept either side of the content, in CSS px. */
const SIDE_GAP = 24;

/**
 * Desktop only: breaks out of the page's max width to the whole content column, and is at
 * least as tall as what the window has left under it, so a layout whose rows share spare
 * height (`1fr`) fills the window exactly. Nothing is scaled: text keeps its size at any
 * window size or browser zoom. When the content's own minimum is taller than the window,
 * the box grows with it and the page scrolls, rather than shrinking anything.
 */
export function FillWindow({ children, className }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);

  useIso(() => {
    const el = box.current;
    if (!el) return;
    let raf = 0;

    const fit = () => {
      const parent = el.parentElement;
      if (!parent || el.offsetParent === null) return; // hidden on phones
      const shell = parent.closest('main')?.parentElement;
      const roomW = (shell?.clientWidth ?? document.documentElement.clientWidth) - SIDE_GAP * 2;
      el.style.marginLeft = `${(parent.clientWidth - roomW) / 2}px`;
      el.style.width = `${roomW}px`;
      el.style.marginBottom = `-${PAGE_BOTTOM_PAD - BOTTOM_GAP}px`;
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.minHeight = `${Math.max(0, window.innerHeight - top - BOTTOM_GAP)}px`;
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(fit);
    };

    fit();
    window.addEventListener('resize', schedule);
    // Late changes: web fonts arriving, or the page above reflowing.
    document.fonts?.ready.then(schedule).catch(() => {});
    const ro = new ResizeObserver(schedule);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
      ro.disconnect();
    };
  }, []);

  return (
    <div ref={box} className={className}>
      {children}
    </div>
  );
}
