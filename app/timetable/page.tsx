'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { TimetableIcon } from '@/components/nav-icons';
import { dayOf, holidayOn } from '@/lib/prefs';
import { useStoreData } from '@/components/store';
import { DataGate } from '@/components/states';
import { defaultDayOf, WEEK_ORDER } from '@/components/day-strip';
import { Empty, PageHeader, TermLine } from '@/components/page';
import { CalendarButton } from '@/components/calendar-export';
import { FillWindow } from '@/components/fill-window';
import { pctText as shownPct } from '@/lib/math';
import { courseTitle, endOf, minutesOf, startOf, summarize, WEEK, type CourseSummary } from '@/lib/insights';
import { courseHues } from '@/lib/hues';
import type { TimetableDay } from '@/lib/erp/parsers';
import { useNow } from '@/lib/time';
import { termText } from '@/lib/terms';
import { blocksOf, budgetShort, periodRows, type Block, type Row } from '@/lib/timetable-week';
import { DayAgenda, Legend, WeekGrid, WeekMap, weekDates, type Course } from '@/components/timetable-views';

export default function TimetablePage() {
  return (
    <DataGate title="Timetable">
      <Timetable />
    </DataGate>
  );
}

/* ------------------------------------------------------------------ */
/* The screen                                                          */
/* ------------------------------------------------------------------ */

