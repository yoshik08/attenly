'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ArrowCounterClockwise, ArrowRight, Check, Minus, X } from '@/components/icons';
import { TimetableIcon } from '@/components/nav-icons';
import { dayOf, holidayOn, roomOn } from '@/lib/prefs';
import { useStoreData } from '@/components/store';
import { DataGate } from '@/components/states';
import { DayStrip, defaultDayOf, FULL_DAY, nextDateOf, WEEK_ORDER } from '@/components/day-strip';
import { Empty, Footnote, Notice, PageHeader, TermLine } from '@/components/page';
import { Ring } from '@/components/ring';
import { cn } from '@/components/cn';
import { COMPONENT_LABELS, courseTcbr, cutPct, emptyPlan, pctText as shownPct, sandboxExact, sandboxPct, statusOf, targetOf, type ComponentKey, type SandboxPlan } from '@/lib/math';
import { clockOf, courseTitle, localDayKey, slotKeyOf, sortPeriods, startOf, summarize, WEEK, type CourseSummary } from '@/lib/insights';
import type { TimetablePeriod } from '@/lib/erp/parsers';
import { termText } from '@/lib/terms';
import { useNow } from '@/lib/time';

type Decision = 'attended' | 'bunk' | 'not-conducted';

const CHOICES: { value: Decision; label: string; all: string; Icon: typeof Check; on: string }[] = [
  { value: 'attended', label: 'Attended', all: 'Attend all', Icon: Check, on: 'bg-fg text-black' },
  { value: 'bunk', label: 'Bunk', all: 'Bunk all', Icon: X, on: 'bg-det text-black' },
  { value: 'not-conducted', label: 'Not conducted', all: 'None conducted', Icon: Minus, on: 'bg-raised-2 text-fg shadow-[inset_0_0_0_1px_rgb(var(--ink)/0.14)]' },
];

export default function PlanTheDayPage() {
  return (
    <DataGate title="Plan the day">
      <PlanTheDay />
    </DataGate>
  );
}

function typeLabel(p: TimetablePeriod) {
  return p.type ? COMPONENT_LABELS[p.type] : 'Class';
}

