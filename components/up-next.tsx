'use client';

import Link from 'next/link';
import type { MouseEvent } from 'react';
import { ArrowRight, CalendarX, ChalkboardTeacher, CheckCircle, Clock, MapPin, XCircle } from '@/components/icons';
import { cn } from './cn';
import { FULL_DAY } from './day-strip';
import type { Settings } from './store';
import { Teachers } from './teacher-card';
import { COMPONENT_LABELS, countOf, pctText, statusOf, targetOf, type ComponentKey, type PctDecimals, type Status, type SubjectAttendance } from '@/lib/math';
import { agendaOf, clockOf, courseTitle, endOf, localDayKey, minutesOf, skipCall, startOf, type CourseSummary, type DayOff, type Marked, type SkipCall } from '@/lib/insights';
import { roomOn, type Holiday, type RoomChange } from '@/lib/prefs';
import type { TimetableDay, TimetablePeriod } from '@/lib/erp/parsers';
import type { FacultyMap } from '@/lib/faculty';

const dateFmt = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
/** After a weekday's own name ("Monday"), the date alone: "30 Nov", not "Mon, 30 Nov". */
const plainDateFmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });

interface Call {
  tone: Status | 'none';
  skippable: boolean;
  head: string;
  sub: string;
  chip: string;
}

function callFor(call: SkipCall | null, k: ComponentKey, target: number, decimals: PctDecimals = 0): Call {
  if (!call || call.now == null) {
    return { tone: 'none', skippable: false, head: 'Not counted yet', sub: 'No classes of this course are on the ERP yet.', chip: 'Not counted' };
  }
  // Settings → Exact percentages: the sentences quote one or two decimals, and the call goes by the exact figure (lib/insights skipCall).
  const nowText = decimals > 0 && call.exactNow != null ? pctText(call.exactNow, decimals) : String(call.now);
  const afterText = decimals > 0 && call.exactAfter != null ? pctText(call.exactAfter, decimals) : String(call.after);
  if (call.skippable) {
    return {
      tone: 'safe',
      skippable: true,
      head: 'Skippable',
      sub: `Miss it and you’d still show ${afterText}%.`,
      chip: 'Skippable',
    };
  }
  if (call.now >= target) {
    return {
      tone: statusOf(call.after) === 'safe' ? 'condonation' : (statusOf(call.after) ?? 'condonation'),
      skippable: false,
      head: 'Go to this one',
      sub: `Missing it drops you to ${afterText}%, under ${target}%.`,
      chip: 'Attend',
    };
  }
  const tone = statusOf(call.now) ?? 'detained';
  return {
    tone,
    skippable: false,
    head: 'Go to this one',
    sub:
      call.needed != null && Number.isFinite(call.needed)
        ? `You’re at ${nowText}%: ${countOf(call.needed, k)} in a row gets you to ${target}%.`
        : `You’re at ${nowText}%: every class counts from here.`,
    chip: 'Attend',
  };
}

