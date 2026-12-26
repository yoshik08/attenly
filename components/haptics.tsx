'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useStore } from './store';

/**
 * Touch feedback, where the browser has it: Chrome and its relatives on Android. Safari has no
 * vibration for websites on any iPhone; the one thing it does buzz for is a real switch being
 * tapped, which is why Switch (./switch.tsx) is one.
 *
 * Only a tap that changes something buzzes: a tab, a switch, a day, a class marked, a − or +.
 * Links and ordinary buttons stay still, so the feedback keeps its meaning.
 */
const PATTERNS = {
  tap: 10,
  hold: 18,
  /** Two light beats: done. */
  success: [12, 70, 18],
  /** Two heavy ones: it didn't work. */
  failure: [40, 60, 40],
} as const;

let on = true;
let heldAt = 0;

export function buzz(kind: keyof typeof PATTERNS) {
  if (!on || typeof navigator === 'undefined' || !('vibrate' in navigator)) return;
  // Letting go of a press-and-hold is a click too: it already buzzed.
  if (kind === 'hold') heldAt = Date.now();
  else if (kind === 'tap' && Date.now() - heldAt < 800) return;
  const p = PATTERNS[kind];
  navigator.vibrate(typeof p === 'number' ? p : [...p]);
}

/** What buzzes when tapped, matched before the tap takes effect: the tab already chosen stays still. */
const CHANGES = '[role="tab"][aria-selected="false"], [role="switch"], button[aria-pressed], .dock-link:not([data-on="true"]), .icon-btn, .day-cell';

/**
 * One listener for the whole app, and a beat when a sync the student asked for ends. Draws nothing:
 * a component of its own, so that following the sync redraws no screen.
 */
export function Haptics() {
  const { settings, sync } = useStore();
  useEffect(() => {
    on = settings.haptics;
  }, [settings.haptics]);

  useEffect(() => {
    // Capture: runs before the control's own handler changes its state.
    const onClick = (e: MouseEvent) => {
      if ((e as PointerEvent).pointerType !== 'touch' || !(e.target instanceof Element)) return;
      const hit = e.target.closest(CHANGES);
      if (hit && !hit.matches(':disabled, [aria-disabled="true"]')) buzz('tap');
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  const wasRunning = useRef(false);
  useEffect(() => {
    // The app's own refreshes end silently; only Sync now and Force sync answer.
    if (wasRunning.current && !sync.running && sync.mode && sync.mode !== 'auto') buzz(sync.message ? 'failure' : 'success');
    wasRunning.current = sync.running;
  }, [sync]);
  return null;
}

const never = () => () => {};
/** A touch screen in a browser that can vibrate: the only place a setting for it means anything. */
export function useCanBuzz(): boolean {
  return useSyncExternalStore(
    never,
    () => 'vibrate' in navigator && window.matchMedia('(pointer: coarse)').matches,
    () => false,
  );
}
