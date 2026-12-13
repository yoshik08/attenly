'use client';

import { useCallback, useMemo, useState } from 'react';
import { ArrowCounterClockwise, ArrowRight, CalendarBlank, CalendarMinus, CalendarX, Target } from '@phosphor-icons/react';
import { useStore } from '@/components/store';
import { DataGate } from '@/components/states';
import Link from 'next/link';
import { Ring } from '@/components/ring';
import { Sheet } from '@/components/overlay';
import { Band } from '@/components/course';
import { Footnote, Notice, PageHeader } from '@/components/page';
import { DayMarks, DayNum, MonthCalendar, dayCellClass, dayKey, MONTHS } from '@/components/month-calendar';
import { cn } from '@/components/cn';
import { courseTcbr, emptyPlan, sandboxExact, sandboxPct, statusOf, type ComponentKey, type SandboxPlan } from '@/lib/math';
import { planBunkDays } from '@/lib/bunk';
import { TargetStepper } from '@/components/target-stepper';
import { aheadToday, localDayKey, markedOn, recordedOn, slotKeyOf, summarize, WEEK, type CourseSummary } from '@/lib/insights';
import { useNow } from '@/lib/time';
import { holidayOn, type Holiday } from '@/lib/prefs';
import { instructionEnd, lastTeachingWeekday, programName, teachingWeekdays } from '@/lib/program';

type DayMark = 'absent' | 'holiday';

export default function ForecastPage() {
  return (
    <DataGate title="Forecast">
      <Forecast />
    </DataGate>
  );
}

