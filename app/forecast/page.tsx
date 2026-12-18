'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowCounterClockwise, ArrowRight, CalendarBlank, CalendarMinus, CalendarX, Target } from '@/components/icons';
import { useStoreData } from '@/components/store';
import { DataGate } from '@/components/states';
import Link from 'next/link';
import { Ring } from '@/components/ring';
import { Sheet } from '@/components/overlay';
import { AnchoredPanel, useHold } from '@/components/day-popover';
import { Band } from '@/components/course';
import { Footnote, Notice, PageHeader } from '@/components/page';
import { DayMarks, DayNum, MonthCalendar, dayCellClass, dayKey, MONTHS } from '@/components/month-calendar';
import { cn } from '@/components/cn';
import { courseTcbr, cutPct, pctText as shownPct, sandboxExact, sandboxPct, statusOf, type ComponentKey } from '@/lib/math';
import { applyBunkPlan, planBunkDays } from '@/lib/bunk';
import { aheadToday, courseTitle, localDayKey, markedOn, recordedOn, slotKeyOf, sortPeriods, summarize, WEEK, type CourseSummary } from '@/lib/insights';
import { FORECAST_SAVE_PREFIX, dayPicks, loadSaved, markOf as markOfIn, projectPlans, saveMarks, slotOf, windowDays, without, type ClassMark, type ClassMarks, type DayMark } from '@/lib/forecast';
import { DayPlan } from '@/components/day-plan';
import { BunkSheet, LastDaySheet } from '@/components/forecast-sheets';
import type { TimetablePeriod } from '@/lib/erp/parsers';
import { useNow } from '@/lib/time';
import { holidayOn, type Holiday } from '@/lib/prefs';
import { instructionEnd, lastTeachingWeekday, programName, teachingWeekdays } from '@/lib/program';

export default function ForecastPage() {
  return (
    <DataGate title="Forecast">
      <Forecast />
    </DataGate>
  );
}

