'use client';

import { ArrowRight, Check, Minus, X } from '@/components/icons';
import { cn } from '@/components/cn';
import { COMPONENT_LABELS, type Status } from '@/lib/math';
import { clockOf, startOf } from '@/lib/insights';
import type { ClassMark } from '@/lib/forecast';
import type { TimetablePeriod } from '@/lib/erp/parsers';

const DAY_CHOICES: { value: Exclude<ClassMark, 'off'> | 'holiday'; label: string; Icon: typeof Check; on: string }[] = [
  { value: 'present', label: 'All present', Icon: Check, on: 'bg-fg text-black' },
  { value: 'absent', label: 'All absent', Icon: X, on: 'bg-det text-black' },
  { value: 'holiday', label: 'Holiday', Icon: Minus, on: 'bg-raised-2 text-fg shadow-[inset_0_0_0_1px_rgb(var(--ink)/0.14)]' },
];

/** Each class: ✓ present, ✕ absent, – not taken (counted for neither side). */
const CLASS_CHOICES: { value: ClassMark; label: string; Icon: typeof Check; on: string }[] = [
  { value: 'present', label: 'Present', Icon: Check, on: 'bg-fg text-black' },
  { value: 'absent', label: 'Absent', Icon: X, on: 'bg-det text-black' },
  { value: 'off', label: 'Not taken', Icon: Minus, on: 'bg-raised-2 text-fg shadow-[inset_0_0_0_1px_rgb(var(--ink)/0.14)]' },
];

/**
 * One day of the forecast, class by class, the way Plan the day lays a day out: the whole
 * day at once on top, then each class present or absent. Every pick moves the projection
 * at once, here (each course: now → projected) and on the page behind.
 */
