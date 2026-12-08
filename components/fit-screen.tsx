'use client';

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const MIN = 0.4;
const MAX = 2;
/** Space kept under the content, and the page's own bottom padding it cancels out. */
const BOTTOM_GAP = 20;
const PAGE_BOTTOM_PAD = 72;
/** Side margin kept either side of the content, in CSS px. */
const SIDE_GAP = 24;

/**
 * Desktop only: draws its children so they fill the window exactly, with no scrolling, at any browser
 * zoom or screen size. It breaks out of the page's max width, then finds the largest scale at which the
 * content (laid out at window-size / scale) still fits. Zooming the browser changes the window's CSS
 * size, which re-runs the fit, so the picture stays full instead of growing scrollbars.
 *
 * The content should be a flex column whose main part has `flex-1` and stretches into spare height.
 */
export function FitScreen({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);

  useIso(() => {
    const box = outer.current;
    const el = inner.current;
    if (!box || !el) return;
    let raf = 0;

    const fit = () => {
      const parent = box.parentElement;
      if (!parent || box.offsetParent === null) return; // hidden on phones
      const top = box.getBoundingClientRect().top + window.scrollY;
      const shell = parent.closest('main')?.parentElement;
      const roomW =
        (shell?.clientWidth ?? document.documentElement.clientWidth) -
        SIDE_GAP * 2;
      const roomH = Math.max(320, window.innerHeight - top - BOTTOM_GAP);
      box.style.marginLeft = `${(parent.clientWidth - roomW) / 2}px`;
      box.style.width = `${roomW}px`;
      box.style.height = `${roomH}px`;
      box.style.marginBottom = `-${PAGE_BOTTOM_PAD - BOTTOM_GAP}px`;

      const apply = (s: number) => {
        el.style.width = `${roomW / s}px`;
        el.style.height = `${roomH / s}px`;
        el.style.transform = `scale(${s})`;
      };
      const fits = (s: number) => {
        apply(s);
        return (
          el.scrollHeight <= el.clientHeight + 1 &&
          el.scrollWidth <= el.clientWidth + 1
        );
      };

      // Biggest scale that still fits; the largest a window can show wins, down to a floor.
      if (fits(MAX)) return;
      let lo = MIN;
      let hi = MAX;
      for (let i = 0; i < 11; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      apply(lo);
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(fit);
    };

    fit();
    window.addEventListener("resize", schedule);
    // Late changes: web fonts arriving, or the content reflowing (legend wrapping, new sync).
    document.fonts?.ready.then(schedule).catch(() => {});
    const ro = new ResizeObserver(schedule);
    if (box.parentElement) ro.observe(box.parentElement);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      ro.disconnect();
    };
  }, []);

  return (
    <div ref={outer} className={className}>
      <div
        ref={inner}
        className="flex flex-col overflow-hidden"
        style={{ transformOrigin: 'top left' }}
      >
        {children}
      </div>
    </div>
  );
}
