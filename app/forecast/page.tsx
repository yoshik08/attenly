'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowCounterClockwise, ArrowRight, CalendarBlank, CalendarMinus, CalendarX, Check, Minus, Target, X } from '@phosphor-icons/react';
import { useStore } from '@/components/store';
import { DataGate } from '@/components/states';
import Link from 'next/link';
import { Ring } from '@/components/ring';
import { Sheet } from '@/components/overlay';
import { AnchoredPanel, useHold } from '@/components/day-popover';
import { Band } from '@/components/course';
import { Footnote, Notice, PageHeader } from '@/components/page';
import { DayMarks, DayNum, MonthCalendar, dayCellClass, dayKey, MONTHS } from '@/components/month-calendar';
import { cn } from '@/components/cn';
import { COMPONENT_LABELS, courseTcbr, cutPct, emptyPlan, pctText as shownPct, sandboxExact, sandboxPct, statusOf, type ComponentKey, type SandboxPlan, type Status } from '@/lib/math';
import { applyBunkPlan, planBunkDays } from '@/lib/bunk';
import { TargetStepper } from '@/components/target-stepper';
import { aheadToday, clockOf, courseTitle, localDayKey, markedOn, recordedOn, slotKeyOf, sortPeriods, startOf, summarize, WEEK, type CourseSummary } from '@/lib/insights';
import type { TimetablePeriod } from '@/lib/erp/parsers';
import { useNow } from '@/lib/time';
import { holidayOn, type Holiday } from '@/lib/prefs';
import { instructionEnd, lastTeachingWeekday, programName, teachingWeekdays } from '@/lib/program';

type DayMark = 'absent' | 'holiday';
/** One class: present, absent, or not taken (counted for neither side, like a holiday). */
type ClassMark = 'present' | 'absent' | 'off';

/** One class of a day, as the day's panel marks it: its course and period. */
const slotOf = (p: TimetablePeriod) => slotKeyOf(p.subjectCode, p.period);

type ClassMarks = Record<string, Record<string, Exclude<ClassMark, 'present'>>>;
interface Saved {
  marks: Record<string, DayMark>;
  byClass: ClassMarks;
  /** The day a bunk plan's window ran to (YYYY-MM-DD). */
  horizon: string | null;
}
/** The marks this device keeps between visits, one entry per account (components/store.tsx clears them). */
const FORECAST_SAVE_PREFIX = 'attenly:forecast:';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** An account's saved marks, without days already behind (`today`, YYYY-MM-DD) or anything malformed. */
function loadSaved(key: string | null, today: string): Saved {
  const empty: Saved = { marks: {}, byClass: {}, horizon: null };
  if (!key) return empty;
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Record<keyof Saved, unknown>> | null;
    if (!raw || typeof raw !== 'object') return empty;
    const ahead = (k: string) => DATE_RE.test(k) && k >= today;
    const marks: Record<string, DayMark> = {};
    for (const [k, v] of Object.entries((raw.marks as object) ?? {})) if (ahead(k) && (v === 'absent' || v === 'holiday')) marks[k] = v;
    const byClass: ClassMarks = {};
    for (const [k, slots] of Object.entries((raw.byClass as object) ?? {})) {
      if (!ahead(k) || !slots || typeof slots !== 'object') continue;
      const own = Object.fromEntries(Object.entries(slots).filter(([, v]) => v === 'absent' || v === 'off')) as ClassMarks[string];
      if (Object.keys(own).length > 0) byClass[k] = own;
    }
    const horizon = typeof raw.horizon === 'string' && ahead(raw.horizon) ? raw.horizon : null;
    return { marks, byClass, horizon };
  } catch {
    return empty;
  }
}

export default function ForecastPage() {
  return (
    <DataGate title="Forecast">
      <Forecast />
    </DataGate>
  );
}

function Forecast() {
  const { snapshot, settings, lastInstructionDay, setLastInstructionDay, holidays, timetable, activeAccount } = useStore();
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
    try {
      const empty = Object.keys(marks).length === 0 && Object.keys(byClass).length === 0 && !horizon;
      if (empty) localStorage.removeItem(saveKey);
      else localStorage.setItem(saveKey, JSON.stringify({ marks, byClass, horizon: horizon ? dayKey(horizon) : null } satisfies Saved));
    } catch {
      /* storage full or blocked: the marks last until the page is left */
    }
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
      const own = day.state === 'present' ? byClass[day.key] : undefined;
      for (const p of periodsOn(day.date)) {
        const mark = day.state === 'absent' ? 'absent' : (own?.[slotOf(p)] ?? 'present');
        // A class not taken counts for neither side.
        if (mark === 'off') continue;
        const plan = m.get(p.subjectCode) ?? emptyPlan();
        const k: ComponentKey = p.type ?? 'L';
        if (mark === 'present') plan[k].attend += 1;
        else plan[k].skip += 1;
        m.set(p.subjectCode, plan);
      }
    }
    return m;
  }, [days, periodsOn, byClass]);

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
  const markOf = (key: string, state: DayMark | 'present', p: TimetablePeriod): ClassMark =>
    state === 'absent' ? 'absent' : state === 'holiday' ? 'off' : (byClass[key]?.[slotOf(p)] ?? 'present');
  const missed = (key: string, state: DayMark | 'present', p: TimetablePeriod) => markOf(key, state, p) === 'absent';
  /**
   * One day's classes from its panel. Every class absent is an absent day, none taken a
   * holiday, all attended a plain day; only a mix is kept class by class.
   */
  const setClasses = (key: string, list: TimetablePeriod[], pick: (p: TimetablePeriod) => ClassMark) => {
    const picks = list.map((p) => [slotOf(p), pick(p)] as const);
    const every = (v: ClassMark) => picks.length > 0 && picks.every(([, m]) => m === v);
    const whole = every('absent') ? 'absent' : every('off') ? 'holiday' : null;
    const own = Object.fromEntries(picks.filter(([, m]) => m !== 'present')) as Record<string, Exclude<ClassMark, 'present'>>;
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
                          {after == null ? '—' : `${txt(after)}%`}
                          {bunk.best[s.code] != null && bunk.best[s.code] !== after && (
                            <span className="ml-1.5 font-normal text-fg-3">(going to all: {txt(bunk.best[s.code]!)}%)</span>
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
                onClick={() => void pickLastDay(key)}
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

/** A copy of `rec` without `key` (the same object when it has none). */
function without<T>(rec: Record<string, T>, key: string): Record<string, T> {
  if (!(key in rec)) return rec;
  const next = { ...rec };
  delete next[key];
  return next;
}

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
function DayPlan({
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
                    mark === 'off' ? 'opacity-60 hair' : mark === 'absent' ? 'bg-det/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-det)_30%,transparent)]' : 'bg-raised/50 hair',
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
        {laterOnly ? 'Only today’s classes still to come; the rest are on the ERP or over. ' : ''}
        ✓ present, ✕ absent, – not taken (counted for neither). Each course: now, then where it lands through {endLabel}.
      </p>
    </div>
  );
}