function untilLabel(p: TimetablePeriod, inDays: number, day: string, now: Date, date: Date, marked?: Marked): string {
  if (inDays === 0) {
    const start = minutesOf(startOf(p));
    // No time for it: the last class marked today says where the day has got to.
    if (start == null) return marked && marked.latest > 0 ? `Today, after period ${marked.latest}` : 'Today';
    const mins = start - (now.getHours() * 60 + now.getMinutes());
    if (mins < 60) return `Starts in ${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `Starts in ${h} h${m ? ` ${m} min` : ''}`;
  }
  if (inDays === 1) return 'Tomorrow';
  return inDays < 7 ? FULL_DAY[day] : dateFmt.format(date);
}

function TimeFigure({ hhmm, className }: { hhmm: string; className?: string }) {
  const [t, ap] = clockOf(hhmm).split(' ');
  return (
    <span className={cn('figure inline-flex items-baseline', className)}>
      {t || hhmm}
      {ap && <span className="ml-1.5 font-sans text-[0.36em] font-semibold uppercase tracking-[0.02em] text-fg-2">{ap}</span>}
    </span>
  );
}

/**
 * The course is on this same screen, and Next.js changes the address without the browser's
 * hashchange, which is what brings its card into view and opens its plan. So a plain click does
 * both here (pushState is the router's own way to add to the address); a click for a new tab is
 * left to the link, and that page reads the hash as it loads.
 */
function showCourse(e: MouseEvent<HTMLAnchorElement>, code: string) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  const hash = `#course-${code}`;
  if (window.location.hash !== hash) window.history.pushState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/**
 * The first day with classes still ahead, each class with the one call that
 * matters: can it be skipped and still hold the target? Every call assumes the
 * rest of that course's classes are attended, like the budgets on the cards.
 */
export function UpNext({
  timetable,
  subjects,
  summaries,
  settings,
  now,
  faculty,
  photos,
  off,
  todayHoliday,
  roomChanges,
  marked,
  timingsKnown = true,
}: {
  /** The timetable with class timings applied (store.timetable). */
  timetable: TimetableDay[];
  subjects: SubjectAttendance[];
  summaries: Map<string, CourseSummary>;
  settings: Settings;
  now: number;
  /** Who teaches each course and class type, when known. */
  faculty?: FacultyMap;
  /** KL's staff photos, by teacher. */
  photos?: Record<string, string>;
  /** Saved holidays: those days are skipped. */
  off?: DayOff;
  /** Today's holiday, said in a line of its own. */
  todayHoliday?: Holiday | null;
  roomChanges?: RoomChange[];
  /** Today's classes the registers hold: a period without a time is behind once they pass it. */
  marked?: Marked;
  /** Whether the account has class timings (saved, or its programme's); false shows "Add timings". */
  timingsKnown?: boolean;
}) {
  const date = new Date(now);
  const agenda = agendaOf(timetable, date, off, marked);
  if (!agenda) return null;
  const rows = agenda.periods.map((p) => {
    const k: ComponentKey = p.type ?? 'L';
    const subj = subjects.find((s) => s.code === p.subjectCode);
    // The course's other classes on this card count as attended: the call is about missing this one.
    const sameDay: Partial<Record<ComponentKey, number>> = {};
    for (const o of agenda.periods) {
      if (o === p || o.subjectCode !== p.subjectCode) continue;
      const ok: ComponentKey = o.type ?? 'L';
      sameDay[ok] = (sameDay[ok] ?? 0) + 1;
    }
    const skip = subj ? skipCall(subj, settings, k, sameDay) : null;
    const call = callFor(skip, k, skip?.target ?? targetOf(settings, p.subjectCode), settings.exactPct ? settings.pctDecimals : 0);
    const who = faculty?.[p.subjectCode]?.[k] ?? '';
    const where = roomOn(roomChanges, p.room);
    return { p, k, call, who, where, title: summaries.get(p.subjectCode)?.title ?? courseTitle(p.subjectTitle, p.subjectCode) };
  });
  const [first, ...rest] = rows;
  /** A class on the card has no time: say how the card moves on, and where to add times. */
  const untimed = rows.some((r) => !startOf(r.p));
  const noneTimed = untimed && !timingsKnown && rows.every((r) => !startOf(r.p));
  const dayWord = agenda.inDays === 0 ? 'Today' : agenda.inDays === 1 ? 'Tomorrow' : FULL_DAY[agenda.day];
  const left = agenda.inDays === 0 ? `${rows.length} more ${rows.length === 1 ? 'class' : 'classes'}` : `${rows.length} ${rows.length === 1 ? 'class' : 'classes'}`;

  return (
    <section
      aria-label="Up next"
      data-tone={first.call.tone}
      className="card rise mt-7 lg:mt-9"
    >
      <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="p-5 lg:p-7">
          <p className="flex flex-wrap items-center gap-x-2 text-[13px] font-semibold text-fg-2">
            <span className="text-fg">Up next</span>
            <span aria-hidden>·</span>
            <span>{untilLabel(first.p, agenda.inDays, agenda.day, date, agenda.date, marked)}</span>
          </p>
          {untimed && (
            <p className="mt-2 text-[13px] leading-relaxed text-fg-2 pretty" data-testid="untimed-note">
              <Clock size={14} aria-hidden className="mr-1.5 inline-block align-[-2px]" />
              {noneTimed ? 'Class times aren’t known for your section yet.' : 'Some periods have no time yet.'} Up next moves on as each class’s attendance is marked.{' '}
              <Link href="/settings#timings" className="link whitespace-nowrap font-semibold">
                Add timings
              </Link>
            </p>
          )}
          {todayHoliday && (
            <p className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-fg-2">
              <CalendarX size={14} aria-hidden /> Today is a holiday{todayHoliday.name ? `: ${todayHoliday.name}` : ''}.
            </p>
          )}
          <div className="mt-4">
            {startOf(first.p) ? (
              <TimeFigure hhmm={startOf(first.p)} className="text-[52px] lg:text-[64px]" />
            ) : (
              <span className="figure text-[44px]">{first.p.period.replace(/^P/, 'Period ')}</span>
            )}
          </div>
          <Link href={`/#course-${first.p.subjectCode}`} onClick={(e) => showCourse(e, first.p.subjectCode)} className="group mt-3 block">
            <h2 className="text-[21px] font-semibold leading-snug tracking-[-0.015em] group-hover:underline group-hover:decoration-white/30 pretty">
              {first.title}
            </h2>
          </Link>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[14px] text-fg-2">
            <span>{COMPONENT_LABELS[first.k]}</span>
            {first.where.room && (
              <span className={cn('inline-flex items-center gap-1', first.where.moved && 'moved')}>
                <MapPin size={14} aria-hidden /> {first.where.room}
                {first.where.moved && <span className="sr-only"> (room changed)</span>}
              </span>
            )}
            {endOf(first.p) && <span className="tnum">until {clockOf(endOf(first.p))}</span>}
            {first.who && (
              <span className="inline-flex min-w-0 items-center gap-1">
                <ChalkboardTeacher size={14} aria-hidden className="shrink-0" />
                <span className="sr-only">with </span>
                <span className="min-w-0">
                  <Teachers names={first.who} photos={photos} />
                </span>
              </span>
            )}
          </p>
          <div className="mt-5 rounded-[18px] bg-tone/10 p-4 ring-1 ring-inset ring-tone/25">
            <p className="flex items-center gap-2 text-[18px] font-semibold text-tone">
              {first.call.skippable ? <CheckCircle size={22} weight="fill" aria-hidden /> : <XCircle size={22} weight="fill" aria-hidden />}
              {first.call.head}
            </p>
            <p className="mt-1 text-[14px] text-fg-2 pretty">{first.call.sub}</p>
          </div>
        </div>

        <div className="flex flex-col p-5 pt-0 lg:border-l lg:border-line lg:p-7">
          <div className="flex items-baseline justify-between gap-3 hair-t pt-4 lg:pt-0 lg:!shadow-none">
            <p className="text-[15px] font-semibold">
              {dayWord} <span className="font-normal text-fg-2">{(agenda.inDays > 1 ? plainDateFmt : dateFmt).format(agenda.date)}</span>
            </p>
            <p className="text-[13px] text-fg-3 tnum">{left}</p>
          </div>
          <ol className="mt-2 flex-1">
            {[first, ...rest].map((r, i) => (
              <li key={`${r.p.period}-${r.p.subjectCode}`} data-tone={r.call.tone} className={cn('flex items-center gap-3 py-2.5 lg:py-1.5', i > 0 && 'hair-t')}>
                <span className="clock w-[calc(62em/13)] shrink-0 whitespace-nowrap text-[13px] text-fg-2">{clockOf(startOf(r.p)) || r.p.period}</span>
                <span className="min-w-0 flex-1">
                  <span className={cn('block truncate text-[14px] font-medium leading-snug', i === 0 && 'text-fg')}>{r.title}</span>
                  <span className="block truncate text-[12px] text-fg-3">
                    {COMPONENT_LABELS[r.k]}
                    {r.where.room ? (
                      <>
                        {' · '}
                        <span className={r.where.moved ? 'moved' : undefined}>{r.where.room}</span>
                      </>
                    ) : null}
                    {r.who ? (
                      <>
                        {' · '}
                        <Teachers names={r.who} photos={photos} />
                      </>
                    ) : null}
                  </span>
                </span>
                <span className="chip shrink-0">
                  {r.call.chip}
                </span>
              </li>
            ))}
          </ol>
          <Link href={`/plan?day=${agenda.day}&date=${localDayKey(agenda.date)}`} className="press mt-3 inline-flex items-center gap-1.5 self-start rounded-full text-[13px] font-semibold text-fg-2 hover:text-fg">
            Plan the whole day <ArrowRight size={14} weight="bold" aria-hidden />
          </Link>
        </div>
      </div>
    </section>
  );
}
