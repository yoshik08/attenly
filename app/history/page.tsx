'use client';

import { useCallback, useMemo, useState } from 'react';
import { ClockCounterClockwise } from '@phosphor-icons/react';
import { useStore } from '@/components/store';
import { DataGate } from '@/components/states';
import { Empty, Footnote, PageHeader, TermLine } from '@/components/page';
import { MonthCalendar, dayCellClass, dayKey, MONTHS } from '@/components/month-calendar';
import { cn } from '@/components/cn';
import { COMPONENT_LABELS, type ComponentKey } from '@/lib/math';
import { aheadToday, clockOf, courseTitle, endOf, minutesOf, sortPeriods, startOf, WEEK } from '@/lib/insights';
import type { ClassRecord } from '@/lib/erp/parsers';
import { useNow } from '@/lib/time';
import { termText } from '@/lib/terms';
import { holidayOn } from '@/lib/prefs';

type DayTone = 'all' | 'some' | 'none' | 'empty';
type RowState = 'present' | 'absent' | 'not-taken';
type DayRow = { key: string; period: string; time: string; code: string; title: string; component: string; state: RowState };

const DOT: Record<RowState, string> = { present: 'bg-safe', absent: 'bg-det', 'not-taken': 'bg-fg-3/45' };

function toneOf(records: ClassRecord[] | undefined): DayTone {
  if (!records || records.length === 0) return 'empty';
  const present = records.filter((r) => r.present).length;
  if (present === records.length) return 'all';
  if (present === 0) return 'none';
  return 'some';
}

const CELL_TONE: Record<DayTone, string> = {
  all: 'bg-safe/12 text-fg hover:bg-safe/18',
  some: 'bg-cond/12 text-fg hover:bg-cond/18',
  none: 'bg-det/14 text-fg hover:bg-det/20',
  empty: 'text-fg-3/60',
};

const STATE: Record<RowState, { label: string; tone: string }> = {
  present: { label: 'Attended', tone: 'safe' },
  absent: { label: 'Absent', tone: 'detained' },
  'not-taken': { label: 'Not taken', tone: 'none' },
};

export default function HistoryPage() {
  return (
    <DataGate title="History">
      <History />
    </DataGate>
  );
}

