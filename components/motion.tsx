'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Tweens 0 → `to` over `ms` with anime.js's out(4) curve, calling `frame` each frame.
 * Returns a cancel function. Small enough that the count-up needs no animation library.
 */
function tween(to: number, ms: number, frame: (v: number) => void, done: () => void): () => void {
  let raf = 0;
  const t0 = performance.now();
  const step = (t: number) => {
    const p = Math.min(1, (t - t0) / ms);
    frame(to * (1 - (1 - p) ** 4));
    if (p < 1) raf = requestAnimationFrame(step);
    else done();
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const PAINTED_KEY = 'attenly:painted';

/**
 * True until the orchestrated intro has played once this session. A pure read,
 * so it is safe in render: React may render a component more than once before
 * keeping one (Strict Mode always does in development), and a claim written
 * during render would be spent by the render React throws away.
 */
export function introPending(): boolean {
  if (reducedMotion()) return false;
  try {
    return !sessionStorage.getItem(PAINTED_KEY);
  } catch {
    return false;
  }
}

/** Plays the intro on the first committed paint this session; afterwards false. */
export function useIntro(): boolean {
  const [intro] = useState(introPending);
  useEffect(() => {
    if (!intro) return;
    try {
      sessionStorage.setItem(PAINTED_KEY, '1');
    } catch {
      // Storage unavailable (private mode): the intro may play again next time.
    }
  }, [intro]);
  return intro;
}

/**
 * A figure that counts up once on its first paint, and afterwards pops in
 * only the digits that changed. The text lives outside React's tree so the
 * animation never fights reconciliation; screen readers get the aria-label.
 */
export function Figure({
  value,
  suffix = '%',
  className,
  countUp = false,
  decimals = 0,
  fraction = false,
}: {
  value: number | null;
  suffix?: string;
  className?: string;
  countUp?: boolean;
  decimals?: number;
  /** Print the digits after the point smaller than the whole number (.fig-frac): "84" then ".21". */
  fraction?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef<number | null | undefined>(undefined);
  const fmt = (v: number) => v.toFixed(decimals);
  const text = value == null ? '—' : `${fmt(value)}${suffix}`;
  const split = fraction && decimals > 0;
  /** Sets the figure's text, the part after the point in its own smaller span when `split`. */
  const paint = (el: HTMLElement, s: string) => {
    const dot = split ? s.indexOf('.') : -1;
    if (dot < 0) {
      el.textContent = s;
      return;
    }
    const frac = document.createElement('span');
    frac.className = 'fig-frac';
    frac.textContent = s.slice(dot, dot + 1 + decimals);
    el.replaceChildren(document.createTextNode(s.slice(0, dot)), frac, document.createTextNode(s.slice(dot + 1 + decimals)));
  };

  useIso(() => {
    const el = ref.current;
    if (!el) return;
    const before = prev.current;
    prev.current = value;

    if (value == null) {
      el.textContent = '—';
      return;
    }
    if (before === undefined) {
      if (countUp && !reducedMotion()) {
        paint(el, `${fmt(0)}${suffix}`);
        const cancel = tween(
          value,
          520,
          (v) => {
            paint(el, `${fmt(decimals ? v : Math.round(v))}${suffix}`);
          },
          () => {
            paint(el, `${fmt(value)}${suffix}`);
          },
        );
        return () => {
          cancel();
          paint(el, `${fmt(value)}${suffix}`);
        };
      }
      paint(el, `${fmt(value)}${suffix}`);
      return;
    }
    if (before === value || before == null || reducedMotion()) {
      paint(el, `${fmt(value)}${suffix}`);
      return;
    }
    // Number pop-in (transitions.dev): shared leading digits stay still.
    const next = `${fmt(value)}${suffix}`;
    const old = `${fmt(before)}${suffix}`;
    let same = 0;
    while (same < next.length && same < old.length && next[same] === old[same]) same++;
    const dot = split ? next.indexOf('.') : -1;
    const group = document.createElement('span');
    group.className = 't-digit-group';
    let k = 0;
    for (let i = 0; i < next.length; i++) {
      const d = document.createElement('span');
      d.className = 't-digit';
      d.textContent = next[i];
      if (dot >= 0 && i >= dot && i <= dot + decimals) d.classList.add('fig-frac');
      if (i < same) d.setAttribute('data-same', '');
      else d.style.setProperty('--i', String(k++));
      group.appendChild(d);
    }
    el.replaceChildren(group);
    void group.offsetWidth;
    group.classList.add('is-animating');
    // Decimals and suffix too: switching Settings → Exact percentages repaints a figure whose value stayed put (100 → 100.00).
  }, [value, decimals, split, suffix]);

  return (
    <span className={className}>
      <span ref={ref} aria-hidden="true" />
      <span className="sr-only">{text}</span>
    </span>
  );
}
