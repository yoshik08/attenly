'use client';

/** The sections of the app: the desktop sidebar and the phone dock with its More sheet. */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ComponentType, type CSSProperties, useState } from 'react';
import {
  AttendanceIcon,
  BookletsIcon,
  CalculatorIcon,
  CGPAIcon,
  CircularsIcon,
  CoursesIcon,
  FeedbackIcon,
  ForecastIcon,
  HistoryIcon,
  HolidaysIcon,
  MarksIcon,
  MoreIcon,
  PaymentsIcon,
  PlanIcon,
  ProfileIcon,
  SettingsIcon,
  TimetableIcon,
  type NavIconProps,
} from './nav-icons';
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
  Icon: ComponentType<NavIconProps>;
  /** One line for the phone's More sheet. */
  blurb?: string;
}

const MAIN: Section[] = [
  { href: '/', label: 'Attendance', Icon: AttendanceIcon },
  { href: '/timetable', label: 'Timetable', Icon: TimetableIcon },
  { href: '/plan', label: 'Plan the day', short: 'Plan', Icon: PlanIcon },
  { href: '/forecast', label: 'Forecast', Icon: ForecastIcon },
  { href: '/holidays', label: 'Holidays', Icon: HolidaysIcon, blurb: 'Days off, left out of the forecast' },
  { href: '/history', label: 'History', Icon: HistoryIcon, blurb: 'Every class, day by day' },
];
const RECORDS: Section[] = [
  { href: '/marks', label: 'Marks', Icon: MarksIcon, blurb: 'Internals and exam rooms' },
  { href: '/booklets', label: 'Booklets', Icon: BookletsIcon, blurb: 'Scanned answer scripts' },
  { href: '/courses', label: 'Courses', Icon: CoursesIcon, blurb: 'Faculty and sections by term' },
  { href: '/cgpa', label: 'CGPA', Icon: CGPAIcon, blurb: 'Grades and SGPA by semester' },
  { href: '/payments', label: 'Payments', Icon: PaymentsIcon, blurb: 'Semester fees and receipts' },
  { href: '/circulars', label: 'Circulars', Icon: CircularsIcon, blurb: 'From the registrar' },
  { href: '/feedback', label: 'Feedback', Icon: FeedbackIcon, blurb: 'File every faculty form at once' },
  { href: '/calculator', label: 'Calculator', Icon: CalculatorIcon, blurb: 'Numbers you have in your head' },
];
const PROFILE: Section = { href: '/profile', label: 'Profile', Icon: ProfileIcon, blurb: 'Bus, counselling diary' };
const SETTINGS: Section = { href: '/settings', label: 'Settings', Icon: SettingsIcon, blurb: 'Accounts, theme, target' };

/** Four sections keep a slot in the phone dock; the rest live under More. */
const DOCK = MAIN.slice(0, 4);
const MORE = [...MAIN.slice(4), ...RECORDS, PROFILE, SETTINGS];

function isActive(pathname: string, href: string) {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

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
      <nav aria-label="Sections" className="-mx-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto px-1">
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
  const moreActive = MORE.some((s) => isActive(pathname, s.href));
  const selected = moreActive ? DOCK.length : DOCK.findIndex((s) => isActive(pathname, s.href));

  return (
    <>
      <nav className="lg:hidden" aria-label="Sections">
        <div className="dock z-40" style={{ '--dock-columns': DOCK.length + 1 } as CSSProperties}>
          {selected >= 0 && <span className="dock-pill" aria-hidden style={{ transform: `translateX(${selected * 100}%)` }} />}
          <ul className="relative grid h-full">
            {DOCK.map(({ href, label, short, Icon }, index) => {
              const active = selected === index;
              return (
                <li key={href} className="min-w-0" data-active={active}>
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    aria-label={short ? label : undefined}
                    data-on={active}
                    className="dock-link press"
                  >
                    <Icon size={28} weight="fill" aria-hidden />
                    <span className="max-w-full truncate">{short ?? label}</span>
                  </Link>
                </li>
              );
            })}
            <li className="min-w-0" data-active={moreActive}>
              <button type="button" onClick={() => setMore(true)} aria-expanded={more} aria-haspopup="dialog" data-on={moreActive} className="dock-link press">
                <MoreIcon size={28} weight="fill" aria-hidden />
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
                  className={cn('press flex h-full flex-col gap-3 rounded-[20px] p-4', active ? 'bg-raised-2 hair' : 'bg-raised hover:bg-raised-2')}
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