function History() {
  const { snapshot, holidays, timetable } = useStore();
  const now = useNow(60_000);
  const today = useMemo(() => new Date(now), [now]);
  const classes = useMemo(() => snapshot?.classes ?? [], [snapshot]);
  const byCode = useMemo(
    () => new Map((snapshot?.attendance ?? []).map((s) => [s.code, { ...s, title: courseTitle(s.title, s.code) }])),
    [snapshot],
  );

  const byDate = useMemo(() => {
    const m = new Map<string, ClassRecord[]>();
    for (const c of classes) {
      const list = m.get(c.date);
      if (list) list.push(c);
      else m.set(c.date, [c]);
    }
    return m;
  }, [classes]);

  const dates = useMemo(() => [...byDate.keys()].sort(), [byDate]);
  const latest = dates[dates.length - 1] ?? dayKey(today);
  const [month, setMonth] = useState(() => {
    // Open on the newest month that has records: that is the one being asked about.
    const base = dates.length > 0 ? new Date(`${dates[dates.length - 1]}T00:00:00`) : new Date();
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const [picked, setPicked] = useState<string | null>(null);
  const pickedDate = picked ?? (byDate.has(dayKey(today)) ? dayKey(today) : latest);
  const firstClassDate = dates[0] ?? '';

  /**
   * The period rows of one day: what the register says, plus timetable slots it never
   * saw. The calendar's dots and the day's list are both drawn from this, so they agree.
   */
  const rowsOf = useCallback((day: string): DayRow[] => {
    const records = byDate.get(day) ?? [];
    const date = new Date(`${day}T00:00:00`);
    const slots = Number.isNaN(date.getTime()) ? [] : sortPeriods(timetable.find((t) => t.day === WEEK[date.getDay()])?.periods ?? []);
    const timeOf = (period: string) => {
      const slot = slots.find((p) => p.period.replace(/\D/g, '') === period);
      return slot ? startOf(slot) : '';
    };
    const rows: DayRow[] = [];
    for (const r of records) {
      rows.push({
        key: `r-${r.code}-${r.component}-${r.period}`,
        period: r.period,
        time: timeOf(r.period),
        code: r.code,
        title: byCode.get(r.code)?.title ?? r.code,
        component: r.component,
        state: r.present ? 'present' : 'absent',
      });
    }
    // A period the timetable had that the register never recorded did not happen. Today,
    // only periods that are over count: the rest of the day hasn't happened yet.
    // A saved holiday had no classes to miss, so its empty slots are not "not taken".
    const inTerm = firstClassDate && day >= firstClassDate && date <= today && !holidayOn(holidays, day);
    const isToday = day === dayKey(today);
    const nowMin = today.getHours() * 60 + today.getMinutes();
    // A period without a time is over once a later one's attendance is in today, or the day is done.
    const marked = { latest: Math.max(0, ...records.map((r) => Number(r.period) || 0)) };
    const over = (p: (typeof slots)[number]) => {
      const end = minutesOf(endOf(p)) ?? minutesOf(startOf(p));
      return end != null ? end <= nowMin : !aheadToday(p, nowMin, marked);
    };
    if (inTerm) {
      for (const p of slots) {
        const period = p.period.replace(/\D/g, '');
        if (rows.some((r) => r.code === p.subjectCode && r.period === period)) continue;
        if (isToday && !over(p)) continue;
        rows.push({
          key: `t-${p.period}-${p.subjectCode}`,
          period,
          time: startOf(p),
          code: p.subjectCode,
          title: byCode.get(p.subjectCode)?.title ?? courseTitle(p.subjectTitle, p.subjectCode),
          component: p.type ?? '',
          state: 'not-taken',
        });
      }
    }
    return rows.sort((a, b) => (Number(a.period) || 99) - (Number(b.period) || 99) || a.code.localeCompare(b.code));
  }, [byDate, byCode, timetable, firstClassDate, today, holidays]);
  const dayRows = useMemo(() => rowsOf(pickedDate), [rowsOf, pickedDate]);

  const counts = dayRows.reduce(
    (n, r) => ({ ...n, [r.state]: n[r.state] + 1 }),
    { present: 0, absent: 0, 'not-taken': 0 } as Record<RowState, number>,
  );

  // The shown month in two numbers.
  const monthTotals = useMemo(() => {
    const prefix = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
    let present = 0;
    let absent = 0;
    for (const c of classes) {
      if (!c.date.startsWith(prefix)) continue;
      if (c.present) present++;
      else absent++;
    }
    return { present, absent };
  }, [classes, month]);

  if (classes.length === 0) {
    return (
      <section className="page-in">
        <PageHeader title="History" sub={<TermLine term={termText(snapshot?.term)} />} />
        <Empty icon={ClockCounterClockwise} title="No day-by-day records yet.">
          History is read from each course&rsquo;s attendance register in the ERP, one page per course, on every sync.
          It fills in once the ERP has recorded a class this semester.
        </Empty>
      </section>
    );
  }

  const pickedDay = new Date(`${pickedDate}T00:00:00`);
  const pickedHoliday = holidayOn(holidays, pickedDate);

  return (
    <div className="page-in">
      <PageHeader title="History" sub={<TermLine term={termText(snapshot?.term)} />} />

      <div className="mt-7 grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-10">
        <section aria-label="Attendance calendar" className="card self-start p-4 sm:p-6">
          <MonthCalendar
            month={month}
            onMonthChange={setMonth}
            label="Days of the attendance calendar"
            renderDay={(date) => {
              const key = dayKey(date);
              const records = byDate.get(key);
              const t = toneOf(records);
              const off = holidayOn(holidays, key);
              const isToday = key === dayKey(today);
              const selected = key === pickedDate;
              // One dot per period, in period order, exactly as the day's list reads.
              const rows = records ? rowsOf(key) : [];
              const notTaken = rows.filter((r) => r.state === 'not-taken').length;
              const summary = records
                ? `${records.filter((r) => r.present).length} of ${records.length} attended${notTaken ? `, ${notTaken} not taken` : ''}`
                : off
                  ? `holiday${off.name ? `, ${off.name}` : ''}`
                  : 'no classes recorded';
              const n = rows.length;
              // Phones fold a long day into two rows; wider cells keep one.
              const dots = { '--n': n, '--m': n > 5 ? Math.ceil(n / 2) : n } as React.CSSProperties;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  aria-label={`${date.getDate()} ${MONTHS[date.getMonth()]}: ${summary}`}
                  disabled={t === 'empty'}
                  onClick={() => setPicked(key)}
                  className={cn(
                    dayCellClass,
                    'gap-1.5',
                    CELL_TONE[t],
                    off && t === 'empty' && 'hatch',
                    isToday && 'underline decoration-2 underline-offset-4',
                    selected && '!shadow-[inset_0_0_0_2px_var(--color-fg)]',
                  )}
                >
                  {date.getDate()}
                  {n > 0 && (
                    <span
                      style={dots}
                      className={cn(
                        'grid max-w-full grid-cols-[repeat(var(--m),auto)] justify-center sm:grid-cols-[repeat(var(--n),auto)]',
                        n > 6 ? 'gap-[2px]' : 'gap-[2.5px]',
                      )}
                      aria-hidden
                    >
                      {rows.map((r) => (
                        <span key={r.key} className={cn('rounded-full', n > 6 ? 'size-[4px]' : 'size-[4.5px]', DOT[r.state])} />
                      ))}
                    </span>
                  )}
                </button>
              );
            }}
          />

          <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <ul className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px] text-fg-2" aria-label="Legend">
              <li className="inline-flex items-center gap-1.5">
                <span className="h-[7px] w-[7px] rounded-full bg-safe" aria-hidden /> attended
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className="h-[7px] w-[7px] rounded-full bg-det" aria-hidden /> missed
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className={cn('h-[7px] w-[7px] rounded-full', DOT['not-taken'])} aria-hidden /> not taken
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className="h-3.5 w-3.5 rounded-[5px] bg-cond/25" aria-hidden /> missed some
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className="h-3.5 w-3.5 rounded-[5px] hair" aria-hidden /> nothing recorded
              </li>
            </ul>
            <p className="text-[12.5px] text-fg-3 tnum">
              {MONTHS[month.getMonth()]}: {monthTotals.present} attended · {monthTotals.absent} missed
            </p>
          </div>
        </section>

        <section className="self-start" aria-label={`Periods on ${pickedDate}`}>
          <h2 className="h2 text-[22px]">{pickedDay.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            <span data-tone="safe" className="chip tnum">
              {counts.present} attended
            </span>
            <span data-tone={counts.absent > 0 ? 'detained' : 'none'} className="chip tnum">
              {counts.absent} missed
            </span>
            {counts['not-taken'] > 0 && (
              <span data-tone="none" className="chip tnum">
                {counts['not-taken']} not taken
              </span>
            )}
          </div>
          {pickedHoliday && (
            <p className="hatch mt-4 rounded-[14px] px-3.5 py-2.5 text-[13.5px] font-medium text-fg-2 hair">
              Holiday{pickedHoliday.name ? `: ${pickedHoliday.name}` : ''}. Periods the register skipped don&rsquo;t count as not taken.
            </p>
          )}
          {dayRows.length === 0 ? (
            <p className="mt-5 text-[14px] text-fg-3">No classes were recorded on this day.</p>
          ) : (
            <ol className="card mt-4 px-4">
              {dayRows.map((r, i) => (
                <li key={r.key} data-tone={STATE[r.state].tone} className={cn('flex items-center justify-between gap-3 py-3.5', i > 0 && 'hair-t')}>
                  <span className="flex min-w-0 items-center gap-3.5">
                    <span className="figure w-6 shrink-0 text-center text-[17px] text-fg-2">{r.period || '—'}</span>
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] font-semibold">{r.title}</span>
                      <span className="block truncate text-[12px] text-fg-3">
                        <span className="mono">{r.code}</span>
                        {r.component ? ` · ${COMPONENT_LABELS[r.component as ComponentKey] ?? r.component}` : ''}
                        {r.time ? ` · ${clockOf(r.time)}` : ''}
                      </span>
                    </span>
                  </span>
                  <span className="chip shrink-0">
                    <span className="dot" aria-hidden />
                    {STATE[r.state].label}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <Footnote className="mt-5">
            Read from the ERP&rsquo;s class registers. &ldquo;Not taken&rdquo; is a timetable period the register never
            recorded, so the class did not happen.
          </Footnote>
        </section>
      </div>
    </div>
  );
}
