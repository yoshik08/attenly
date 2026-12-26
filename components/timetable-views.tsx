'use client';

/** The timetable screen's views: the course legend, the desktop week grid, and the phone's week map and day agenda. */
import Link from 'next/link';
import { Fragment, useEffect, useRef, type CSSProperties } from 'react';
import { CalendarX } from '@/components/icons';
import { dayOf, holidayOn, roomOn, type Holiday, type RoomChange } from '@/lib/prefs';
import { FULL_DAY, WEEK_ORDER } from '@/components/day-strip';
import { cn } from '@/components/cn';
import { COMPONENT_LABELS, type ComponentKey, type Status } from '@/lib/math';
import { clockOf, periodOrder, startOf } from '@/lib/insights';
import type { TimetableDay, TimetablePeriod } from '@/lib/erp/parsers';
import type { Block, Row } from '@/lib/timetable-week';

const slotId = (day: string, p: TimetablePeriod) => `slot-${day}-${p.period}`;
const typeLabel = (t: ComponentKey | null) => (t ? COMPONENT_LABELS[t] : 'Class');
const range = (b: { from: number; to: number }) => (b.to > b.from ? `${b.from}–${b.to}` : `${b.from}`);

/**
 * This week's dates, Monday first. On a Sunday, the week ahead, unless the timetable teaches on
 * Sundays (`sundays`): today is then the last day of the week shown, with its own date.
 */
export function weekDates(now: Date, sundays = false): Map<string, Date> {
  const back = now.getDay() === 0 && !sundays ? -1 : (now.getDay() + 6) % 7;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
  return new Map(WEEK_ORDER.map((d, i) => [d, new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)]));
}

export interface Course {
  code: string;
  title: string;
  hue: number;
  pct: number | null;
  /** pct as printed: one or two decimals under Settings → Exact percentages. */
  pctText: string;
  status: Status | null;
  budget: string | null;
  perWeek: number;
}

/* ------------------------------------------------------------------ */
/* Legend: every course once, with its figure                          */
/* ------------------------------------------------------------------ */

