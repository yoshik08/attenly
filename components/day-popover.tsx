'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePresence } from './overlay';
import { buzz } from './haptics';
import { cn } from './cn';

const PAD = 12;
const GAP = 10;

type Placement = { left: number; top: number; origin: string };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

/**
 * Where a panel of w × h goes for a cell at `a`: beside it when the window has room
 * (right first), else under it, else over it; always inside the window. The origin is
 * the point nearest the cell, so the panel grows out of the day it belongs to.
 */
export function placeBeside(a: DOMRect, w: number, h: number, vw: number, vh: number): Placement {
  const mid = a.top + a.height / 2;
  const right = a.right + GAP + w <= vw - PAD;
  const left = !right && a.left - GAP - w >= PAD;
  if (right || left) {
    const x = right ? a.right + GAP : a.left - GAP - w;
    const y = clamp(a.top - 8, PAD, vh - PAD - h);
    return { left: x, top: y, origin: `${right ? 0 : w}px ${clamp(mid - y, 18, h - 18)}px` };
  }
  const x = clamp(a.left + a.width / 2 - w / 2, PAD, vw - PAD - w);
  const below = a.bottom + GAP + h <= vh - PAD || a.top - GAP - h < PAD;
  const y = below ? clamp(a.bottom + GAP, PAD, vh - PAD - h) : a.top - GAP - h;
  return { left: x, top: y, origin: `${clamp(a.left + a.width / 2 - x, 18, w - 18)}px ${below ? 0 : h}px` };
}

/**
 * A panel that opens out of one element (a calendar day) for a pointer: beside it, in a
 * portal so no transformed ancestor can move it. Not modal: a click outside, Escape or
 * focus moving away closes it. It follows its element through scrolls and resizes, and
 * glides to another one when aimed at it while open.
 */
export function AnchoredPanel({
  anchor,
  open,
  onClose,
  labelledBy,
  children,
  className,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  children: ReactNode;
  className?: string;
}) {
  const { mounted, shown, closing } = usePresence(open, 150);
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Placement | null>(null);
  const [glide, setGlide] = useState(false);
  // The element it was last aimed at: the exit plays where the panel was.
  const aim = useRef<HTMLElement | null>(null);

  const measure = useCallback(() => {
    const el = panel.current;
    const a = aim.current;
    if (!el || !a) return;
    if (!a.isConnected) return onClose();
    const r = a.getBoundingClientRect();
    // The day scrolled out of the window: nothing left to point at.
    if (open && (r.bottom < 0 || r.top > innerHeight)) return onClose();
    setPlace(placeBeside(r, el.offsetWidth, el.offsetHeight, document.documentElement.clientWidth, innerHeight));
  }, [onClose, open]);

  // Placed before the first paint, so it never shows in the wrong spot.
  useLayoutEffect(() => {
    if (anchor) aim.current = anchor;
    if (mounted) measure();
  }, [mounted, anchor, measure]);

  // Aimed at another day while open: glide there instead of jumping.
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const before = last.current;
    last.current = anchor;
    if (!shown || !anchor || !before || before === anchor) return;
    // A one-off class flip that marks the move; the CSS transition does the rest.
    setGlide(true);
    const t = window.setTimeout(() => setGlide(false), 320);
    return () => window.clearTimeout(t);
  }, [anchor, shown]);

  useEffect(() => {
    if (!mounted) return;
    let raf = 0;
    const again = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    const ro = new ResizeObserver(again);
    if (panel.current) ro.observe(panel.current);
    window.addEventListener('resize', again);
    window.addEventListener('scroll', again, true);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', again);
      window.removeEventListener('scroll', again, true);
    };
  }, [mounted, measure]);

  useEffect(() => {
    if (!open) return;
    // Focus that a click moves is the click's business (handled here); only keys close on focus.
    let pointing = false;
    const onDown = (e: PointerEvent) => {
      pointing = true;
      // A right-click (ctrl-click on a Mac) re-aims it on a day, or is a menu elsewhere (below).
      if (e.button === 2 || (e.button === 0 && e.ctrlKey) || panel.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onUp = () => {
      pointing = false;
    };
    const onMenu = (e: MouseEvent) => {
      if (!e.defaultPrevented && !panel.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
      aim.current?.focus({ preventScroll: true });
    };
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Node | null;
      if (pointing || !t || t === document.body || t === aim.current || panel.current?.contains(t)) return;
      onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('contextmenu', onMenu);
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      document.removeEventListener('contextmenu', onMenu);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open, onClose]);

  // Into the panel once it is there, and again for each day it is aimed at.
  useEffect(() => {
    // A selector list matches in page order (the close button first), so the marked control is looked for on its own.
    const p = panel.current;
    if (shown) (p?.querySelector<HTMLElement>('[data-autofocus]') ?? p?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus({ preventScroll: true });
  }, [shown, anchor]);

  if (!mounted) return null;
  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-labelledby={labelledBy}
      data-glide={glide || undefined}
      style={place ? { left: place.left, top: place.top, transformOrigin: place.origin } : { left: -9999, top: 0 }}
      className={cn(
        't-daypop fixed z-50 max-h-[calc(100dvh-24px)] overflow-y-auto overscroll-contain rounded-[24px] bg-pop shadow-[inset_0_0_0_1px_var(--pop-ring),var(--pop-shadow)]',
        place && shown && !closing && 'is-open',
        closing && 'is-closing',
        className,
      )}
    >
      {children}
    </div>,
    document.body,
  );
}

/**
 * Press and hold on a touch screen, the phone's right-click: fires after `ms` unless the
 * finger moves or lifts first. The held element sinks a little while it charges.
 */
export function useHold(onHold: (el: HTMLElement) => void, ms = 420) {
  const fire = useRef(onHold);
  useEffect(() => {
    fire.current = onHold;
  });
  const timer = useRef(0);
  const held = useRef<{ x: number; y: number; el: HTMLElement } | null>(null);
  const fired = useRef(false);
  const touchedAt = useRef(0);

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    held.current?.el.classList.remove('is-holding');
    held.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const trigger = useCallback(
    (el: HTMLElement) => {
      cancel();
      fired.current = true;
      buzz('hold');
      fire.current(el);
    },
    [cancel],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      fired.current = false;
      if (e.pointerType === 'mouse' || e.button !== 0) return;
      touchedAt.current = Date.now();
      const el = e.currentTarget;
      cancel();
      held.current = { x: e.clientX, y: e.clientY, el };
      el.classList.add('is-holding');
      timer.current = window.setTimeout(() => trigger(el), ms);
    },
    [cancel, trigger, ms],
  );
  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const h = held.current;
      if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 10) cancel();
    },
    [cancel],
  );

  return {
    handlers: { onPointerDown, onPointerMove, onPointerUp: cancel, onPointerCancel: cancel, onPointerLeave: cancel },
    /** True for the click that ends a hold: it opened the day, so it mustn't also mark it. */
    consumeClick: () => {
      const f = fired.current;
      fired.current = false;
      return f;
    },
    /** A context menu just after a touch is the hold itself (Android sends one): fire it now. */
    fromTouch: () => Date.now() - touchedAt.current < 1500,
    /** Opens from a context menu that a touch raised, unless the hold already did. */
    holdNow: (el: HTMLElement) => {
      if (!fired.current) trigger(el);
    },
  };
}