function Forecast() {
  const { snapshot, settings, lastInstructionDay, setLastInstructionDay, holidays, timetable } = useStore();
  const now = useNow(60_000);
  const today = useMemo(() => new Date(now), [now]);
  const subjects = useMemo(() => snapshot?.attendance ?? [], [snapshot]);
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [marks, setMarks] = useState<Record<string, DayMark>>({});
  const [picking, setPicking] = useState(false);
  const [pickerMonth, setPickerMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [pickError, setPickError] = useState<string | null>(null);
  /** Estimate bunk days: open, and the attendance to finish on (the app's target to start with). */
  const [bunkOpen, setBunkOpen] = useState(false);
  const [bunkTarget, setBunkTarget] = useState<number | null>(null);
  /**
   * Without a last instruction day the window ends with the month shown. Days a bunk plan
   * marked stay inside it even when the calendar is moved back to show the first of them.
   */
  const [horizon, setHorizon] = useState<Date | null>(null);
  const byCode = useMemo(() => {
    const m = new Map<string, CourseSummary>();
    for (const s of subjects) m.set(s.code, summarize(s, settings));
    return m;
  }, [subjects, settings]);
  const startOfToday = useMemo(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()), [today]);
  /**
   * Today's periods the registers already hold are in the counts, so the window leaves them
   * out; so does a period of today that is already over (its attendance is on its way).
   */
  const todayKey = localDayKey(today);
  const recordedToday = useMemo(() => recordedOn(snapshot?.classes, todayKey), [snapshot, todayKey]);
  const markedToday = useMemo(() => markedOn(snapshot?.classes, today), [snapshot, today]);
  const nowMin = today.getHours() * 60 + today.getMinutes();
  /** The periods of one date that are still to come: all of them, except today's already recorded or over. */
  const periodsOn = useCallback(
    (date: Date) => {
      const periods = timetable.find((t) => t.day === WEEK[date.getDay()])?.periods ?? [];
      return dayKey(date) === todayKey
        ? periods.filter((p) => !recordedToday.has(slotKeyOf(p.subjectCode, p.period)) && aheadToday(p, nowMin, markedToday))
        : periods;
    },
    [timetable, todayKey, recordedToday, markedToday, nowMin],
  );
  /** Sundays are holidays, unless the timetable has classes on them. */
  const sundayOff = useMemo(() => !timetable.some((t) => t.day === 'Sun' && t.periods.length > 0), [timetable]);

  /**
   * The last instruction day in use: the one picked here while it is ahead, else a
   * trimester student's estimate from their teaching weeks (lib/program.ts), else none.
   */
  const program = snapshot?.program ?? null;
  const end = useMemo(
    () =>
      instructionEnd({
        saved: lastInstructionDay,
        program,
        classDates: snapshot?.classes?.map((c) => c.date),
        today: todayKey,
        holidays,
        lastWeekday: lastTeachingWeekday(timetable),
        weekdays: teachingWeekdays(timetable),
      }),
    [lastInstructionDay, program, snapshot, todayKey, holidays, timetable],
  );
  const lastDay = end.day;

  /**
   * The projection window ends on the last instruction day when one is known, and
   * on the shown month's end otherwise (never before this month's end).
   */
  const windowEnd = useMemo(() => {
    if (lastDay) return new Date(`${lastDay}T00:00:00`);
    const shown = new Date(month.getFullYear(), month.getMonth() + 1, 0);
    const thisMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    const end = shown < thisMonth ? thisMonth : shown;
    return horizon && horizon > end ? horizon : end;
  }, [lastDay, month, today, horizon]);

  /**
   * Every day the projection covers: today through the window's end. Sundays and the
   * holidays saved on the Holidays tab are fixed holidays; any other day can be marked.
   */
  const days = useMemo(() => {
    const out: { date: Date; key: string; state: DayMark | 'present'; sunday: boolean; saved: Holiday | null; fixed: boolean }[] = [];
    if (Number.isNaN(windowEnd.getTime())) return out;
    for (let d = new Date(startOfToday); d <= windowEnd; d.setDate(d.getDate() + 1)) {
      const date = new Date(d);
      const key = dayKey(date);
      const sunday = date.getDay() === 0 && sundayOff;
      const saved = holidayOn(holidays, key);
      const fixed = sunday || !!saved;
      out.push({ date, key, sunday, saved, fixed, state: fixed ? 'holiday' : (marks[key] ?? 'present') });
    }
    return out;
  }, [startOfToday, windowEnd, marks, holidays, sundayOff]);
  /** Saved holidays inside the window, for the line under the calendar. */
  const savedInWindow = useMemo(() => {
    const seen = new Map<string, Holiday>();
    for (const d of days) if (d.saved) seen.set(d.saved.id, d.saved);
    return [...seen.values()];
  }, [days]);

  /**
   * What the window would do to each course: a present day adds an attended
   * class per scheduled period, an absent day a missed one, and a holiday (or
   * Sunday) counts for neither.
   */
  const plans = useMemo(() => {
    const m = new Map<string, SandboxPlan>();
    for (const day of days) {
      if (day.state === 'holiday') continue;
      for (const p of periodsOn(day.date)) {
        const plan = m.get(p.subjectCode) ?? emptyPlan();
        const k: ComponentKey = p.type ?? 'L';
        if (day.state === 'present') plan[k].attend += 1;
        else plan[k].skip += 1;
        m.set(p.subjectCode, plan);
      }
    }
    return m;
  }, [days, periodsOn]);

  /**
   * The most whole days to skip through the window with every course still at the target
   * picked in the sheet (lib/bunk.ts). Days marked holiday here stay out; days marked
   * absent are planned afresh.
   */
  const goal = bunkTarget ?? settings.target;
  const bunk = useMemo(() => {
    if (!bunkOpen) return null;
    const input = days
      .filter((d) => d.state !== 'holiday')
      .map((d) => ({ key: d.key, periods: periodsOn(d.date).map((p) => ({ code: p.subjectCode, type: (p.type ?? 'L') as ComponentKey })) }))
      .filter((d) => d.periods.length > 0);
    return planBunkDays({ subjects, weights: settings.weights, tcbrOf: (code) => courseTcbr(code, settings.tcbr), target: goal, days: input });
  }, [bunkOpen, days, periodsOn, subjects, settings.weights, settings.tcbr, goal]);
  const showBunk = () => {
    if (!bunk) return;
    setMarks((m) => {
      const next: Record<string, DayMark> = {};
      for (const [k, v] of Object.entries(m)) if (v === 'holiday') next[k] = v;
      for (const k of bunk.skip) next[k] = 'absent';
      return next;
    });
    if (bunk.skip[0]) {
      // The window the plan was made for stays, wherever the calendar goes to show its first day.
      if (!lastDay) setHorizon(windowEnd);
      const first = new Date(`${bunk.skip[0]}T00:00:00`);
      setMonth(new Date(first.getFullYear(), first.getMonth(), 1));
    }
    setBunkOpen(false);
  };

  const projectedOf = (code: string): number | null => {
    const subj = subjects.find((s) => s.code === code);
    const summary = byCode.get(code);
    if (!subj || !summary) return null;
    const plan = plans.get(code);
    if (!plan) return summary.pct;
    return sandboxPct(subj, settings.weights, plan, courseTcbr(code, settings.tcbr));
  };
  // Settings → Exact percentages: the rings and the change read to two decimals; bands still use projectedOf.
  const ex = settings.exactPct;
  const projectedShown = (code: string): number | null => {
    const subj = subjects.find((s) => s.code === code);
    const summary = byCode.get(code);
    if (!subj || !summary) return null;
    const plan = plans.get(code);
    if (!plan) return summary.exact;
    return sandboxExact(subj, settings.weights, plan, courseTcbr(code, settings.tcbr));
  };

  const cycle = (key: string, fixed: boolean) => {
    if (fixed) return;
    setMarks((m) => {
      const next = { ...m };
      if (!next[key]) next[key] = 'absent';
      else if (next[key] === 'absent') next[key] = 'holiday';
      else delete next[key];
      return next;
    });
  };
  /** Mark every day of the window at once. */
  const markAll = (state: DayMark) =>
    setMarks((m) => {
      const next = { ...m };
      for (const day of days) if (!day.fixed) next[day.key] = state;
      return next;
    });
  /** A day can be marked only inside the window: attendance stops at its end. */
  const inWindow = (date: Date) => date >= startOfToday && date <= windowEnd;

  const pickDay = async (key: string) => {
    setPickError(null);
    // A day already behind ends nothing: the forecast would go on ignoring it.
    if (key < todayKey) {
      setPickError('Pick today or a day after it.');
      return;
    }
    const res = await setLastInstructionDay(key);
    if (!res.ok) setPickError(res.error ?? 'Could not save that date.');
    else setPicking(false);
  };
  const clearDay = async () => {
    setPickError(null);
    const res = await setLastInstructionDay(null);
    if (!res.ok) setPickError(res.error ?? 'Could not save that.');
    else setPicking(false);
  };
  const fmtDay = (key: string) =>
    new Date(`${key}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const target = settings.target;
  // Courses of this term that aim at a target of their own.
  const ownTargets = subjects.filter((s) => settings.courseTargets[s.code] != null).length;
  const counted = days.filter((d) => d.state !== 'holiday' && periodsOn(d.date).length > 0);
  const absent = counted.filter((d) => d.state === 'absent').length;
  const endLabel = lastDay ? fmtDay(lastDay) : `the end of ${MONTHS[windowEnd.getMonth()]}`;
  const openPicker = () => {
    setPickerMonth(lastDay ? new Date(`${lastDay}T00:00:00`) : new Date(today.getFullYear(), today.getMonth(), 1));
    setPickError(null);
    setPicking(true);
  };

  return (
    <div className="page-in">
      <PageHeader
        title="Forecast"
        sub="A simulation, never a record."
        actions={
          <>
            <button
              type="button"
              onClick={openPicker}
              className="press inline-flex h-10 items-center gap-2 rounded-full bg-raised px-3.5 text-[13px] text-fg-2 hair hover:bg-raised-2"
            >
              <CalendarBlank size={16} aria-hidden />
              <span>Last instruction day</span>
              <span className="font-semibold text-fg tnum">
                {end.source === 'saved' && lastDay ? fmtDay(lastDay) : end.source === 'estimate' && lastDay ? `~${fmtDay(lastDay)}` : 'Month end'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBunkTarget(null);
                setBunkOpen(true);
              }}
              className="press inline-flex h-10 items-center gap-2 rounded-full bg-raised px-3.5 text-[13px] text-fg-2 hair hover:bg-raised-2"
            >
              <CalendarMinus size={16} aria-hidden />
              Estimate bunk days
            </button>
            <Link
              href="/settings#target"
              className="press inline-flex h-10 items-center gap-2 rounded-full bg-raised px-3.5 text-[13px] text-fg-2 hair hover:bg-raised-2"
            >
              <Target size={16} aria-hidden />
              <span>Target</span>
              <span className="font-semibold text-fg tnum">
                {target}%{ownTargets > 0 ? ` · ${ownTargets} own` : ''}
              </span>
            </Link>
          </>
        }
      />

      {end.source === 'none' ? (
        <Notice
          className="mt-6"
          title="Add your last instruction day"
          action={
            <button type="button" className="btn btn-primary btn-sm press" onClick={openPicker}>
              <CalendarBlank size={16} aria-hidden /> Add last instruction day
            </button>
          }
        >
          {end.expired
            ? `The one you picked, ${fmtDay(end.expired)}, has passed. Pick this semester’s, from KL’s academic calendar; until then the forecast runs to the end of the month.`
            : 'Attenly doesn’t know when your semester’s classes end. Pick the day from KL’s academic calendar; until then the forecast runs to the end of the month.'}
        </Notice>
      ) : end.source === 'estimate' && end.estimate ? (
        <p className="mt-5 max-w-[70ch] text-[13.5px] text-fg-2 pretty" data-testid="instruction-estimate">
          {end.estimate.over
            ? `All ${end.estimate.weeks} teaching weeks of this trimester are behind you; the next one shows here once it starts.`
            : `An estimate: a ${program ? programName(program) : 'PBL'} trimester teaches for ${end.estimate.weeks} weeks, and ${end.estimate.done} ${end.estimate.done === 1 ? 'has' : 'have'} had classes so far. Weeks without classes (exams, breaks) push it later. Pick the day yourself if KL’s calendar says otherwise.`}
        </p>
      ) : null}

      <div className="mt-7 grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-10">
        <section aria-label="Days" className="card self-start p-4 sm:p-6">
          <MonthCalendar
            month={month}
            onMonthChange={setMonth}
            label={`Days of ${MONTHS[month.getMonth()]}`}
            renderDay={(date) => {
              const key = dayKey(date);
              const sunday = date.getDay() === 0 && sundayOff;
              const saved = holidayOn(holidays, key);
              const fixed = sunday || !!saved;
              const state = (fixed ? 'holiday' : (marks[key] ?? 'present')) as DayMark | 'present';
              const beyond = date > windowEnd;
              const markable = inWindow(date) && !fixed;
              const past = date < startOfToday;
              const isToday = key === dayKey(today);
              const classes = fixed ? 0 : periodsOn(date).length;
              const live = !beyond && !past;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={state !== 'present'}
                  aria-label={`${date.getDate()} ${MONTHS[date.getMonth()]}: ${beyond ? 'after the last instruction day' : saved ? `holiday, ${saved.name || 'saved on the Holidays tab'}` : state}`}
                  title={saved ? saved.name || 'Holiday' : undefined}
                  disabled={!markable}
                  onClick={() => cycle(key, fixed)}
                  className={cn(
                    dayCellClass,
                    !live
                      ? 'text-fg-3/50'
                      : state === 'present'
                        ? 'bg-surface text-fg hair hover:bg-raised'
                        : state === 'holiday'
                          ? 'hatch text-fg-3'
                          : 'bg-det/16 text-det hover:bg-det/24',
                    past && 'opacity-50',
                    isToday && '!shadow-[inset_0_0_0_2px_var(--color-fg)]',
                  )}
                >
                  <DayNum day={date.getDate()} marked />
                  {live && saved && <DayMarks dots={['bg-fg/70']} />}
                  {live && state !== 'holiday' && classes > 0 && (
                    <DayMarks dots={Array.from({ length: Math.min(classes, 6) }, () => (state === 'absent' ? 'bg-det' : 'bg-fg/55'))} />
                  )}
                </button>
              );
            }}
          />
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-secondary btn-sm press" onClick={() => markAll('absent')}>
              Mark absent
            </button>
            <button type="button" className="btn btn-secondary btn-sm press" onClick={() => markAll('holiday')}>
              Mark holiday
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm press"
              onClick={() => {
                setMarks({});
                setHorizon(null);
              }}
            >
              <ArrowCounterClockwise size={14} aria-hidden /> Reset
            </button>
          </div>
          <ul className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px] text-fg-2" aria-label="How to read the days">
            <li className="inline-flex items-center gap-2">
              <span className="h-3.5 w-3.5 rounded-[5px] bg-surface hair" aria-hidden /> present
            </li>
            <li className="inline-flex items-center gap-2">
              <span className="h-3.5 w-3.5 rounded-[5px] bg-det/30" aria-hidden /> absent
            </li>
            <li className="inline-flex items-center gap-2">
              <span className="hatch h-3.5 w-3.5 rounded-[5px] hair" aria-hidden /> holiday
            </li>
            <li className="text-fg-3">
              {lastDay
                ? `Attendance is taken until ${fmtDay(lastDay)}${end.source === 'estimate' ? ' (estimated)' : ''}. Days after it are left out.`
                : 'Tap a day to cycle. Sundays and saved holidays stay holidays.'}
            </li>
          </ul>
          <Link
            href="/holidays"
            className="press mt-4 inline-flex items-center gap-2 rounded-full text-[13px] font-semibold text-fg-2 hover:text-fg"
          >
            <CalendarX size={15} aria-hidden />
            {savedInWindow.length > 0
              ? `${savedInWindow.length} saved ${savedInWindow.length === 1 ? 'holiday' : 'holidays'} in this window: ${savedInWindow
                  .slice(0, 2)
                  .map((h) => h.name || 'Holiday')
                  .join(', ')}${savedInWindow.length > 2 ? '…' : ''}`
              : 'Add holidays'}
            <ArrowRight size={13} weight="bold" aria-hidden />
          </Link>
        </section>

        <section aria-label="Projected impact">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="h2">Projected impact</h2>
            <p className="text-[13px] text-fg-3 tnum">
              {counted.length} class {counted.length === 1 ? 'day' : 'days'}
              {absent > 0 ? ` · ${absent} absent` : ''}
            </p>
          </div>
          <p className="mt-1.5 text-[14px] text-fg-2 pretty">
            Where each course lands through {endLabel}, if the rest goes as marked, against {ownTargets > 0 ? 'each course’s target' : `the ${target}% target`}.
          </p>
          <ul className="mt-4 flex flex-col gap-2">
            {subjects.map((s, i) => {
              const summary = byCode.get(s.code);
              const status = statusOf(projectedOf(s.code));
              const before = (ex ? summary?.exact : summary?.pct) ?? null;
              const after = ex ? projectedShown(s.code) : projectedOf(s.code);
              // In hundredths, so 84.61 − 84.6 doesn't print 0.010000000000005.
              const delta = before != null && after != null ? Math.round((after - before) * 100) / 100 : null;
              return (
                <li key={s.code} data-tone={status ?? 'none'} className="card rise flex items-center gap-3 p-3.5 sm:p-4" style={{ '--i': i } as React.CSSProperties}>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-[14px] font-semibold leading-snug">{summary?.title ?? s.code}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="mono text-[11.5px] text-fg-3">{s.code}</span>
                      <Band status={status} className="!text-[10px]" />
                    </p>
                  </div>
                  <span className="flex shrink-0 flex-col items-center gap-1">
                    <Ring value={before} decimals={ex ? 2 : 0} tone={null} target={summary?.target ?? target} size={52} stroke={5} />
                    <span className="text-[10.5px] font-semibold text-fg-3">Now</span>
                  </span>
                  <ArrowRight size={13} className="mb-4 shrink-0 text-fg-3" aria-hidden />
                  <span className="flex shrink-0 flex-col items-center gap-1">
                    <Ring value={after} decimals={ex ? 2 : 0} tone={status} target={summary?.target ?? target} size={52} stroke={5} />
                    <span className="text-[10.5px] font-semibold text-fg-3">Projected</span>
                  </span>
                  <span
                    data-tone={delta == null || delta === 0 ? 'none' : delta > 0 ? 'safe' : 'detained'}
                    className={cn('figure mb-4 shrink-0 text-right text-tone', ex ? 'w-[58px] text-[13px]' : 'w-[46px] text-[16px]')}
                  >
                    {delta == null || delta === 0 ? '0%' : `${delta > 0 ? '+' : ''}${ex ? delta.toFixed(2) : delta}%`}
                  </span>
                </li>
              );
            })}
          </ul>
          <Footnote className="mt-5">
            Safe 85%+, condonation 75 to 85, medical 65 to 75, detained below 65.
          </Footnote>
        </section>
      </div>

      <Sheet open={bunkOpen} onClose={() => setBunkOpen(false)} title="Estimate bunk days">
        <p className="text-[14px] text-fg-2 pretty">
          The most full days you can skip until {endLabel} and still finish every course at or above your target.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-raised/60 px-4 py-3 hair">
          <span id="bunk-target-label" className="text-[15px] font-medium">
            Finish every course on at least
          </span>
          <TargetStepper labelledBy="bunk-target-label" value={goal} onChange={setBunkTarget} />
        </div>
        {end.source === 'none' && (
          <p className="mt-3 text-[13px] text-fg-2 pretty">
            Only counts up to {endLabel} for now.{' '}
            <button
              type="button"
              className="link"
              onClick={() => {
                setBunkOpen(false);
                openPicker();
              }}
            >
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
              <span className="text-[15px] font-semibold">
                {bunk.skip.length === 1 ? 'day' : 'days'} to skip
              </span>
              <span className="text-[13px] text-fg-3 tnum">
                of {bunk.classDays} class {bunk.classDays === 1 ? 'day' : 'days'} left
              </span>
            </p>
            {bunk.short.length > 0 && (
              <p data-tone="detained" className="mt-3 rounded-[14px] bg-tone/10 p-3 text-[13px] leading-relaxed text-fg pretty">
                {bunk.short.map((c) => byCode.get(c)?.title ?? c).join(', ')} can&rsquo;t reach {goal}% even going to every class left, so no
                day with {bunk.short.length === 1 ? 'it' : 'them'} is on this list.
              </p>
            )}
            {bunk.skip.length === 0 ? (
              <p className="mt-3 text-[13.5px] text-fg-2 pretty">
                {bunk.classDays === 0
                  ? 'No classes are left in this window.'
                  : bunk.tightest.length > 0
                    ? `Any full day off drops ${bunk.tightest.map((c) => byCode.get(c)?.title ?? c).join(', ')} under ${goal}%. Try a lower target, or skip single classes on Plan the day.`
                    : `Every day left has a course that needs it to stay at ${goal}%.`}
              </p>
            ) : (
              <>
                <p className="mt-4 text-[13px] font-semibold text-fg-2">Days you can skip</p>
                <ul className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3" aria-label="Days you can skip">
                  {bunk.skip.map((k) => {
                    const date = new Date(`${k}T00:00:00`);
                    const n = periodsOn(date).length;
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
                        const n = periodsOn(date).length;
                        const names = need.map((c) => byCode.get(c)?.title ?? c);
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
                        <span className="min-w-0 truncate text-fg-2">{byCode.get(s.code)?.title ?? s.code}</span>
                        <span data-tone={statusOf(after) ?? 'none'} className="shrink-0 font-semibold text-tone tnum">
                          {after == null ? '—' : `${after}%`}
                          {bunk.best[s.code] != null && bunk.best[s.code] !== after && (
                            <span className="ml-1.5 font-normal text-fg-3">(going to all: {bunk.best[s.code]}%)</span>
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
          <button type="button" className="btn btn-secondary btn-sm press" onClick={() => setBunkOpen(false)}>
            Close
          </button>
          <button type="button" className="btn btn-primary btn-sm press" disabled={!bunk || bunk.skip.length === 0} onClick={showBunk}>
            <CalendarBlank size={16} aria-hidden /> Show on the calendar
          </button>
        </div>
      </Sheet>

      <Sheet open={picking} onClose={() => setPicking(false)} title="Last instruction day">
        <p className="text-[14px] text-fg-2 pretty">
          The last day attendance is taken. The forecast stops here instead of running to the end of the month.
          {end.estimate && !end.estimate.over ? ` Attenly estimates ${fmtDay(end.estimate.day)} for this trimester.` : ''}
        </p>
        <MonthCalendar
          className="mt-5"
          month={pickerMonth}
          onMonthChange={setPickerMonth}
          label="Pick the last instruction day"
          renderDay={(date) => {
            const key = dayKey(date);
            const picked = key === lastInstructionDay;
            const isToday = key === dayKey(today);
            const gone = date < startOfToday;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={picked}
                aria-label={`${date.getDate()} ${MONTHS[date.getMonth()]}${gone ? ', already passed' : ''}`}
                disabled={gone}
                onClick={() => void pickDay(key)}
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
        {pickError && (
          <p role="alert" className="mt-3 text-[13px] text-det">
            {pickError}
          </p>
        )}
        <div className="mt-5 flex items-center justify-between gap-3 hair-t pt-4">
          <button type="button" className="btn btn-ghost btn-sm press" onClick={() => void clearDay()}>
            {end.estimate && !end.estimate.over ? 'Use the estimate' : 'Use month end'}
          </button>
          <button type="button" className="btn btn-secondary btn-sm press" onClick={() => setPicking(false)}>
            Close
          </button>
        </div>
      </Sheet>
    </div>
  );
}
