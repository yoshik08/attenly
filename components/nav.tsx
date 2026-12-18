'use client';

/** The sections of the app: the desktop sidebar and the phone dock with its More sheet. */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BookOpenText,
  Books,
  Calculator,
  CalendarBlank,
  ClipboardText,
  CalendarX,
  ChartLineUp,
  ChatCircleText,
  ClockCounterClockwise,
  Exam,
  IdentificationCard,
  Megaphone,
  DotsThreeCircle,
  GearSix,
  GraduationCap,
  Receipt,
  ChartDonut,
  type Icon,
} from '@/components/icons';
import { useStoreData } from './store';
import { Sheet } from './overlay';
import { cn } from './cn';
import { Logo } from './logo';
import { SyncButton } from './sync-status';
import { AccountMenu } from './account-menu';

interface Section {
  href: string;
  label: string;
  /** The phone dock's shorter label. */
  short?: string;
  Icon: Icon;
  /** One line for the phone's More sheet. */
  blurb?: string;
}

const MAIN: Section[] = [
  { href: '/', label: 'Attendance', Icon: ChartDonut },
  { href: '/timetable', label: 'Timetable', Icon: CalendarBlank },
  { href: '/plan', label: 'Plan the day', short: 'Plan', Icon: ClipboardText },
  { href: '/forecast', label: 'Forecast', Icon: ChartLineUp },
  { href: '/holidays', label: 'Holidays', Icon: CalendarX, blurb: 'Days off, left out of the forecast' },
  { href: '/history', label: 'History', Icon: ClockCounterClockwise, blurb: 'Every class, day by day' },
];
const RECORDS: Section[] = [
  { href: '/marks', label: 'Marks', Icon: Exam, blurb: 'Internals and exam rooms' },
  { href: '/booklets', label: 'Booklets', Icon: BookOpenText, blurb: 'Scanned answer scripts' },
  { href: '/courses', label: 'Courses', Icon: Books, blurb: 'Faculty and sections by term' },
  { href: '/cgpa', label: 'CGPA', Icon: GraduationCap, blurb: 'Grades and SGPA by semester' },
  { href: '/payments', label: 'Payments', Icon: Receipt, blurb: 'Semester fees and receipts' },
  { href: '/circulars', label: 'Circulars', Icon: Megaphone, blurb: 'From the registrar' },
  { href: '/feedback', label: 'Feedback', Icon: ChatCircleText, blurb: 'File every faculty form at once' },
  { href: '/calculator', label: 'Calculator', Icon: Calculator, blurb: 'Numbers you have in your head' },
];
const PROFILE: Section = { href: '/profile', label: 'Profile', Icon: IdentificationCard, blurb: 'Bus, counselling diary' };
const SETTINGS: Section = { href: '/settings', label: 'Settings', Icon: GearSix, blurb: 'Accounts, theme, target' };

/** Four sections keep a slot in the phone dock; the rest live under More. */
const DOCK = MAIN.slice(0, 4);
const MORE = [...MAIN.slice(4), ...RECORDS, PROFILE, SETTINGS];

function isActive(pathname: string, href: string) {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}


const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/* ------------------------------------------------------------------ */
/* Desktop: the sidebar                                                */
/* ------------------------------------------------------------------ */

