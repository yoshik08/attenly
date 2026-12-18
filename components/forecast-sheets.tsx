'use client';

/** Forecast's two sheets: Estimate bunk days and the last instruction day picker. */
import { CalendarBlank } from '@/components/icons';
import { Sheet } from '@/components/overlay';
import { TargetStepper } from '@/components/target-stepper';
import { DayNum, MonthCalendar, dayCellClass, dayKey, MONTHS } from '@/components/month-calendar';
import { cn } from '@/components/cn';
import { statusOf } from '@/lib/math';
import type { planBunkDays } from '@/lib/bunk';
import type { ClientSnapshot } from '@/lib/db/snapshots';

type BunkPlan = ReturnType<typeof planBunkDays>;
type SubjectAttendance = ClientSnapshot['attendance'][number];

/**
 * Estimate bunk days: the most whole days to skip until the window's end with every course
 * still at the target picked here (lib/bunk.ts), and where each course would end up.
 */
export function BunkSheet({
  open,
  onClose,
  endLabel,
  noLastDay,
  onSetLastDay,
  goal,
  onGoal,
  bunk,
  subjects,
  titleOf,
  countOn,
  pct,
  onShow,
}: {
  open: boolean;
  onClose: () => void;
  /** Where the window ends, in words ("12 Apr 2027", "the end of April"). */
  endLabel: string;
  /** No last instruction day known: the window is only this month. */
  noLastDay: boolean;
  onSetLastDay: () => void;
  goal: number;
  onGoal: (v: number) => void;
  bunk: BunkPlan | null;
  subjects: SubjectAttendance[];
  titleOf: (code: string) => string;
  /** How many classes a day has (still to come, for today). */
  countOn: (date: Date) => number;
  pct: (v: number) => string;
  /** Marks the plan's days on the calendar. */
  onShow: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Estimate bunk days">
      <p className="text-[14px] text-fg-2 pretty">The most full days you can skip until {endLabel} and still finish every course at or above your target.</p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-raised/60 px-4 py-3 hair">
        <span id="bunk-target-label" className="text-[15px] font-medium">
          Finish every course on at least
        </span>
        <TargetStepper labelledBy="bunk-target-label" value={goal} onChange={onGoal} />
      </div>
      {noLastDay && (
        <p className="mt-3 text-[13px] text-fg-2 pretty">
          Only counts up to {endLabel} for now.{' '}
          <button type="button" className="link" onClick={onSetLastDay}>
            Set the last instruction day
          </button>{' '}
          to cover the whole semester.
        </p>
      )}
      {bunk && (
        <div aria-live="polite" className="mt-5">
          <p className="flex items-baseline gap-2">
            <span className="figure text-[40px] leading-none tnum" data-testid="bunk-count">
              {bunk.skip.length}
            </span>
            <span className="text-[15px] font-semibold">{bunk.skip.length === 1 ? 'day' : 'days'} to skip</span>
            <span className="text-[13px] text-fg-3 tnum">
              of {bunk.classDays} class {bunk.classDays === 1 ? 'day' : 'days'} left
            </span>
          </p>
          {bunk.short.length > 0 && (
            <p data-tone="detained" className="mt-3 rounded-[14px] bg-tone/10 p-3 text-[13px] leading-relaxed text-fg pretty">
              {bunk.short.map(titleOf).join(', ')} can&rsquo;t reach {goal}% even going to every class left, so no day with{' '}
              {bunk.short.length === 1 ? 'it' : 'them'} is on this list.
            </p>
          )}
          {bunk.skip.length === 0 ? (
            <p className="mt-3 text-[13.5px] text-fg-2 pretty">
              {bunk.classDays === 0
                ? 'No classes are left in this window.'
                : bunk.tightest.length > 0
                  ? `Any full day off drops ${bunk.tightest.map(titleOf).join(', ')} under ${goal}%. Try a lower target, or skip single classes on Plan the day.`
                  : `Every day left has a course that needs it to stay at ${goal}%.`}
            </p>
          ) : (
            <>
              <p className="mt-4 text-[13px] font-semibold text-fg-2">Days you can skip</p>
              <ul className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3" aria-label="Days you can skip">
                {bunk.skip.map((k) => {
                  const date = new Date(`${k}T00:00:00`);
                  const n = countOn(date);
                  return (
                    <li key={k} className="rounded-[12px] bg-det/12 px-3 py-2">
                      <span className="block text-[13.5px] font-semibold">
                        {date.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}
                      </span>
                      <span className="block text-[12px] text-fg-3 tnum">
                        {n} {n === 1 ? 'class' : 'classes'}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {bunk.attend.length > 0 && (
                <>
                  <p className="mt-5 text-[13px] font-semibold text-fg-2">Days you need to go</p>
                  <p className="mt-0.5 text-[12.5px] text-fg-3 pretty">Skip one of these as well and a course drops below {goal}%.</p>
                  <ul className="mt-2 flex flex-col gap-1.5" aria-label="Days you need to go" data-testid="bunk-attend">
                    {bunk.attend.map(({ key, need }) => {
                      const date = new Date(`${key}T00:00:00`);
                      const n = countOn(date);
                      const names = need.map(titleOf);
                      return (
                        <li key={key} className="flex items-baseline gap-3 rounded-[12px] bg-raised/60 px-3 py-2 hair">
                          <span className="w-[92px] shrink-0 text-[13.5px] font-semibold">
                            {date.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}
                          </span>
                          <span className="shrink-0 text-[12px] text-fg-3 tnum">
                            {n} {n === 1 ? 'class' : 'classes'}
                          </span>
                          {names.length > 0 && (
                            <span className="min-w-0 truncate text-[12px] text-fg-2" title={names.join(', ')}>
                              for {names.slice(0, 2).join(', ')}
                              {names.length > 2 ? ` +${names.length - 2}` : ''}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
              <p className="mt-5 text-[13px] font-semibold text-fg-2">Where each course ends up</p>
              <ul className="mt-2 flex flex-col gap-1">
                {subjects.map((s) => {
                  const after = bunk.final[s.code];
                  return (
                    <li key={s.code} className="flex items-baseline justify-between gap-3 text-[13px]">
                      <span className="min-w-0 truncate text-fg-2">{titleOf(s.code)}</span>
                      <span data-tone={statusOf(after) ?? 'none'} className="shrink-0 font-semibold text-tone tnum">
                        {after == null ? '—' : `${pct(after)}%`}
                        {bunk.best[s.code] != null && bunk.best[s.code] !== after && (
                          <span className="ml-1.5 font-normal text-fg-3">(going to all: {pct(bunk.best[s.code]!)}%)</span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}
      <p className="mt-4 text-[12px] leading-relaxed text-fg-3 pretty">
        Assumes every timetabled class happens and you go to all the others. Holidays are left out.
      </p>
      <div className="mt-5 flex items-center justify-between gap-3 hair-t pt-4">
        <button type="button" className="btn btn-secondary btn-sm press" onClick={onClose}>
          Close
        </button>
        <button type="button" className="btn btn-primary btn-sm press" disabled={!bunk || bunk.skip.length === 0} onClick={onShow}>
          <CalendarBlank size={16} aria-hidden /> Show on the calendar
        </button>
      </div>
    </Sheet>
  );
}

/** Picks the last instruction day on a calendar, or goes back to the estimate or month end. */
export function LastDaySheet({
  open,
  onClose,
  estimate,
  fmtDay,
  month,
  onMonthChange,
  saved,
  today,
  startOfToday,
  onPick,
  error,
  onClear,
}: {
  open: boolean;
  onClose: () => void;
  /** A trimester's estimated last day (lib/program.ts), if there is one. */
  estimate: { day: string; over: boolean } | null | undefined;
  fmtDay: (key: string) => string;
  month: Date;
  onMonthChange: (m: Date) => void;
  /** The day saved now (YYYY-MM-DD), or null. */
  saved: string | null;
  today: Date;
  startOfToday: Date;
  onPick: (key: string) => Promise<void>;
  error: string | null;
  onClear: () => Promise<void>;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Last instruction day">
      <p className="text-[14px] text-fg-2 pretty">
        The last day attendance is taken. The forecast stops here instead of running to the end of the month.
        {estimate && !estimate.over ? ` Attenly estimates ${fmtDay(estimate.day)} for this trimester.` : ''}
      </p>
      <MonthCalendar
        className="mt-5"
        month={month}
        onMonthChange={onMonthChange}
        label="Pick the last instruction day"
        renderDay={(date) => {
          const key = dayKey(date);
          const picked = key === saved;
          const isToday = key === dayKey(today);
          const gone = date < startOfToday;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={picked}
              aria-label={`${date.getDate()} ${MONTHS[date.getMonth()]}${gone ? ', already passed' : ''}`}
              disabled={gone}
              onClick={() => void onPick(key)}
              className={cn(
                dayCellClass,
                picked ? 'bg-fg text-black' : 'text-fg hover:bg-raised',
                !picked && gone && 'text-fg-3 opacity-50',
                isToday && !picked && 'shadow-[inset_0_0_0_2px_var(--color-fg)]',
              )}
            >
              <DayNum day={date.getDate()} />
            </button>
          );
        }}
      />
      {error && (
        <p role="alert" className="mt-3 text-[13px] text-det">
          {error}
        </p>
      )}
      <div className="mt-5 flex items-center justify-between gap-3 hair-t pt-4">
        <button type="button" className="btn btn-ghost btn-sm press" onClick={() => void onClear()}>
          {estimate && !estimate.over ? 'Use the estimate' : 'Use month end'}
        </button>
        <button type="button" className="btn btn-secondary btn-sm press" onClick={onClose}>
          Close
        </button>
      </div>
    </Sheet>
  );
}
