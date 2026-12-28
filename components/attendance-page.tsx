'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowsClockwise, ClockCounterClockwise } from '@/components/icons';
import { CoursesIcon } from '@/components/nav-icons';
import { useStoreData, useSyncStatus, type Linked } from '@/components/store';
import { SignIn, FirstLink } from '@/components/gate';
import { CourseRow } from '@/components/course';
import { UpNext } from '@/components/up-next';
import { useCourseInfo } from '@/components/faculty';
import { useIntro } from '@/components/motion';
import { Sheet } from '@/components/overlay';
import { LinkForm } from '@/components/link-form';
import { BootScreen, LoadError } from '@/components/states';
import { Empty, Footnote, Notice, PageHeader, TermLine } from '@/components/page';
import { deltaOf, markedOn, nextClassOf, summarize, type CourseSummary } from '@/lib/insights';
import { dayOf, holidayOn, roomOn } from '@/lib/prefs';
import { instructionEnd, lastTeachingWeekday, teachingWeekdays } from '@/lib/program';
import { ago, useNow } from '@/lib/time';
import { termText } from '@/lib/terms';

/** Phone-only: History lives under More in the dock, so the Attendance screen gets a one-tap way in. */
const HISTORY_SHORTCUT = (
  <Link href="/history" className="btn btn-secondary btn-sm press -my-px shrink-0 !gap-1.5 !px-3 lg:!hidden">
    <ClockCounterClockwise size={16} aria-hidden /> History
  </Link>
);

export default function AttendancePage() {
  const store = useStoreData();
  if (store.phase === 'boot') return <BootScreen />;
  if (store.phase === 'signed-out') return <SignIn />;
  if (store.phase === 'error' && !store.snapshot) return <LoadError message={store.loadError} onRetry={store.refresh} />;
  if (store.accounts.length === 0) return <FirstLink />;
  return <Attendance />;
}

function Attendance() {
  const { snapshot, settings, seen, markSeen, activeAccount, accounts, onLinked, holidays, roomChanges, timetable, timings, lastInstructionDay } = useStoreData();
  const now = useNow(60_000);
  const intro = useIntro();
  const [repairing, setRepairing] = useState(false);

  const subjects = useMemo(() => snapshot?.attendance ?? [], [snapshot]);
  const summaries = useMemo(() => subjects.map((s) => summarize(s, settings, timetable)), [subjects, settings, timetable]);
  const byCode = useMemo(() => new Map<string, CourseSummary>(summaries.map((s) => [s.code, s])), [summaries]);
  const ownTargets = summaries.filter((s) => s.target !== settings.target || settings.courseTargets[s.code] != null).length;
  const onSeen = useCallback((code: string) => markSeen(code), [markSeen]);
  const { faculty, factsOf, photos } = useCourseInfo();
  /** The last instruction day in use (picked on Forecast, or a trimester's estimate): no classes after it. */
  const todayKey = dayOf(new Date(now));
  const lastDay = useMemo(
    () =>
      instructionEnd({
        saved: lastInstructionDay,
        program: snapshot?.program,
        classDates: snapshot?.classes?.map((c) => c.date),
        today: todayKey,
        holidays,
        lastWeekday: lastTeachingWeekday(timetable),
        weekdays: teachingWeekdays(timetable),
      }).day,
    [lastInstructionDay, snapshot, todayKey, holidays, timetable],
  );
  /** Saved holidays and the days after the last instruction day: Up next and each course's next class skip them. */
  const off = useCallback((d: Date) => holidayOn(holidays, dayOf(d)) != null || (lastDay != null && dayOf(d) > lastDay), [holidays, lastDay]);
  const todayHoliday = holidayOn(holidays, dayOf(new Date(now)));
  /** Today's classes the registers hold: a period without a time is behind once they pass it. */
  const marked = useMemo(() => markedOn(snapshot?.classes, new Date(now)), [snapshot, now]);

  // Arriving from the timetable or Up next: bring the course into view and mark it.
  useEffect(() => {
    const go = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id.startsWith('course-')) return;
      const el = document.getElementById(id);
      if (!el) return;
      el.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    };
    go();
    window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, [summaries.length]);

  const termLabel = termText(snapshot?.term);
  const label = activeAccount?.label ?? (accounts.length > 1 ? activeAccount?.universityId : null);
  const sub = (
    <TermLine term={termLabel}>
      {label && <span className="text-fg-3">Showing {label}</span>}
    </TermLine>
  );

  if (!snapshot) {
    return (
      <div className="page-in mx-auto max-w-[620px]">
        <PageHeader title="Attendance" />
        {activeAccount?.needsPassword ? (
          <RepairNotice message={activeAccount.lastError?.message} onRepair={() => setRepairing(true)} />
        ) : (
          <FirstSync />
        )}
        <RepairSheet open={repairing} onClose={() => setRepairing(false)} universityId={activeAccount?.universityId} onLinked={onLinked} />
      </div>
    );
  }

  return (
    <div className="page-in">
      <PageHeader title="Attendance" sub={sub} aside={HISTORY_SHORTCUT} />

      {(activeAccount?.needsPassword || snapshot.issues?.attendance) && (
        <div className="mt-6 flex flex-col gap-3">
          {activeAccount?.needsPassword && <RepairNotice message={activeAccount.lastError?.message} onRepair={() => setRepairing(true)} />}
          {snapshot.issues?.attendance && (
            <RegisterDown message={snapshot.issues.attendance} asOf={summaries.length > 0 ? snapshot.attendanceSyncedAt : null} now={now} />
          )}
        </div>
      )}

      {summaries.length > 0 && !settings.hideUpNext && (
        <UpNext
          timetable={timetable}
          marked={marked}
          timingsKnown={timings.source !== 'none'}
          subjects={subjects}
          summaries={byCode}
          settings={settings}
          now={now}
          faculty={faculty}
          photos={photos}
          off={off}
          todayHoliday={todayHoliday}
          roomChanges={roomChanges}
        />
      )}

      <section aria-label="Courses" className="mt-10 lg:mt-12">
        {summaries.length === 0 ? (
          !snapshot.issues?.attendance && (
            <Empty
              icon={CoursesIcon}
              title={`The ERP shows no attendance for ${termLabel || 'this term'}.`}
              action={
                <Link href="/settings#semester" className="btn btn-secondary btn-sm press">
                  Look at another semester
                </Link>
              }
            >
              Courses appear here once classes are marked.
            </Empty>
          )
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 className="h2">
                Courses <span className="font-sans text-[15px] font-medium tracking-normal text-fg-3 tnum">{summaries.length}</span>
              </h2>
              <p className="text-[13px] text-fg-2">
                Budgets aim at <span className="font-semibold text-fg tnum">{settings.target}%</span>
                {ownTargets > 0 && <span className="tnum">, {ownTargets} with their own</span>}{' '}
                <Link href={ownTargets > 0 ? "/settings#course-targets" : "/settings#target"} className="link ml-1">
                  Change
                </Link>
              </p>
            </div>
            <div className="grid items-start gap-3 md:grid-cols-2 lg:gap-4">
              {subjects.map((s, i) => {
                const next = nextClassOf(s.code, timetable, new Date(now), off, marked);
                const nextDate = next ? new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate() + next.inDays) : null;
                const nextRoom = next && nextDate ? roomOn(roomChanges, next.period.room) : null;
                return (
                <CourseRow
                  key={s.code}
                  subject={s}
                  summary={summaries[i]}
                  settings={settings}
                  delta={deltaOf(s, seen)}
                  next={next && nextRoom ? { ...next, period: { ...next.period, room: nextRoom.room }, moved: nextRoom.moved } : next}
                  onSeen={onSeen}
                  countUp={intro}
                  index={i}
                  faculty={faculty[s.code]}
                  facts={factsOf(s.code)}
                  photos={photos}
                />
                );
              })}
            </div>
            <Footnote>
              The same percentage the ERP gives each course: lecture and tutorial count 100, practical 50, skilling 25, rounded up.
            </Footnote>
          </>
        )}
      </section>
      <RepairSheet open={repairing} onClose={() => setRepairing(false)} universityId={activeAccount?.universityId} onLinked={onLinked} />
    </div>
  );
}