function Timetable() {
  const { snapshot, settings, holidays, roomChanges, timetable: timed } = useStoreData();
  const now = useNow(60_000);
  const date = useMemo(() => new Date(now), [now]);
  // With class timings applied: a period no one gave a time shows none.
  const timetable: TimetableDay[] = timed;
  const days = useMemo(
    () => WEEK_ORDER.filter((d) => (timetable.find((t) => t.day === d)?.periods.length ?? 0) > 0),
    [timetable],
  );
  const summaries = useMemo(() => {
    const m = new Map<string, CourseSummary>();
    for (const s of snapshot?.attendance ?? []) m.set(s.code, summarize(s, settings));
    return m;
  }, [snapshot, settings]);

  const all = useMemo(() => timetable.flatMap((d) => d.periods), [timetable]);
  const hues = useMemo(() => courseHues(all.map((p) => p.subjectCode)), [all]);
  const courses: Course[] = useMemo(() => {
    const seen = new Map<string, Course>();
    for (const p of all) {
      const c = seen.get(p.subjectCode);
      if (c) {
        c.perWeek++;
        continue;
      }
      const s = summaries.get(p.subjectCode);
      seen.set(p.subjectCode, {
        code: p.subjectCode,
        title: s?.title ?? courseTitle(p.subjectTitle, p.subjectCode),
        hue: hues.get(p.subjectCode) ?? 260,
        // Settings → Exact percentages prints two decimals; the band and budget still follow the ERP's figure.
        pct: (settings.exactPct ? s?.exact : s?.pct) ?? null,
        pctText: settings.exactPct ? shownPct(s?.exact ?? 0, settings.pctDecimals) : String(s?.pct ?? ''),
        status: s?.status ?? null,
        budget: budgetShort(s),
        perWeek: 1,
      });
    }
    return [...seen.values()].sort((a, b) => b.perWeek - a.perWeek || a.title.localeCompare(b.title));
  }, [all, summaries, hues, settings.exactPct, settings.pctDecimals]);
  const byCode = useMemo(() => new Map(courses.map((c) => [c.code, c])), [courses]);

  /** Every period number the week uses, with a gap row wherever numbers skip (a break). */
  const rows: Row[] = useMemo(() => periodRows(all), [all]);

  const blocksByDay = useMemo(() => {
    const m = new Map<string, Block[]>();
    for (const d of days) m.set(d, blocksOf(d, timetable.find((t) => t.day === d)?.periods ?? []));
    return m;
  }, [days, timetable]);

  const today = WEEK[date.getDay()];
  const dates = useMemo(() => weekDates(date, days.includes('Sun')), [date, days]);
  const [picked, setPicked] = useState<string | null>(null);
  const day = picked && days.includes(picked) ? picked : defaultDayOf(days, date);

  // Hover lights a course for a moment; a tap or click pins it.
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const lit = hover ?? pinned;

  // Deep link from a course's "Next class": ?day=Tue#slot-Tue-P3
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('day');
    // Read once after hydration; the server render can't see the query.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (q && WEEK_ORDER.includes(q)) setPicked(q);
    const hash = window.location.hash.slice(1);
    if (hash.startsWith('slot-')) {
      requestAnimationFrame(() => {
        const el = [...document.querySelectorAll<HTMLElement>(`[data-slots~="${CSS.escape(hash)}"]`)].find((x) => x.offsetParent);
        if (!el) return;
        el.scrollIntoView({ block: 'center' });
        const target = el.matches('a') ? el : (el.querySelector<HTMLElement>('a') ?? el);
        target.classList.add('flash');
      });
    }
  }, []);

  const nowMin = date.getHours() * 60 + date.getMinutes();
  const liveOf = (d: string, b: Block) => {
    if (d !== today) return false;
    const s = minutesOf(startOf(b.periods[0]));
    const e = minutesOf(endOf(b.periods[b.periods.length - 1]));
    return s != null && e != null && s <= nowMin && nowMin < e;
  };
  const term = termText(snapshot?.term);

  if (days.length === 0) {
    return (
      <section className="page-in">
        <PageHeader title="Timetable" sub={<TermLine term={term} />} />
        <Empty icon={TimetableIcon} title="The ERP has no timetable for this semester.">
          It shows up here after the next sync once your department publishes it.{' '}
          <Link href="/settings#semester" className="link">
            Look at another semester
          </Link>
        </Empty>
      </section>
    );
  }

  return (
    <div className="page-in" data-focus={lit ?? undefined}>
      {/* Phones: the week's pattern picks a day, then that day on a rail. */}
      <div className="lg:hidden">
        <PageHeader title="Timetable" sub={<TermLine term={term} />} actions={<CalendarButton />} />

        <Legend
          courses={courses}
          lit={lit}
          pinned={pinned}
          onHover={setHover}
          onPin={(code) => setPinned((p) => (p === code ? null : code))}
        />

        <WeekMap
          days={days}
          value={day}
          onChange={setPicked}
          rows={rows}
          timetable={timetable}
          hues={hues}
          dates={dates}
          today={today}
          lit={lit}
          holidays={holidays}
        />
        <DayAgenda
          day={day}
          date={dates.get(day)!}
          isToday={day === today}
          blocks={blocksByDay.get(day) ?? []}
          byCode={byCode}
          lit={lit}
          liveOf={(b) => liveOf(day, b)}
          holiday={holidayOn(holidays, dayOf(dates.get(day)!))}
          roomChanges={roomChanges}
        />
      </div>

      {/*
        Desktop: the whole week on one screen. The rows share the window's height, so it fits
        without scrolling at any window size or zoom; text never shrinks to get there.
      */}
      <FillWindow className="hidden lg:grid lg:grid-cols-[minmax(0,1fr)] lg:grid-rows-[auto_auto_1fr]">
        <PageHeader title="Timetable" sub={<TermLine term={term} />} actions={<CalendarButton />} className="lg:!pt-4" />
        <Legend
          courses={courses}
          lit={lit}
          pinned={pinned}
          onHover={setHover}
          onPin={(code) => setPinned((p) => (p === code ? null : code))}
        />
        <WeekGrid
          days={days}
          rows={rows}
          blocksByDay={blocksByDay}
          byCode={byCode}
          dates={dates}
          today={today}
          lit={lit}
          liveOf={liveOf}
          holidays={holidays}
          roomChanges={roomChanges}
        />
      </FillWindow>
    </div>
  );
}
