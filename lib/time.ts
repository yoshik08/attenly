'use client';

import { useEffect, useState } from 'react';

/** A clock that ticks every `ms` so relative times stay true. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = window.setInterval(() => setNow(Date.now()), ms);
    const onVis = () => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [ms]);
  return now;
}

const timeFmt = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** "just now", "4 min ago", "2 h ago", "yesterday 6:40 pm", "Mon 3 Nov". */
export function ago(iso: string | null | undefined, now: number): string {
  if (!iso) return 'never';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return 'never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  const d = new Date(now);
  const midnight = (back: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
  if (h < 24 || t >= midnight(0)) return `${h} h ago`;
  // The calendar day before, not the last 48 hours: read on Wednesday morning, Monday evening isn't yesterday.
  return t >= midnight(1) ? `yesterday ${timeFmt.format(t)}` : dayFmt.format(t);
}

export function clock(iso: string): string {
  return timeFmt.format(new Date(iso));
}

/** A clock that ticks every second, but only while `active` (a running wait's timer). */
export function useSeconds(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const iv = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(iv);
    };
  }, [active]);
  return now;
}

/** A duration as a stopwatch reads: "0:07", "1:42". */
export function stopwatch(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