function SideLink({ s, pathname }: { s: Section; pathname: string }) {
  const active = isActive(pathname, s.href);
  return (
    <Link href={s.href} aria-current={active ? 'page' : undefined} className="side-link press">
      <s.Icon size={19} weight={active ? 'fill' : 'regular'} aria-hidden className={active ? 'text-fg' : 'text-fg-3'} />
      {s.label}
    </Link>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const hasAccount = useStoreData().accounts.length > 0;
  return (
    <aside className="side hidden flex-col px-3 pb-4 pt-5 lg:flex">
      <Link href="/" className="side-logo press mx-2 mb-7 flex shrink-0 items-center gap-2.5 self-start rounded-lg px-1 py-1" aria-label="Attenly home">
        <Logo />
        <span className="wordmark">Attenly</span>
      </Link>
      <nav aria-label="Sections" className="no-bar -mx-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto px-1">
        {MAIN.map((s) => (
          <SideLink key={s.href} s={s} pathname={pathname} />
        ))}
        <div className="side-sep mx-3 my-3 h-px shrink-0 bg-line" aria-hidden />
        {RECORDS.map((s) => (
          <SideLink key={s.href} s={s} pathname={pathname} />
        ))}
        <div className="side-sep mx-3 my-3 h-px shrink-0 bg-line" aria-hidden />
        <SideLink s={PROFILE} pathname={pathname} />
        <SideLink s={SETTINGS} pathname={pathname} />
      </nav>
      <div className="side-foot mt-auto flex shrink-0 flex-col gap-1.5 pt-6">
        {hasAccount && <SyncButton variant="side" />}
        <AccountMenu variant="side" />
      </div>
    </aside>
  );
}
/* ------------------------------------------------------------------ */
/* Phones: the dock                                                    */
/* ------------------------------------------------------------------ */

export function Dock() {
  const pathname = usePathname();
  const [more, setMore] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  const moreActive = MORE.some((s) => isActive(pathname, s.href));

  const place = useCallback((animate: boolean) => {
    const ul = list.current;
    const p = pill.current;
    if (!ul || !p) return;
    const active = ul.querySelector<HTMLElement>('[data-active="true"]');
    if (!active) {
      p.style.opacity = '0';
      return;
    }
    if (!animate) p.style.transition = 'none';
    p.style.opacity = '1';
    p.style.width = `${active.offsetWidth - 8}px`;
    p.style.transform = `translateX(${active.offsetLeft + 4}px)`;
    if (!animate) {
      void p.offsetWidth;
      p.style.transition = '';
    }
  }, []);

  useIso(() => {
    place(placed.current);
    placed.current = true;
  }, [pathname, place]);

  useEffect(() => {
    const ul = list.current;
    if (!ul || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => place(false));
    ro.observe(ul);
    return () => ro.disconnect();
  }, [place]);

  return (
    <>
      <nav className="lg:hidden" aria-label="Sections">
        <div className="dock-fade z-30" aria-hidden />
        <div className="dock z-40">
          <span ref={pill} className="dock-pill" aria-hidden />
          <ul ref={list} className="relative grid h-full grid-cols-5 px-1.5">
            {DOCK.map(({ href, label, short, Icon }) => {
              const active = isActive(pathname, href);
              return (
                <li key={href} className="min-w-0" data-active={active}>
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    aria-label={short ? label : undefined}
                    data-on={active}
                    className="dock-link press"
                  >
                    <Icon size={25} weight="fill" aria-hidden />
                    <span className="max-w-full truncate px-0.5">{short ?? label}</span>
                  </Link>
                </li>
              );
            })}
            <li className="min-w-0" data-active={moreActive}>
              <button
                type="button"
                onClick={() => setMore(true)}
                aria-expanded={more}
                aria-haspopup="dialog"
                data-on={moreActive}
                className="dock-link press"
              >
                <DotsThreeCircle size={25} weight="fill" aria-hidden />
                More
              </button>
            </li>
          </ul>
        </div>
      </nav>
      <Sheet open={more} onClose={() => setMore(false)} title="More">
        <ul className="grid grid-cols-2 gap-2.5">
          {MORE.map(({ href, label, Icon, blurb }) => {
            const active = isActive(pathname, href);
            return (
              <li key={href}>
                <Link
                  href={href}
                  onClick={() => setMore(false)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'press flex h-full flex-col gap-3 rounded-[20px] p-4',
                    active ? 'bg-raised-2 hair' : 'bg-raised hover:bg-raised-2',
                  )}
                >
                  <Icon size={24} weight={active ? 'fill' : 'regular'} aria-hidden className="text-fg" />
                  <span>
                    <span className="block text-[15px] font-semibold">{label}</span>
                    <span className="mt-0.5 block text-[12px] leading-snug text-fg-2">{blurb}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        <p className="mt-5 text-center text-[12px] text-fg-3">
          Unofficial, not affiliated with KL University.{' '}
          <Link href="/privacy" onClick={() => setMore(false)} className="link">
            Privacy
          </Link>
        </p>
      </Sheet>
    </>
  );
}