export function Legend({
  courses,
  lit,
  pinned,
  onHover,
  onPin,
}: {
  courses: Course[];
  lit: string | null;
  pinned: string | null;
  onHover: (c: string | null) => void;
  onPin: (c: string) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  // One line at every width (the week below gets the height); a mouse wheel scrolls it sideways.
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    // The far edge fades only while there are more courses past it.
    const mark = () => {
      const more = el.scrollLeft < el.scrollWidth - el.clientWidth - 1;
      if (more) el.dataset.more = '';
      else delete el.dataset.more;
    };
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0) return;
      const next = Math.min(max, Math.max(0, el.scrollLeft + e.deltaY));
      if (next === el.scrollLeft) return;
      e.preventDefault();
      el.scrollLeft = next;
    };
    mark();
    const ro = new ResizeObserver(mark);
    ro.observe(el);
    el.addEventListener('scroll', mark, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', mark);
      el.removeEventListener('wheel', onWheel);
    };
  }, []);
  return (
    <section aria-label="Courses this week" className="mt-6 lg:mt-3">
      <ul ref={list} className="tt-legend -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
        {courses.map((c) => {
          const on = lit === c.code;
          return (
            <li key={c.code} className="shrink-0">
              <button
                type="button"
                aria-pressed={pinned === c.code}
                data-on={on || undefined}
                onMouseEnter={() => onHover(c.code)}
                onMouseLeave={() => onHover(null)}
                onFocus={() => onHover(c.code)}
                onBlur={() => onHover(null)}
                onClick={() => onPin(c.code)}
                title="Light it up across the week; click to keep it lit"
                style={{ '--h': c.hue } as CSSProperties}
                className={cn(
                  'tt-row press flex items-center gap-2.5 rounded-[14px] bg-surface py-2 pl-3 pr-3.5 text-left hair hover:bg-raised',
                  pinned === c.code && '!bg-raised-2 !shadow-[inset_0_0_0_1.5px_rgb(var(--ink)/0.45)]',
                )}
              >
                <span className="hue-dot h-2.5 w-2.5 shrink-0 rounded-full" aria-hidden />
                <span className="max-w-[150px] truncate text-[13px] font-semibold sm:max-w-[210px]">{c.title}</span>
                {c.pct != null && (
                  <span data-tone={c.status ?? 'none'} className="text-[13px] font-bold text-tone tnum">
                    {c.pctText}%
                  </span>
                )}
                {c.budget && <span className="whitespace-nowrap text-[11.5px] text-fg-3">{c.budget}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Desktop: the week as a calendar                                     */
/* ------------------------------------------------------------------ */

export function WeekGrid({
  days,
  rows,
  blocksByDay,
  byCode,
  dates,
  today,
  lit,
  liveOf,
  holidays,
  roomChanges,
}: {
  days: string[];
  rows: Row[];
  blocksByDay: Map<string, Block[]>;
  byCode: Map<string, Course>;
  dates: Map<string, Date>;
  today: string;
  lit: string | null;
  liveOf: (day: string, b: Block) => boolean;
  holidays: Holiday[];
  roomChanges: RoomChange[];
}) {
  const lineOf = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r.kind === 'period') lineOf.set(r.n, i + 2);
  });
  // Period rows share the height the window leaves; below 48px each the page scrolls instead.
  const template = ['auto', ...rows.map((r) => (r.kind === 'gap' ? '10px' : 'minmax(48px, 1fr)'))].join(' ');
  const todayCol = days.indexOf(today);
  const todayDate = dates.get(today);

  return (
    <section aria-label="Weekly timetable" className="mt-1.5 flex flex-col pb-1.5">
      <div
        className="relative grid flex-1 gap-x-2 gap-y-1.5"
        style={{ gridTemplateColumns: `48px repeat(${days.length}, minmax(0, 1fr))`, gridTemplateRows: template }}
      >
        {todayCol >= 0 && (
          <div
            aria-hidden
            className="-mx-1.5 -mb-1.5 rounded-[22px] bg-white/[0.035] shadow-[inset_0_0_0_1px_rgb(var(--ink)/0.06)]"
            style={{ gridColumn: todayCol + 2, gridRow: '1 / -1' }}
          />
        )}

        {days.map((d, i) => {
          const dt = dates.get(d)!;
          const isToday = d === today;
          const past = !!todayDate && dt < todayDate && !isToday;
          const off = holidayOn(holidays, dayOf(dt));
          return (
            <div key={d} className="flex min-w-0 flex-wrap items-baseline gap-x-2 px-1.5 pb-0.5 pt-1" style={{ gridColumn: i + 2, gridRow: 1 }}>
              <span className={cn('figure text-[21px]', past ? 'text-fg-3' : 'text-fg')}>{dt.getDate()}</span>
              <span className={cn('text-[13.5px] font-semibold', isToday ? 'text-fg' : past ? 'text-fg-3' : 'text-fg-2')}>
                <span className="min-[1180px]:hidden">{d}</span>
                <span className="hidden min-[1180px]:inline">{FULL_DAY[d]}</span>
              </span>
              {off && (
                <span
                  className="hatch mt-1 inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-semibold text-fg-2 hair"
                  title={off.name || 'Holiday'}
                >
                  <CalendarX size={11} aria-hidden className="shrink-0" />
                  <span className="truncate">{off.name || 'Holiday'}</span>
                </span>
              )}
              {isToday && (
                <>
                  <span className="sr-only">, today</span>
                  <span aria-hidden className="ml-auto h-1.5 w-1.5 self-center rounded-full bg-accent shadow-[0_0_8px_var(--color-accent)]" />
                </>
              )}
            </div>
          );
        })}

        {rows.map((r, i) =>
          r.kind === 'period' ? (
            <div key={`h${r.n}`} className="flex flex-col items-end pr-1 pt-1.5" style={{ gridColumn: 1, gridRow: i + 2 }}>
              <span className="figure text-[16px] text-fg-2">{r.n}</span>
              {startOf(r.sample) && <span className="clock mt-0.5 whitespace-nowrap text-[11.5px] text-fg-3">{clockOf(startOf(r.sample))}</span>}
            </div>
          ) : (
            <div key={`g${r.after}`} aria-hidden className="flex items-center" style={{ gridColumn: '2 / -1', gridRow: i + 2 }}>
              <span className="h-px flex-1 bg-[repeating-linear-gradient(90deg,rgb(var(--ink)/0.12)_0_4px,transparent_4px_9px)]" />
            </div>
          ),
        )}

        {days.flatMap((d, col) => {
          return (blocksByDay.get(d) ?? []).map((b) => {
            const c = byCode.get(b.code);
            const start = lineOf.get(b.from) ?? 2;
            const end = lineOf.get(b.to) ?? start;
            const dk = dayOf(dates.get(d)!);
            const off = holidayOn(holidays, dk) != null;
            const live = !off && liveOf(d, b);
            const where = roomOn(roomChanges, b.room);
            return (
              <Link
                key={`${d}-${b.from}`}
                id={slotId(d, b.periods[0])}
                data-slots={b.periods.map((p) => slotId(d, p)).join(' ')}
                data-on={lit === b.code || undefined}
                href={`/#course-${b.code}`}
                title={c?.title}
                className={cn(
                  'tt-block hue-block press z-10 flex min-w-0 flex-col rounded-[14px] px-2.5 py-1.5',
                  live && '!shadow-[inset_0_0_0_2px_rgb(var(--ink)/0.85)]',
                  off && 'opacity-75 grayscale',
                )}
                style={{ gridColumn: col + 2, gridRow: `${start} / ${end + 1}`, '--h': c?.hue ?? 260 } as CSSProperties}
              >
                <span className="sr-only">
                  {FULL_DAY[d]}, period {range(b)}:{' '}
                </span>
                <span className="tt-title hue-ink text-[13px] font-semibold leading-[17px]">{c?.title ?? b.code}</span>
                <span className="hue-meta mt-0.5 truncate text-[12px] leading-4">
                  {live && (
                    <span className="mr-1.5 inline-block rounded-full bg-fg px-1.5 align-[1px] text-[10px] font-bold leading-[15px] text-black">Now</span>
                  )}
                  {typeLabel(b.type)}
                  {where.room ? (
                    <>
                      {' · '}
                      <span className={where.moved ? 'moved' : undefined}>{where.room}</span>
                      {where.moved && <span className="sr-only"> (room changed)</span>}
                    </>
                  ) : null}
                  {off && <span className="sr-only">, holiday</span>}
                </span>
                {b.to > b.from && <span className="tt-foot hue-meta mt-auto pt-1 text-[11px] font-semibold opacity-75">{b.to - b.from + 1} periods</span>}
              </Link>
            );
          });
        })}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Phones: the week's pattern as the day picker                        */
/* ------------------------------------------------------------------ */

export function WeekMap({
  days,
  value,
  onChange,
  rows,
  timetable,
  hues,
  dates,
  today,
  lit,
  holidays,
}: {
  days: string[];
  value: string;
  onChange: (d: string) => void;
  rows: Row[];
  timetable: TimetableDay[];
  hues: Map<string, number>;
  dates: Map<string, Date>;
  today: string;
  lit: string | null;
  holidays: Holiday[];
}) {
  const bar = useRef<HTMLDivElement>(null);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const i = days.indexOf(value);
    const j = (i + (e.key === 'ArrowRight' ? 1 : -1) + days.length) % days.length;
    onChange(days[j]);
    bar.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[j]?.focus();
  };
  return (
    <div
      ref={bar}
      role="tablist"
      aria-label="Day"
      onKeyDown={onKey}
      className="mt-5 grid gap-1.5"
      style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
    >
      {days.map((d) => {
        const selected = d === value;
        const periods = timetable.find((t) => t.day === d)?.periods ?? [];
        const dt = dates.get(d);
        const off = dt ? holidayOn(holidays, dayOf(dt)) : null;
        return (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            title={off ? `${FULL_DAY[d]}: ${off.name || 'holiday'}` : FULL_DAY[d]}
            onClick={() => onChange(d)}
            className={cn(
              'press flex min-w-0 flex-col items-center rounded-[16px] px-1 pb-2 pt-2',
              selected ? 'bg-raised-2 shadow-[inset_0_0_0_1.5px_var(--color-fg)]' : off ? 'hatch hair' : 'bg-surface hair',
            )}
          >
            <span className={cn('text-[11px] font-semibold', d === today ? 'text-accent' : 'text-fg-2')}>{d}</span>
            <span className="figure mt-0.5 text-[18px]">{dates.get(d)?.getDate()}</span>
            {off && <span className="sr-only">, holiday</span>}
            <span aria-hidden className={cn('mt-2 flex w-full flex-col gap-[3px] px-1', off && 'opacity-30')}>
              {rows.map((r) => {
                if (r.kind === 'gap') return <span key={`g${r.after}`} className="h-[3px]" />;
                const p = periods.find((x) => periodOrder(x) === r.n);
                if (!p) return <span key={r.n} className="h-[6px] rounded-[2px] bg-white/[0.05]" />;
                return (
                  <span
                    key={r.n}
                    data-on={lit === p.subjectCode || undefined}
                    className="hue-cell h-[6px] rounded-[2px]"
                    style={{ '--h': hues.get(p.subjectCode) ?? 260 } as CSSProperties}
                  />
                );
              })}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function DayAgenda({
  day,
  date,
  isToday,
  blocks,
  byCode,
  lit,
  liveOf,
  holiday,
  roomChanges,
}: {
  day: string;
  date: Date;
  isToday: boolean;
  blocks: Block[];
  byCode: Map<string, Course>;
  lit: string | null;
  liveOf: (b: Block) => boolean;
  holiday: Holiday | null;
  roomChanges: RoomChange[];
}) {
  const nowIdx = holiday ? -1 : blocks.findIndex(liveOf);
  return (
    <>
      <h2 className="h2 mt-7">
        {FULL_DAY[day]}{' '}
        <span className="font-sans text-[15px] font-medium tracking-normal text-fg-3">
          {date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
          {isToday ? ' · today' : ''}
        </span>
      </h2>
      {holiday && (
        <p className="hatch mt-3 flex items-center gap-2 rounded-[14px] px-3.5 py-2.5 text-[13.5px] font-medium text-fg-2 hair">
          <CalendarX size={16} aria-hidden className="shrink-0" />
          Holiday{holiday.name ? `: ${holiday.name}` : ''}. These classes are not expected.
        </p>
      )}
      <ol className={cn('relative mt-3', holiday && 'grayscale')}>
        <span aria-hidden className="absolute bottom-4 left-[21px] top-4 w-px bg-gradient-to-b from-white/[0.14] via-white/[0.08] to-transparent" />
        {blocks.map((b, i) => {
          const c = byCode.get(b.code);
          const prev = blocks[i - 1];
          const free = prev && b.from > prev.to + 1 ? { from: prev.to + 1, to: b.from - 1 } : null;
          const live = i === nowIdx;
          const start = startOf(b.periods[0]);
          const where = roomOn(roomChanges, b.room);
          return (
            <Fragment key={`${b.from}-${b.code}`}>
              {free && (
                <li aria-hidden className="relative flex items-center gap-3 py-2 pl-[56px] text-[12px] text-fg-3">
                  Free · period{free.to > free.from ? 's' : ''} {range(free)}
                </li>
              )}
              <li
                id={slotId(day, b.periods[0])}
                data-slots={b.periods.map((p) => slotId(day, p)).join(' ')}
                className="relative flex scroll-mt-28 gap-3 py-1.5"
              >
                <span className="relative z-10 flex w-[44px] shrink-0 flex-col items-center pt-3.5">
                  <span className={cn('figure rounded-full bg-black px-1 text-[16px] leading-none', live ? 'text-fg' : 'text-fg-2')}>{range(b)}</span>
                  {start && <span className="clock mt-1.5 bg-black text-[11px] text-fg-3">{clockOf(start).split(' ')[0]}</span>}
                </span>
                <Link
                  href={`/#course-${b.code}`}
                  data-on={lit === b.code || undefined}
                  className={cn(
                    'hue-block press flex min-w-0 flex-1 items-start justify-between gap-3 rounded-[18px] p-4',
                    live && '!shadow-[inset_0_0_0_2px_rgb(var(--ink)/0.85)]',
                  )}
                  style={{ '--h': c?.hue ?? 260 } as CSSProperties}
                >
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="hue-ink text-[15.5px] font-semibold leading-snug">{c?.title ?? b.code}</span>
                    </span>
                    <span className="hue-meta mt-1 block text-[13px]">
                      {live && <span className="mr-1.5 inline-block rounded-full bg-fg px-2 align-[1px] text-[10.5px] font-bold leading-[17px] text-black">Now</span>}
                      {typeLabel(b.type)}
                      {where.room ? (
                        <>
                          {' · '}
                          <span className={where.moved ? 'moved' : undefined}>{where.room}</span>
                          {where.moved && <span className="sr-only"> (room changed)</span>}
                        </>
                      ) : null}
                      {b.to > b.from ? ` · ${b.to - b.from + 1} periods` : ''}
                    </span>
                  </span>
                  {c?.pct != null && (
                    <span className="shrink-0 text-right">
                      <span data-tone={c.status ?? 'none'} className="figure block text-[19px] text-tone">
                        {c.pctText}%
                      </span>
                      {c.budget && <span className="hue-meta mt-1 block text-[11px]">{c.budget}</span>}
                    </span>
                  )}
                </Link>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </>
  );
}
