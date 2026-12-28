'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn';
import { usePresence } from './overlay';

const PAD = 12;
const GAP = 8;
const OPEN_MS = 160;
/** Long enough to move the pointer from the word onto its card. */
const CLOSE_MS = 180;

/**
 * A small card for a word on the page: it opens when a mouse rests on the word or the keyboard
 * reaches it, and on a tap. The pointer can move onto the card; Escape, a tap elsewhere or a
 * scroll closes it. With `href` the word is also a link: a mouse click or Enter follows it,
 * while a tap opens the card first (the card repeats the link).
 */
export function HoverCard({ card, label, href, className, children }: { card: ReactNode; label: string; href?: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { mounted, shown, closing } = usePresence(open, 140);
  const [place, setPlace] = useState<{ left: number; top: number; up: boolean } | null>(null);
  const word = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const touch = useRef(false);
  const id = useId();

  const after = useCallback((ms: number, next: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(next), ms);
  }, []);
  const now = useCallback((next: boolean) => {
    window.clearTimeout(timer.current);
    setOpen(next);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Under the word, or over it when the window has no room below. Again when the card changes size (a photo loads).
  useLayoutEffect(() => {
    const el = panel.current;
    if (!mounted || !el) return;
    const measure = () => {
      const a = word.current?.getBoundingClientRect();
      if (!a) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const up = a.bottom + GAP + h > window.innerHeight - PAD && a.top - GAP - h >= PAD;
      const left = Math.max(PAD, Math.min(a.left, document.documentElement.clientWidth - PAD - w));
      setPlace({ left, top: up ? a.top - GAP - h : a.bottom + GAP, up });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mounted]);

  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) => word.current?.contains(t as Node) || panel.current?.contains(t as Node);
    const onDown = (e: PointerEvent) => !inside(e.target) && now(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && now(false);
    const onScroll = () => now(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open, now]);

  const handlers = {
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && after(OPEN_MS, true),
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === 'mouse' && after(CLOSE_MS, false),
    onPointerDown: (e: React.PointerEvent) => {
      touch.current = e.pointerType !== 'mouse';
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => e.currentTarget.matches(':focus-visible') && !touch.current && now(true),
    onBlur: () => after(CLOSE_MS, false),
    onClick: (e: React.MouseEvent) => {
      // The word can sit in something clickable (a course card's head): that stays put.
      e.stopPropagation();
      if (href && !touch.current) return;
      if (href) e.preventDefault();
      now(touch.current ? !open : true);
      touch.current = false;
    },
    'aria-describedby': mounted ? id : undefined,
    className: cn('hover-word', className),
  };

  return (
    <>
      {href ? (
        <a ref={(el) => void (word.current = el)} href={href} target="_blank" rel="noreferrer" {...handlers}>
          {children}
        </a>
      ) : (
        <button ref={(el) => void (word.current = el)} type="button" {...handlers}>
          {children}
        </button>
      )}
      {mounted &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="group"
            aria-label={label}
            onPointerEnter={() => now(true)}
            onPointerLeave={(e) => e.pointerType === 'mouse' && after(CLOSE_MS, false)}
            onClick={(e) => e.stopPropagation()}
            style={place ? { left: place.left, top: place.top, transformOrigin: place.up ? '24px 100%' : '24px 0' } : { left: -9999, top: 0 }}
            className={cn(
              't-hovercard fixed z-50 w-max max-w-[min(300px,calc(100vw-24px))] rounded-[20px] bg-pop p-4 text-left text-[13px] font-normal text-fg shadow-[inset_0_0_0_1px_var(--pop-ring),var(--pop-shadow)]',
              place && shown && !closing && 'is-open',
            )}
          >
            {card}
          </div>,
          document.body,
        )}
    </>
  );
}
