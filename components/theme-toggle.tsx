'use client';

import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Moon, Sun } from '@phosphor-icons/react';
import { useTheme, type Theme } from './theme';
import { cn } from './cn';

/**
 * The top-right light/dark switch. Dark and light only: OLED stays a Settings choice, and
 * from OLED the switch goes to light.
 *
 * Pressing it powers up: an aura flares around the button (gold on the way to light, electric
 * blue on the way to dark), lightning crackles, the page shakes, then a shockwave bursts and
 * the new theme spreads out from the button in a circle (a view transition where the browser
 * has them). Reduced motion switches at once.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const [theme, setTheme] = useTheme();
  const btn = useRef<HTMLButtonElement>(null);
  const [charging, setCharging] = useState(false);
  const light = theme === 'light';
  const next: Theme = light ? 'dark' : 'light';

  const toggle = () => {
    if (charging) return;
    const el = btn.current;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!el || reduce) {
      setTheme(next);
      return;
    }
    setCharging(true);
    void powerUp(el, next, () => flushSync(() => setTheme(next))).finally(() => setCharging(false));
  };

  return (
    <button
      ref={btn}
      type="button"
      onClick={toggle}
      aria-label={light ? 'Switch to dark mode' : 'Switch to light mode'}
      title={light ? 'Dark mode' : 'Light mode'}
      data-charging={charging || undefined}
      data-to={next}
      data-testid="theme-toggle"
      className={cn('ssj-toggle press', className)}
    >
      <span className="ssj-toggle-icon" key={light ? 'moon' : 'sun'}>
        {light ? <Moon size={19} weight="fill" aria-hidden /> : <Sun size={19} weight="fill" aria-hidden />}
      </span>
    </button>
  );
}

/** When the burst happens and the theme changes, after the aura has gathered (ms). */
const BURST_AT = 440;
/** How long the stage stays up in all. */
const STAGE_MS = 1500;

const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/** A jagged bolt from near the centre outwards, as SVG points (centre at 0,0). */
function boltPoints(angle: number, inner: number, outer: number): string {
  const pts: string[] = [];
  const steps = 6;
  for (let i = 0; i <= steps; i++) {
    const r = inner + ((outer - inner) * i) / steps;
    const jitter = i === 0 || i === steps ? 0 : (Math.random() - 0.5) * 0.55;
    const a = angle + jitter;
    pts.push(`${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`);
  }
  return pts.join(' ');
}

/**
 * The power-up, drawn on a fixed stage over the page (its own view-transition group, so it keeps
 * moving while the page underneath is swapped). `apply` changes the theme; it runs at the burst.
 */
async function powerUp(el: HTMLElement, to: Theme, apply: () => void): Promise<void> {
  const box = el.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const root = document.documentElement;
  // Far enough for the circle to cover the whole window from the button.
  const r = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y)) + 24;
  root.style.setProperty('--ssj-x', `${x}px`);
  root.style.setProperty('--ssj-y', `${y}px`);
  root.style.setProperty('--ssj-r', `${r}px`);

  const stage = document.createElement('div');
  stage.className = 'ssj-stage';
  stage.dataset.to = to;
  stage.setAttribute('aria-hidden', 'true');
  stage.style.setProperty('--x', `${x}px`);
  stage.style.setProperty('--y', `${y}px`);

  const sparks = Array.from({ length: 28 }, (_, i) => {
    const a = (i / 28) * Math.PI * 2 + Math.random() * 0.4;
    const d = 70 + Math.random() * 140;
    const s = document.createElement('span');
    s.className = 'ssj-spark';
    s.style.setProperty('--dx', `${(Math.cos(a) * d * 0.7).toFixed(1)}px`);
    // Sparks drift upward, as an aura's embers do.
    s.style.setProperty('--dy', `${(Math.sin(a) * d * 0.5 - 60 - Math.random() * 90).toFixed(1)}px`);
    s.style.setProperty('--d', `${Math.round(Math.random() * 380)}ms`);
    s.style.setProperty('--s', `${(2 + Math.random() * 3.5).toFixed(1)}px`);
    return s;
  });
  const bolts = Array.from({ length: 5 }, (_, i) => {
    const a = (i / 5) * Math.PI * 2 + Math.random() * 0.8;
    return `<polyline points="${boltPoints(a, 26, 95 + Math.random() * 70)}" style="--d:${Math.round(Math.random() * 260)}ms" />`;
  }).join('');

  stage.innerHTML =
    '<span class="ssj-rays"></span>' +
    '<span class="ssj-aura"><span class="ssj-flame ssj-flame-3"></span><span class="ssj-flame ssj-flame-2"></span><span class="ssj-flame ssj-flame-1"></span></span>' +
    '<span class="ssj-core"></span>' +
    `<svg class="ssj-bolts" viewBox="-180 -180 360 360" width="360" height="360">${bolts}</svg>` +
    '<span class="ssj-ring"></span><span class="ssj-ring ssj-ring-2"></span>' +
    '<span class="ssj-flash"></span>';
  stage.append(...sparks);
  document.body.appendChild(stage);

  const shaker = document.querySelector<HTMLElement>('[data-ssj-shake]');
  shaker?.classList.add('ssj-shake');
  try {
    await wait(BURST_AT);
    shaker?.classList.remove('ssj-shake');
    stage.classList.add('is-burst');
    const vt = (document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } }).startViewTransition;
    if (typeof vt === 'function') {
      root.classList.add('ssj-vt');
      try {
        const t = vt.call(document, apply);
        await t.finished.catch(() => undefined);
      } finally {
        root.classList.remove('ssj-vt');
      }
    } else {
      apply();
    }
    await wait(Math.max(0, STAGE_MS - BURST_AT - 700));
  } finally {
    shaker?.classList.remove('ssj-shake');
    stage.classList.add('is-gone');
    window.setTimeout(() => stage.remove(), 320);
  }
}