/** A decision belongs to one period of one date (YYYY-MM-DD): next week's Monday is another day. */
function slotKey(date: string, p: TimetablePeriod) {
  return `${date}|${p.period}|${p.subjectCode}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function PlanTheDay() {
  const { snapshot, settings, holidays, roomChanges, timetable } = useStoreData();
  const now = useNow(60_000);
  const date = useMemo(() => new Date(now), [now]);
  const subjects = useMemo(() => snapshot?.attendance ?? [], [snapshot]);
  const days = useMemo(
    () => WEEK_ORDER.filter((d) => (timetable.find((t) => t.day === d)?.periods.length ?? 0) > 0),
    [timetable],
  );
  const byCode = useMemo(() => {
    const m = new Map<string, CourseSummary>();
    for (const s of subjects) m.set(s.code, summarize(s, settings));
    return m;
  }, [subjects, settings]);

  const [picked, setPicked] = useState<string | null>(null);
  /** A date asked for by Up next (?date=), which can be a week or more past the weekday's next one. */
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const day = picked && days.includes(picked) ? picked : defaultDayOf(days, date);
  const todayKey = localDayKey(date);
  const dayDate = useMemo(() => {
    const asked = pickedDate && pickedDate >= todayKey ? new Date(`${pickedDate}T00:00:00`) : null;
    return asked && WEEK[asked.getDay()] === day ? asked : nextDateOf(day, date);
  }, [pickedDate, todayKey, day, date]);
  const dayKeyOf = useMemo(() => dayOf(dayDate), [dayDate]);
  const isToday = dayKeyOf === todayKey;

  // Opened from Up next for a given day: ?day=Fri, and the date it means: &date=2026-12-21
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('day');
    const d = params.get('date');
    // Read once after hydration; the server render can't see the query.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (q && WEEK_ORDER.includes(q)) setPicked(q);
    if (d && DATE_RE.test(d)) setPickedDate(d);
  }, []);

  const periods = useMemo(() => sortPeriods(timetable.find((t) => t.day === day)?.periods ?? []), [timetable, day]);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});

  /**
   * Planning today: the periods the registers already recorded are in the counts, so they
   * show what was recorded and stay out of the plan instead of being counted twice.
   */
  const recorded = useMemo(() => {
    const m = new Map<string, boolean>();
    if (!isToday) return m;
    for (const c of snapshot?.classes ?? []) if (c.date === todayKey && c.period) m.set(slotKeyOf(c.code, c.period), c.present);
    return m;
  }, [snapshot, isToday, todayKey]);
  const recordedOf = (p: TimetablePeriod) => recorded.get(slotKeyOf(p.subjectCode, p.period));
  const open = periods.filter((p) => recordedOf(p) === undefined);

  // What the day would add, per course, as a what-if plan (in memory only).
  const plans = useMemo(() => {
    const m = new Map<string, SandboxPlan>();
    for (const p of periods) {
      if (recorded.has(slotKeyOf(p.subjectCode, p.period))) continue;
      const d = decisions[slotKey(dayKeyOf, p)];
      if (!d || d === 'not-conducted') continue;
      const plan = m.get(p.subjectCode) ?? emptyPlan();
      const k: ComponentKey = p.type ?? 'L';
      if (d === 'attended') plan[k].attend += 1;
      else plan[k].skip += 1;
      m.set(p.subjectCode, plan);
    }
    return m;
  }, [periods, decisions, dayKeyOf, recorded]);

  /** The course's percentage once the day's plan is applied. */
  const afterFor = (code: string): number | null => {
    const subj = subjects.find((s) => s.code === code);
    const summary = byCode.get(code);
    if (!subj || !summary) return null;
    const plan = plans.get(code);
    if (!plan) return summary.pct;
    return sandboxPct(subj, settings.weights, plan, courseTcbr(code, settings.tcbr));
  };
  // Settings → Exact percentages: what the screen prints, to one or two decimals (cut, never rounded).
  const ex = settings.exactPct;
  const dec = ex ? settings.pctDecimals : 0;
  const nowShown = (code: string): number | null => {
    const summary = byCode.get(code);
    return (ex ? summary?.exact : summary?.pct) ?? null;
  };
  const afterShown = (code: string): number | null => {
    if (!ex) return afterFor(code);
    const subj = subjects.find((s) => s.code === code);
    const plan = plans.get(code);
    if (!subj || !plan) return nowShown(code);
    return sandboxExact(subj, settings.weights, plan, courseTcbr(code, settings.tcbr));
  };
  const pctText = (v: number) => shownPct(v, dec);

  const decided = open.filter((p) => decisions[slotKey(dayKeyOf, p)]).length;
  const resetDay = () =>
    setDecisions((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith(`${dayKeyOf}|`))));
  /** The whole day at once; pressed again when every period already has it, it clears the day. */
  const allSame = (v: Decision) => open.length > 0 && open.every((p) => decisions[slotKey(dayKeyOf, p)] === v);
  const setDay = (v: Decision) => {
    if (allSame(v)) return resetDay();
    setDecisions((d) => {
      const next = { ...d };
      for (const p of open) next[slotKey(dayKeyOf, p)] = v;
      return next;
    });
  };
  const term = termText(snapshot?.term);

  if (days.length === 0) {
    return (
      <section className="page-in">
        <PageHeader title="Plan the day" sub={<TermLine term={term} />} />
        <Empty icon={TimetableIcon} title="The ERP has no timetable for this semester.">
          A day can be planned here once your department publishes the timetable.{' '}
          <Link href="/settings#semester" className="link">
            Look at another semester
          </Link>
        </Empty>
      </section>
    );
  }

  const holiday = holidayOn(holidays, dayKeyOf);

  return (
    <div className="page-in">
      <PageHeader title="Plan the day" sub={<TermLine term={term} />} />
      <DayStrip
        className="mt-6"
        label="Day to plan"
        days={days}
        value={day}
        onChange={(d) => {
          setPicked(d);
          setPickedDate(null);
        }}
        now={date}
        off={(d) => holidayOn(holidays, dayOf(d)) != null}
      />
      {holiday && (
        <Notice
          role="status"
          tone="medical"
          className="mt-5"
          title={`${FULL_DAY[day]} ${dayDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} is a holiday${holiday.name ? `: ${holiday.name}` : ''}`}
          action={
            <Link href="/holidays" className="btn btn-secondary btn-sm press">
              Holidays
            </Link>
          }
        >
          No classes are expected, so Up next and Forecast skip it. Plan it anyway if your class is still on.
        </Notice>
      )}

      {/* Every course, at a glance: the strip answers the plan as it changes. */}
      <div className="material sticky top-[calc(var(--bar-h)+var(--safe-t))] z-30 -mx-4 mt-5 px-4 py-3 sm:-mx-6 sm:px-6 lg:top-0 lg:-mx-12 lg:px-12">
        <ul
          tabIndex={0}
          className="-mx-4 flex gap-2 overflow-x-auto rounded-[18px] px-4 sm:mx-0 sm:px-0 lg:flex-wrap"
          aria-label="Courses and the percentage each would have"
        >
          {subjects.map((s) => {
            const summary = byCode.get(s.code);
            // Bands go by the figure shown: two decimals under Exact percentages.
            const status = statusOf(afterShown(s.code));
            const now = nowShown(s.code);
            const after = afterShown(s.code);
            const changed = !!summary && after != null && now != null && after !== now;
            return (
              <li
                key={s.code}
                data-tone={changed ? (after! > now! ? 'safe' : 'detained') : 'none'}
                className={cn(
                  'flex shrink-0 items-center gap-2.5 rounded-[18px] bg-surface py-2 pl-2 pr-3.5 hair transition-shadow',
                  changed && '!shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--tone)_45%,transparent)]',
                )}
              >
                <Ring value={after == null || !ex ? after : cutPct(after, dec)} decimals={dec} tone={status} target={summary?.target ?? targetOf(settings, s.code)} size={46} stroke={4.5} />
                <span className="min-w-0">
                  <span className="mono block text-[11.5px] text-fg-3">{s.code}</span>
                  <span className="block max-w-[150px] truncate text-[13px] font-semibold">{summary?.title ?? s.code}</span>
                  {changed && <span className="block text-[11.5px] font-semibold text-tone tnum">was {pctText(now!)}%</span>}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="mt-6 flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="h2">
          {FULL_DAY[day]}{' '}
          <span className="font-sans text-[15px] font-medium tracking-normal text-fg-3">
            {dayDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
            {isToday ? ' · today' : ''}
          </span>
        </h2>
        <p className="flex items-center gap-3 text-[13px] text-fg-3 tnum">
          {open.length < periods.length && `${periods.length - open.length} recorded · `}
          {decided} of {open.length} planned
          {decided > 0 && (
            <button type="button" className="btn btn-ghost btn-sm press !min-h-8 !px-3" onClick={resetDay}>
              <ArrowCounterClockwise size={14} aria-hidden /> Reset the day
            </button>
          )}
        </p>
      </div>

      <div
        className="mt-3 flex gap-1 rounded-[14px] bg-black/40 p-1 hair sm:inline-flex"
        role="group"
        aria-label={`Every period on ${FULL_DAY[day]}`}
      >
        {CHOICES.map((c) => {
          const on = allSame(c.value);
          return (
            <button
              key={c.value}
              type="button"
              aria-pressed={on}
              disabled={open.length === 0}
              onClick={() => setDay(c.value)}
              className={cn(
                'press inline-flex h-10 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] px-2 text-[12.5px] font-semibold sm:h-9 sm:flex-none sm:px-3.5',
                on ? c.on : 'text-fg-2 hover:bg-white/[0.06] hover:text-fg',
              )}
            >
              <c.Icon size={13} weight="bold" aria-hidden className="hidden sm:block" />
              {c.all}
            </button>
          );
        })}
      </div>

      <ol className="mt-3 flex flex-col gap-2">
        {periods.map((p, i) => {
          const key = slotKey(dayKeyOf, p);
          const done = recordedOf(p);
          const choice = done === undefined ? decisions[key] : undefined;
          const summary = byCode.get(p.subjectCode);
          const name = summary?.title ?? courseTitle(p.subjectTitle, p.subjectCode);
          const now = nowShown(p.subjectCode);
          const after = afterShown(p.subjectCode);
          const changed = now != null && after != null && after !== now;
          const where = roomOn(roomChanges, p.room);
          return (
            <li
              key={key}
              data-tone={choice === 'bunk' ? 'detained' : choice === 'attended' ? 'safe' : 'none'}
              className="card rise p-3.5 sm:p-4"
              style={{ '--i': i } as React.CSSProperties}
            >
              <div className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-3 lg:grid-cols-[64px_minmax(0,1fr)_auto_auto] lg:gap-x-5">
                <div>
                  <span className="figure block text-[22px] leading-none">{p.period.replace(/\D/g, '')}</span>
                  <span className="clock mt-1 block text-[11.5px] text-fg-3">{clockOf(startOf(p)).split(' ')[0]}</span>
                </div>

                <div className="min-w-0">
                  <p className="truncate text-[15px] font-semibold leading-snug">{name}</p>
                  <p className="mt-0.5 truncate text-[12.5px] text-fg-2">
                    {typeLabel(p)}
                    {where.room ? (
                      <>
                        {' · '}
                        <span className={where.moved ? 'moved' : undefined}>{where.room}</span>
                      </>
                    ) : null}{' '}
                    · <span className="mono text-fg-3">{p.subjectCode}</span>
                  </p>
                </div>

                <span className="flex items-center justify-end gap-1.5 text-[13px] tnum">
                  {now != null ? (
                    <>
                      <span className={changed ? 'text-fg-3' : 'font-semibold text-fg'}>{pctText(now)}%</span>
                      {changed && (
                        <>
                          <ArrowRight size={12} className="text-fg-3" aria-hidden />
                          <span data-tone={statusOf(after) ?? 'none'} className="font-semibold text-tone">
                            {pctText(after!)}%
                          </span>
                        </>
                      )}
                    </>
                  ) : (
                    <span className="text-fg-3">—</span>
                  )}
                </span>

                {done !== undefined ? (
                  <p
                    data-tone={done ? 'safe' : 'detained'}
                    className="col-span-3 flex h-12 items-center justify-center gap-2 rounded-[14px] bg-black/40 px-3 text-[12.5px] font-semibold text-tone hair lg:col-span-1 lg:h-11"
                  >
                    {done ? <Check size={13} weight="bold" aria-hidden /> : <X size={13} weight="bold" aria-hidden />}
                    {done ? 'Recorded: attended' : 'Recorded: absent'}
                  </p>
                ) : (
                  <div
                    className="col-span-3 flex gap-1 rounded-[14px] bg-black/40 p-1 hair lg:col-span-1 lg:inline-flex"
                    role="group"
                    aria-label={`${name}, period ${p.period.replace(/\D/g, '')}`}
                  >
                    <Choices choice={choice} onPick={(v) => setDecisions((d) => toggle(d, key, v))} />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      <Footnote>
        Planning here never touches your real attendance. Periods already on the ERP today are counted and locked.
      </Footnote>
    </div>
  );
}

function toggle(d: Record<string, Decision>, key: string, v: Decision) {
  const next = { ...d };
  if (next[key] === v) delete next[key];
  else next[key] = v;
  return next;
}

function Choices({ choice, onPick }: { choice: Decision | undefined; onPick: (v: Decision) => void }) {
  return (
    <>
      {CHOICES.map((c) => {
        const on = choice === c.value;
        return (
          <button
            key={c.value}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(c.value)}
            className={cn(
              'press inline-flex h-10 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] px-2 text-[12.5px] font-semibold lg:h-9 lg:flex-none lg:px-3',
              on ? c.on : 'text-fg-2 hover:bg-white/[0.06] hover:text-fg',
            )}
          >
            <c.Icon size={13} weight="bold" aria-hidden className="hidden sm:block" />
            {c.label}
          </button>
        );
      })}
    </>
  );
}