function Forecast() {
  const { snapshot, settings, lastInstructionDay, setLastInstructionDay, holidays, timetable, activeAccount } = useStoreData();
  const now = useNow(60_000);
  const today = useMemo(() => new Date(now), [now]);
  const subjects = useMemo(() => snapshot?.attendance ?? [], [snapshot]);
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  /**
   * The marks persist on this device, per account, until Reset (DataGate renders this only in
   * the browser, after the store has loaded, so localStorage is there on the first render).
   */
  const saveKey = activeAccount ? `${FORECAST_SAVE_PREFIX}${activeAccount.universityId}` : null;
  const [boot] = useState(() => loadSaved(saveKey, localDayKey(today)));
  const [marks, setMarks] = useState<Record<string, DayMark>>(boot.marks);
  /**
   * Classes of a day marked one by one in the day's panel, by slot (as slotOf): absent or not
   * taken; any class not listed is attended. A day with every class absent is an absent day
   * in `marks` instead, and one with none taken a holiday.
   */
  const [byClass, setByClass] = useState<ClassMarks>(boot.byClass);
  /** The day whose classes are open: beside it for a right-click, a sheet for a touch and hold. */
  const [openDay, setOpenDay] = useState<{ key: string; sheet: boolean; el: HTMLElement | null } | null>(null);
  const [dayOpen, setDayOpen] = useState(false);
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
  const [horizon, setHorizon] = useState<Date | null>(() => (boot.horizon ? new Date(`${boot.horizon}T00:00:00`) : null));
  // Another account picked: its own marks.
  const [savedFor, setSavedFor] = useState(saveKey);
  if (savedFor !== saveKey) {
    const next = loadSaved(saveKey, localDayKey(today));
    setSavedFor(saveKey);
    setMarks(next.marks);
    setByClass(next.byClass);
    setHorizon(next.horizon ? new Date(`${next.horizon}T00:00:00`) : null);
  }
  useEffect(() => {
    if (!saveKey || savedFor !== saveKey) return;
    saveMarks(saveKey, { marks, byClass, horizon: horizon ? dayKey(horizon) : null });
  }, [saveKey, savedFor, marks, byClass, horizon]);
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
   * The end of the month of the last day with a mark: a mark was made with that month on show,
   * so the window it was made in comes back with it on the next visit.
   */
  const lastMarked = useMemo(() => {
    let max = '';
    for (const k of [...Object.keys(marks), ...Object.keys(byClass)]) if (k > max) max = k;
    if (!max) return null;
    const d = new Date(`${max}T00:00:00`);
    return new Date(d.getFullYear(), d.getMonth() + 1, 0);
  }, [marks, byClass]);

  /**
   * The projection window ends on the last instruction day when one is known, and
   * on the shown month's end otherwise (never before this month's end, nor before
   * the last marked day).
   */
  const windowEnd = useMemo(() => {
    if (lastDay) return new Date(`${lastDay}T00:00:00`);
    const shown = new Date(month.getFullYear(), month.getMonth() + 1, 0);
    const thisMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    let end = shown < thisMonth ? thisMonth : shown;
    for (const d of [horizon, lastMarked]) if (d && d > end) end = d;
    return end;
  }, [lastDay, month, today, horizon, lastMarked]);

  /**
   * Every day the projection covers: today through the window's end. Sundays and the
   * holidays saved on the Holidays tab are fixed holidays; any other day can be marked.
   */
  const days = useMemo(
    () => windowDays({ from: startOfToday, to: windowEnd, marks, holidays, sundayOff }),
    [startOfToday, windowEnd, marks, holidays, sundayOff],
  );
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
  const plans = useMemo(() => projectPlans(days, periodsOn, byClass), [days, periodsOn, byClass]);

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
      .map((d) => ({
        key: d.key,
        periods: periodsOn(d.date)
          // Classes marked not taken stay out, like holidays.
          .filter((p) => byClass[d.key]?.[slotOf(p)] !== 'off')
          .map((p) => ({ code: p.subjectCode, type: (p.type ?? 'L') as ComponentKey })),
      }))
      .filter((d) => d.periods.length > 0);
    return planBunkDays({
      subjects,
      weights: settings.weights,
      tcbrOf: (code) => courseTcbr(code, settings.tcbr),
      target: goal,
      days: input,
      exact: settings.exactPct,
    });
  }, [bunkOpen, days, periodsOn, byClass, subjects, settings.weights, settings.tcbr, settings.exactPct, goal]);
  const showBunk = () => {
    if (!bunk) return;
    // Holidays and classes marked not taken stay as they are: the plan was made without them.
    const applied = applyBunkPlan({
      marks,
      byClass,
      skip: bunk.skip,
      slotsOf: (key) => periodsOn(new Date(`${key}T00:00:00`)).map(slotOf),
    });
    setMarks(applied.marks);
    setByClass(applied.byClass);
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
  // Settings → Exact percentages: the rings and the change read to one or two decimals (cut, never
  // rounded), and the bands go by the exact figure.
  const ex = settings.exactPct;
  const dec = ex ? settings.pctDecimals : 0;
  const cut = (v: number | null) => (v == null || !ex ? v : cutPct(v, dec));
  const txt = (v: number) => shownPct(v, dec);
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
    // A day marked class by class goes on to all of them absent.
    const part = !!byClass[key];
    if (part) setByClass((s) => without(s, key));
    setMarks((m) => {
      const next = { ...m };
      if (part || !next[key]) next[key] = 'absent';
      else if (next[key] === 'absent') next[key] = 'holiday';
      else delete next[key];
      return next;
    });
  };
  /** Mark every day of the window at once. */
  const markAll = (state: DayMark) => {
    setMarks((m) => {
      const next = { ...m };
      for (const day of days) if (!day.fixed) next[day.key] = state;
      return next;
    });
    setByClass({});
  };

  /** The classes of a day still to come, in the timetable's order (today's: the ones not over). */
  const classesOn = (date: Date) => sortPeriods(periodsOn(date));
  /** One class of a marked day: absent with the day, not taken on a holiday, else as picked. */
  const markOf = (key: string, state: DayMark | 'present', p: TimetablePeriod): ClassMark => markOfIn(byClass, key, state, p);
  const missed = (key: string, state: DayMark | 'present', p: TimetablePeriod) => markOf(key, state, p) === 'absent';
  /**
   * One day's classes from its panel. Every class absent is an absent day, none taken a
   * holiday, all attended a plain day; only a mix is kept class by class.
   */
  const setClasses = (key: string, list: TimetablePeriod[], pick: (p: TimetablePeriod) => ClassMark) => {
    const { whole, own } = dayPicks(list, pick);
    setMarks((m) => (whole ? { ...m, [key]: whole } : without(m, key)));
    setByClass((s) => (!whole && Object.keys(own).length > 0 ? { ...s, [key]: own } : without(s, key)));
  };
  const pickClass = (key: string, list: TimetablePeriod[], p: TimetablePeriod, v: ClassMark) => {
    const state = marks[key] ?? 'present';
    // From a holiday, one class picked brings the day back with the others attended.
    setClasses(key, list, (q) => (q === p ? v : state === 'holiday' ? 'present' : markOf(key, state, q)));
  };
  const pickDay = (key: string, list: TimetablePeriod[], v: ClassMark | 'holiday') => {
    // Holiday again: back to a day of classes.
    const all: ClassMark = v === 'holiday' ? (marks[key] === 'holiday' ? 'present' : 'off') : v;
    setClasses(key, list, () => all);
  };

  /** Right-click (or Shift+F10) a day: its panel beside it; a touch and hold or a phone: a sheet. */
  const openClasses = (key: string, el: HTMLElement, touch: boolean) => {
    const sheet = touch || !window.matchMedia('(min-width: 640px)').matches;
    setOpenDay({ key, sheet, el: sheet ? null : el });
    setDayOpen(true);
  };
  const closeClasses = useCallback(() => setDayOpen(false), []);
  const hold = useHold((el) => {
    if (el.dataset.day) openClasses(el.dataset.day, el, true);
  });
  /** A day can be marked only inside the window: attendance stops at its end. */
  const inWindow = (date: Date) => date >= startOfToday && date <= windowEnd;

  const pickLastDay = async (key: string) => {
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
  // A day's classes that are taken (present or absent), and the absent ones.
  const takenOn = (d: (typeof days)[number]) => periodsOn(d.date).filter((p) => markOf(d.key, d.state, p) !== 'off').length;
  const missedOn = (d: (typeof days)[number]) => periodsOn(d.date).filter((p) => missed(d.key, d.state, p)).length;
  const counted = days.filter((d) => d.state !== 'holiday' && takenOn(d) > 0);
  // Days with every class missed, and days with only some.
  const absent = counted.filter((d) => missedOn(d) === takenOn(d)).length;
  const partly = counted.filter((d) => missedOn(d) > 0 && missedOn(d) < takenOn(d)).length;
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
              const list = fixed || beyond || past ? [] : classesOn(date);
              const off = list.filter((p) => missed(key, state, p)).length;
              const taken = list.filter((p) => markOf(key, state, p) !== 'off').length;
              // A day with some of its classes missed: partly absent.
              const look = state === 'present' && off > 0 ? (off === taken ? 'absent' : 'partly') : state;
              const live = !beyond && !past;
              return (
                <button
                  key={key}
                  type="button"
                  data-day={key}
                  data-open={(dayOpen && openDay?.key === key) || undefined}
                  aria-pressed={look !== 'present'}
                  aria-label={`${date.getDate()} ${MONTHS[date.getMonth()]}: ${beyond ? 'after the last instruction day' : saved ? `holiday, ${saved.name || 'saved on the Holidays tab'}` : look === 'partly' ? `${off} of ${taken} classes absent` : look}`}
                  aria-describedby={markable ? 'forecast-day-hint' : undefined}
                  title={saved ? saved.name || 'Holiday' : undefined}
                  disabled={!markable}
                  onClick={(e) => {
                    // The click that ends a touch and hold opened the day; it doesn't mark it as well.
                    if (e.detail !== 0 && hold.consumeClick()) return;
                    cycle(key, fixed);
                  }}
                  onContextMenu={(e) => {
                    if (!markable) return;
                    e.preventDefault();
                    if (hold.fromTouch()) hold.holdNow(e.currentTarget);
                    else openClasses(key, e.currentTarget, false);
                  }}
                  {...(markable ? hold.handlers : {})}
                  className={cn(
                    dayCellClass,
                    markable && 'hold-target',
                    !live
                      ? 'text-fg-3/50'
                      : look === 'present'
                        ? 'bg-surface text-fg hair hover:bg-raised'
                        : look === 'holiday'
                          ? 'hatch text-fg-3'
                          : look === 'partly'
                            ? 'bg-det/8 text-fg shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-det)_34%,transparent)] hover:bg-det/14'
                            : 'bg-det/16 text-det hover:bg-det/24',
                    past && 'opacity-50',
                    isToday && '!shadow-[inset_0_0_0_2px_var(--color-fg)]',
                  )}
                >
                  <DayNum day={date.getDate()} marked />
                  {live && saved && <DayMarks dots={['bg-fg/70']} />}
                  {live && state !== 'holiday' && list.length > 0 && (
                    <DayMarks dots={list.map((p) => ({ present: 'bg-fg/55', absent: 'bg-det', off: 'bg-fg/15' })[markOf(key, state, p)])} />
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
                setByClass({});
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
              <span
                className="h-3.5 w-3.5 rounded-[5px] bg-det/8 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-det)_34%,transparent)]"
                aria-hidden
              />{' '}
              partly
            </li>
            <li className="inline-flex items-center gap-2">
              <span className="hatch h-3.5 w-3.5 rounded-[5px] hair" aria-hidden /> holiday
            </li>
            <li className="text-fg-3">
              {lastDay
                ? `Attendance is taken until ${fmtDay(lastDay)}${end.source === 'estimate' ? ' (estimated)' : ''}. Days after it are left out.`
                : 'Tap a day to cycle. Sundays and saved holidays stay holidays.'}
            </li>
            <li id="forecast-day-hint" className="w-full text-fg-3">
              <span className="pointer-coarse:hidden">Right-click a day, or press Shift+F10 on it, to mark its classes one by one.</span>
              <span className="hidden pointer-coarse:inline">Press and hold a day to mark its classes one by one.</span>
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
              {partly > 0 ? ` · ${partly} partly` : ''}
            </p>
          </div>
          <p className="mt-1.5 text-[14px] text-fg-2 pretty">
            Where each course lands through {endLabel}, if the rest goes as marked, against {ownTargets > 0 ? 'each course’s target' : `the ${target}% target`}.
          </p>
          <ul className="mt-4 flex flex-col gap-2">
            {subjects.map((s, i) => {
              const summary = byCode.get(s.code);
              const status = statusOf(ex ? projectedShown(s.code) : projectedOf(s.code));
              const before = cut((ex ? summary?.exact : summary?.pct) ?? null);
              const after = cut(ex ? projectedShown(s.code) : projectedOf(s.code));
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
                    <Ring value={before} decimals={dec} tone={null} target={summary?.target ?? target} size={52} stroke={5} />
                    <span className="text-[10.5px] font-semibold text-fg-3">Now</span>
                  </span>
                  <ArrowRight size={13} className="mb-4 shrink-0 text-fg-3" aria-hidden />
                  <span className="flex shrink-0 flex-col items-center gap-1">
                    <Ring value={after} decimals={dec} tone={status} target={summary?.target ?? target} size={52} stroke={5} />
                    <span className="text-[10.5px] font-semibold text-fg-3">Projected</span>
                  </span>
                  <span
                    data-tone={delta == null || delta === 0 ? 'none' : delta > 0 ? 'safe' : 'detained'}
                    className={cn('figure mb-4 shrink-0 text-right text-tone', dec === 2 ? 'w-[60px] text-[13px]' : dec === 1 ? 'w-[52px] text-[14px]' : 'w-[46px] text-[16px]')}
                  >
                    {delta == null || delta === 0 ? '0%' : `${delta > 0 ? '+' : ''}${dec ? delta.toFixed(dec) : delta}%`}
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

      {openDay &&
        (() => {
          const date = new Date(`${openDay.key}T00:00:00`);
          const list = classesOn(date);
          const state = marks[openDay.key] ?? 'present';
          const all = timetable.find((t) => t.day === WEEK[date.getDay()])?.periods.length ?? 0;
          const plan = (id: string, onClose?: () => void) => (
            <DayPlan
              titleId={id}
              date={date}
              isToday={openDay.key === todayKey}
              laterOnly={openDay.key === todayKey && list.length < all}
              periods={list}
              holiday={state === 'holiday'}
              markOf={(p) => markOf(openDay.key, state, p)}
              onPick={(p, v) => pickClass(openDay.key, list, p, v)}
              onDay={(v) => pickDay(openDay.key, list, v)}
              course={(code, fallback) => {
                const summary = byCode.get(code);
                const after = ex ? projectedShown(code) : projectedOf(code);
                return {
                  name: summary?.title ?? courseTitle(fallback, code),
                  now: (ex ? summary?.exact : summary?.pct) ?? null,
                  after,
                  tone: statusOf(after),
                };
              }}
              pct={txt}
              endLabel={endLabel}
              onClose={onClose}
            />
          );
          const label = `Classes on ${date.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}`;
          return (
            <>
              <AnchoredPanel anchor={openDay.el} open={dayOpen && !openDay.sheet} onClose={closeClasses} labelledBy="day-plan-pop">
                {plan('day-plan-pop', closeClasses)}
              </AnchoredPanel>
              <Sheet open={dayOpen && openDay.sheet} onClose={closeClasses} title={label} bare>
                {plan('day-plan-sheet')}
              </Sheet>
            </>
          );
        })()}

      <BunkSheet
        open={bunkOpen}
        onClose={() => setBunkOpen(false)}
        endLabel={endLabel}
        noLastDay={end.source === 'none'}
        onSetLastDay={() => {
          setBunkOpen(false);
          openPicker();
        }}
        goal={goal}
        onGoal={setBunkTarget}
        bunk={bunk}
        subjects={subjects}
        titleOf={(c) => byCode.get(c)?.title ?? c}
        countOn={(date) => periodsOn(date).length}
        pct={txt}
        onShow={showBunk}
      />

      <LastDaySheet
        open={picking}
        onClose={() => setPicking(false)}
        estimate={end.estimate}
        fmtDay={fmtDay}
        month={pickerMonth}
        onMonthChange={setPickerMonth}
        saved={lastInstructionDay}
        today={today}
        startOfToday={startOfToday}
        onPick={pickLastDay}
        error={pickError}
        onClear={clearDay}
      />
    </div>
  );
}