export function DayPlan({
  titleId,
  date,
  isToday,
  laterOnly,
  periods,
  holiday,
  markOf,
  onPick,
  onDay,
  course,
  pct,
  endLabel,
  onClose,
}: {
  titleId: string;
  date: Date;
  isToday: boolean;
  /** Today, with some classes already on the ERP or over: only the rest are here. */
  laterOnly: boolean;
  periods: TimetablePeriod[];
  holiday: boolean;
  markOf: (p: TimetablePeriod) => ClassMark;
  onPick: (p: TimetablePeriod, v: ClassMark) => void;
  onDay: (v: ClassMark | 'holiday') => void;
  course: (code: string, title: string) => { name: string; now: number | null; after: number | null; tone: Status | null };
  pct: (v: number) => string;
  endLabel: string;
  /** The panel's own close button (a sheet brings its own). */
  onClose?: () => void;
}) {
  const n = periods.length;
  const count = (v: ClassMark) => periods.filter((p) => markOf(p) === v).length;
  const [here, away, off] = [count('present'), count('absent'), count('off')];
  const dayOn = (v: ClassMark | 'holiday') => n > 0 && (v === 'holiday' ? holiday : (v === 'absent' ? away : here) === n);
  return (
    <div className={cn('@container', onClose ? 'p-4 sm:p-5' : '')}>
      <div className={cn('flex items-start justify-between gap-3', !onClose && 'pr-11')}>
        <div className="min-w-0">
          <h2 id={titleId} className="h2 text-[20px]">
            {date.toLocaleDateString('en-IN', { weekday: 'long' })}{' '}
            <span className="font-sans text-[14px] font-medium tracking-normal text-fg-3">
              {date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
              {isToday ? ' · today' : ''}
            </span>
          </h2>
          <p className="mt-1 text-[13px] text-fg-3 tnum" aria-live="polite">
            {holiday
              ? 'A holiday: counted for neither side.'
              : n === 0
                ? 'No classes left on this day.'
                : here === n
                  ? `Going to ${n === 1 ? 'the one class' : `all ${n} classes`}`
                  : away === n
                    ? `Missing ${n === 1 ? 'the one class' : `all ${n} classes`}`
                    : [here && `${here} present`, away && `${away} absent`, off && `${off} not taken`].filter(Boolean).join(' · ')}
          </p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} className="icon-btn press -mr-1 -mt-1 shrink-0" aria-label="Close">
            <X size={16} weight="bold" />
          </button>
        )}
      </div>

      {n > 0 && (
        <>
          <div className="mt-4 flex gap-1 rounded-[14px] bg-black/40 p-1 hair" role="group" aria-label="The whole day">
            {DAY_CHOICES.map((c, i) => {
              const on = dayOn(c.value);
              return (
                <button
                  key={c.value}
                  type="button"
                  // Keyboard focus lands on the day's first choice, not the close button before it.
                  data-autofocus={i === 0 || undefined}
                  aria-pressed={on}
                  onClick={() => onDay(c.value)}
                  className={cn(
                    'press inline-flex h-10 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] px-2 text-[12.5px] font-semibold sm:h-9',
                    on ? c.on : 'text-fg-2 hover:bg-white/[0.06] hover:text-fg',
                  )}
                >
                  <c.Icon size={13} weight="bold" aria-hidden className="hidden @[340px]:block" />
                  {c.label}
                </button>
              );
            })}
          </div>

          <ol className="mt-3 flex flex-col gap-1.5" aria-label="Classes">
            {periods.map((p, i) => {
              const mark = markOf(p);
              const c = course(p.subjectCode, p.subjectTitle);
              const changed = c.now != null && c.after != null && c.after !== c.now;
              const num = p.period.replace(/\D/g, '');
              return (
                <li
                  // A timetable can list one course twice in a period (batches): the index keeps keys apart.
                  key={`${i}|${p.period}|${p.subjectCode}`}
                  className={cn(
                    'grid grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-[16px] py-2 pl-2 pr-1.5 transition-[background-color,box-shadow,opacity] duration-200',
                    mark === 'off'
                      ? 'opacity-60 hair'
                      : mark === 'absent'
                        ? 'bg-det/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-det)_30%,transparent)]'
                        : 'bg-raised/50 hair',
                  )}
                >
                  <div className="text-center">
                    <span className="figure block text-[17px] leading-none">{num}</span>
                    <span className="clock mt-1 block text-[10.5px] text-fg-3">{clockOf(startOf(p)).split(' ')[0]}</span>
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] font-semibold leading-snug">{c.name}</p>
                    <p className="mt-0.5 flex items-center gap-1 truncate text-[11.5px] text-fg-2 tnum">
                      <span className="truncate">{p.type ? COMPONENT_LABELS[p.type] : 'Class'}</span>
                      {c.now != null && (
                        <>
                          <span aria-hidden>·</span>
                          <span className={changed ? 'text-fg-3' : 'font-semibold'}>{pct(c.now)}%</span>
                          {changed && (
                            <>
                              <ArrowRight size={10} className="shrink-0 text-fg-3" aria-hidden />
                              <span className="sr-only">projected</span>
                              <span data-tone={c.tone ?? 'none'} className="font-semibold text-tone">
                                {pct(c.after!)}%
                              </span>
                            </>
                          )}
                        </>
                      )}
                    </p>
                  </div>
                  <div className="flex gap-0.5 rounded-[12px] bg-black/40 p-0.5 hair" role="group" aria-label={`${c.name}, period ${num}`}>
                    {CLASS_CHOICES.map((o) => {
                      const on = mark === o.value;
                      return (
                        <button
                          key={o.value}
                          type="button"
                          aria-pressed={on}
                          aria-label={o.label}
                          title={o.label}
                          onClick={() => onPick(p, o.value)}
                          className={cn(
                            'press inline-flex h-9 min-w-9 items-center justify-center rounded-[9px] px-2 text-[12px] font-semibold',
                            on ? o.on : 'text-fg-2 hover:bg-white/[0.06] hover:text-fg',
                          )}
                        >
                          <o.Icon size={13} weight="bold" aria-hidden />
                        </button>
                      );
                    })}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}

      <p className="mt-3.5 text-[12px] leading-relaxed text-fg-3 pretty">
        {laterOnly ? 'Only today’s classes still to come; the rest are on the ERP or over. ' : ''}✓ present, ✕ absent, – not taken (counted for neither). Each
        course: now, then where it lands through {endLabel}.
      </p>
    </div>
  );
}
