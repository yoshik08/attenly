'use client';

import { useCallback, useEffect, useState } from 'react';
import { isTheme, THEME_COLOR, THEME_KEY, type Theme } from '@/lib/theme';

export type { Theme } from '@/lib/theme';

export function readTheme(): Theme {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return isTheme(t) ? t : 'dark';
  } catch {
    return 'dark';
  }
}

/** Puts a theme on the page now. */
export function applyTheme(t: Theme): void {
  const root = document.documentElement;
  // Every surface changes colour at once; no half-second of cross-fading cards.
  root.classList.add('theme-switching');
  if (t === 'dark') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', t);
  root.style.colorScheme = t === 'light' ? 'light' : 'dark';
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute('content', THEME_COLOR[t]);
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
}

/** The saved theme and a setter that saves and applies it. Tabs of one browser follow each other. */
/** Fired on window whenever this tab changes theme, so every switch on screen (top bar, Settings) agrees. */
const THEME_EVENT = 'attenly:theme';

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setThemeState] = useState<Theme>('dark');
  useEffect(() => {
    // The saved choice is only readable after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setThemeState(readTheme());
    const onChange = (e: Event) => setThemeState((e as CustomEvent<Theme>).detail);
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY || e.key === null) setThemeState(readTheme());
    };
    window.addEventListener(THEME_EVENT, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(THEME_EVENT, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  const setTheme = useCallback((t: Theme) => {
    try {
      if (t === 'dark') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, t);
    } catch {
      /* storage blocked: the theme still applies to this visit */
    }
    setThemeState(t);
    applyTheme(t);
    window.dispatchEvent(new CustomEvent<Theme>(THEME_EVENT, { detail: t }));
  }, []);
  return [theme, setTheme];
}

/**
 * Mounted once by the app shell: re-applies the saved theme after hydration (the browser
 * chrome's colour meta may arrive after the inline script ran) and follows a change made
 * in another tab of this browser.
 */
export function useThemeSync(): void {
  useEffect(() => {
    const t = readTheme();
    if (t !== 'dark') applyTheme(t);
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY || e.key === null) applyTheme(readTheme());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
}