/** Nothing synced for this account yet: the first sync, running or to start (the one part of the screen that follows the sync status). */
function FirstSync() {
  const { forceSync } = useStoreData();
  const { sync } = useSyncStatus();
  return (
    <Empty
      icon={ArrowsClockwise}
      title={
        sync.running ? (
          <span>
            Signing into the ERP and pulling your data
          </span>
        ) : (
          'Nothing synced for this account yet.'
        )
      }
      action={
        !sync.running && (
          <button type="button" className="btn btn-primary press" onClick={() => void forceSync()}>
            <ArrowsClockwise size={18} aria-hidden /> Sync now
          </button>
        )
      }
    >
      {sync.running ? 'The first sync takes about 20 seconds.' : (sync.message ?? 'Sync now to pull it from the ERP.')}
    </Empty>
  );
}

/** The ERP's attendance register itself is failing (on KL's side); say so instead of showing an empty term. */
function RegisterDown({ message, asOf, now }: { message: string; asOf: string | null; now: number }) {
  return (
    <Notice role="status" title="KL ERP’s attendance register is down">
      {message}{' '}
      {asOf
        ? `These numbers are from ${ago(asOf, now)}. Attenly refreshes them once the register works again.`
        : 'Attenly checks again on every sync and fills this in once the register works again.'}
    </Notice>
  );
}

function RepairNotice({ message, onRepair }: { message?: string | null; onRepair: () => void }) {
  return (
    <Notice
      title={message ?? 'Syncing is paused until you enter your ERP password again.'}
      action={
        <button type="button" onClick={onRepair} className="btn btn-primary btn-sm press">
          Enter password
        </button>
      }
      className="mt-6 first:mt-0"
    />
  );
}

function RepairSheet({
  open,
  onClose,
  universityId,
  onLinked,
}: {
  open: boolean;
  onClose: () => void;
  universityId?: string;
  onLinked: (linked: Linked) => Promise<void>;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Enter your ERP password">
      {open && universityId && (
        <LinkForm
          mode="repair"
          universityId={universityId}
          onLinked={(linked) => {
            onClose();
            void onLinked(linked);
          }}
        />
      )}
    </Sheet>
  );
}
