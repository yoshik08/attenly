'use client';

import { useMemo, useState } from 'react';
import { ArrowsClockwise, Calculator, GraduationCap } from '@/components/icons';
import { useStoreData, useSyncStatus } from '@/components/store';
import { DataGate } from '@/components/states';
import { Figure } from '@/components/motion';
import { Empty, Footnote, PageHeader } from '@/components/page';
import { cn } from '@/components/cn';
import { EstimateCgpa } from '@/components/estimate-cgpa';
import { useRecord } from '@/components/records';
import { awaitingResults, computeCGPA, groupBySemester, type GradeRow } from '@/lib/gpa';
import { courseTitle } from '@/lib/insights';
import { olderPendingTerms } from '@/lib/estimate';
import type { GradeDetail } from '@/lib/erp/records-parse';
import { ErpSummary, SemesterSection, Unclassified, listOf, type DetailOf, part, sgpaText, sectionId } from '@/components/cgpa-grades';

const detailKey = (code: string, year: string, sem: string) => `${code.trim().toUpperCase()}|${part(year)}|${part(sem)}`;

export default function CgpaPage() {
  return (
    <DataGate title="CGPA">
      <Cgpa />
    </DataGate>
  );
}

/** "Odd Sem" + "2025-2026" → "Odd 25–26" for a bar label. */
function shortTerm(semester: string, year: string) {
  const sem = semester.replace(/\s*sem(ester)?\s*/i, '').trim() || semester;
  const m = /(\d{2})(\d{2})\s*[-–/]\s*(?:\d{2})?(\d{2})/.exec(year);
  return m ? `${sem} ${m[2]}–${m[3]}` : `${sem} ${year}`;
}

/** No grades yet: sync now to look again (the only part of the page that follows the sync status). */
function CheckNow() {
  const { forceSync } = useStoreData();
  const { sync } = useSyncStatus();
  return (
    <button type="button" className="btn btn-secondary press" disabled={sync.running} onClick={() => void forceSync()}>
      <ArrowsClockwise size={18} className={sync.running ? 'spin' : ''} aria-hidden />
      {sync.running ? 'Syncing…' : 'Check now'}
    </button>
  );
}

function Cgpa() {
  const { active, snapshot } = useStoreData();
  const rows: GradeRow[] = useMemo(() => snapshot?.cgpaRows ?? [], [snapshot]);
  // One SGPA per (academic year, semester), each from its own courses only (lib/gpa.ts).
  const { semesters, unclassified } = useMemo(() => groupBySemester(rows), [rows]);
  const overall = useMemo(() => computeCGPA(rows), [rows]);
  // The Courses tab (this device's copy, read again after six hours): a course the ERP lists for a
  // graded semester with no grade yet means that SGPA, and the CGPA, aren't final.
  const registered = useRecord('courses', {}, true, { cacheFirst: true }).data?.classes;
  const awaiting = useMemo(() => awaitingResults(semesters, registered ?? []), [semesters, registered]);
  // In a sentence the ERP's capitals read as shouting: "Japanese Language Proficiency - 2".
  const awaitingNames = [...awaiting.values()].flat().map((c) => courseTitle(c.title, c.code));
  const newestFirst = useMemo(() => [...semesters].reverse(), [semesters]);
  const graded = semesters.filter((s) => s.gpa != null);
  const activeSnapshot = snapshot?.universityId === active ? snapshot : null;
  const personalSgpa = activeSnapshot?.sgpaDisplayOverride;
  const personalTerm = personalSgpa == null ? undefined : graded.find((t) =>
    /^2026\s*[-–—/]\s*(?:20)?27$/.test(t.academicYear) && /^odd(?:\s*sem(?:ester)?)?$/i.test(t.semester),
  );
  // My CGPA as the ERP prints it: its totals, and the marks behind each grade (each course's View page).
  const grades = useRecord('grades');
  const detailOf = useMemo<DetailOf>(() => {
    const exact = new Map<string, GradeDetail>();
    const byCode = new Map<string, GradeDetail[]>();
    for (const d of grades.data?.courses ?? []) {
      exact.set(detailKey(d.code, d.academicYear, d.semester), d);
      const code = d.code.trim().toUpperCase();
      byCode.set(code, [...(byCode.get(code) ?? []), d]);
    }
    return (r) => {
      const hit = exact.get(detailKey(r.courseCode, r.academicYear, r.semester));
      if (hit) return hit;
      // A course taken once: its page whatever the year is labelled.
      const same = byCode.get(r.courseCode.trim().toUpperCase());
      return same?.length === 1 ? same[0] : undefined;
    };
  }, [grades.data]);
  const summary = grades.data?.summary ?? null;
  const [estimating, setEstimating] = useState(false);
  const estimateButton = (
    <button
      type="button"
      className="btn btn-secondary press"
      aria-expanded={estimating}
      aria-controls="estimate-cgpa"
      onClick={() => setEstimating((v) => !v)}
    >
      <Calculator size={18} aria-hidden />
      Estimate CGPA
    </button>
  );
  // Earlier terms' courses with no result yet (the ERP's own list, else a registered course with no grade), for the estimate.
  const olderPending = useMemo(
    () => olderPendingTerms([...(summary?.notDeclared ?? []), ...[...awaiting.values()].flat().map((c) => c.code)], registered ?? []),
    [summary, awaiting, registered],
  );
  const estimate = estimating && (
    <div id="estimate-cgpa">
      <EstimateCgpa pastRows={rows} olderPending={olderPending} onClose={() => setEstimating(false)} />
    </div>
  );

  if (rows.length === 0) {
    return (
      <section className="page-in">
        <PageHeader title="CGPA" actions={estimateButton} />
        {estimate}
        <Empty
          icon={GraduationCap}
          title="No graded semesters on the ERP yet."
          action={<CheckNow />}
        >
          Grades appear here once your first semester results are published. Attenly checks with every sync.
        </Empty>
      </section>
    );
  }

  const jump = (key: string) => {
    document.getElementById(sectionId(key))?.scrollIntoView({
      block: 'start',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  };

  return (
    <div className="page-in">
      <PageHeader title="CGPA" actions={estimateButton} />
      {estimate}

      <section
        data-tone="mark"
        className="card mt-7 grid grid-cols-[minmax(0,1fr)] gap-8 p-5 sm:p-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:items-end lg:gap-12"
        aria-label="CGPA and SGPA by semester"
      >
        <div>
          <Figure value={activeSnapshot?.displayCgpa ?? overall.gpa} suffix="" decimals={2} countUp className="figure block text-[80px] sm:text-[104px]" />
          <p className="mt-3 text-[15px] text-fg-2">
            out of 10 <span className="text-fg-3">·</span>{' '}
            <span className="tnum">
              {overall.credits} credits over {graded.length} {graded.length === 1 ? 'semester' : 'semesters'}
            </span>
          </p>
          {awaitingNames.length > 0 && (
            <p data-tone="condonation" className="mt-2 text-[13.5px] font-semibold text-tone pretty" data-testid="cgpa-not-final">
              Not final: no grade yet for {listOf(awaitingNames)}.
            </p>
          )}
        </div>

        <div>
          <p className="text-[13px] font-semibold text-fg-2">SGPA by semester</p>
          <div className="mt-4 flex h-[150px] items-end gap-2.5 sm:h-[170px]" role="group" aria-label="Semesters">
            {semesters.map((t, i) => {
              const gpa = t === personalTerm ? personalSgpa ?? t.gpa : t.gpa;
              const h = gpa == null ? 4 : Math.max(6, Math.min(100, (gpa / 10) * 100));
              const pending = awaiting.has(t.key);
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => jump(t.key)}
                  className="press group flex h-full min-w-0 max-w-[72px] flex-1 flex-col items-center justify-end gap-2"
                >
                  <span className="sr-only">
                    {t.semester} {t.academicYear}, SGPA{pending ? ', not final' : ''}
                  </span>
                  <span data-tone={pending ? 'condonation' : undefined} className={cn('figure text-[15px]', pending ? 'text-tone' : 'text-fg')}>
                    {sgpaText(gpa)}
                    {pending && <span aria-hidden>*</span>}
                  </span>
                  <span
                    className={cn(
                      'w-full rounded-t-[10px] rounded-b-[4px] transition-colors',
                      t.gpa == null ? 'bg-white/[0.08]' : 'bg-fg/90 shadow-[0_0_24px_rgb(var(--ink)/0.18)] group-hover:bg-fg',
                    )}
                    style={{ height: `${h}%`, '--i': i } as React.CSSProperties}
                    data-grow
                  />
                  <span className="max-w-full truncate text-[11.5px] font-semibold text-fg-2">{shortTerm(t.semester, t.academicYear)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <div className="mt-10 flex flex-col gap-10">
        {newestFirst.map((t) => (
          <SemesterSection
            key={t.key}
            sem={t}
            awaited={awaiting.get(t.key) ?? []}
            personalSgpa={t === personalTerm ? personalSgpa : undefined}
            detailOf={detailOf}
            marksLoading={grades.loading && !grades.data}
          />
        ))}
        {unclassified.length > 0 && <Unclassified rows={unclassified} detailOf={detailOf} />}
      </div>

      <ErpSummary
        summary={summary}
        // An account-specific display figure stands: the ERP's own CGPA and points aren't printed beside it.
        figures={activeSnapshot?.displayCgpa == null}
        fetchedAt={grades.fetchedAt}
        loading={grades.loading}
        error={grades.error}
        onRefresh={() => void grades.refresh()}
      />

      <Footnote>
        Marks are the ERP&rsquo;s own, from each course&rsquo;s View page on My CGPA: tap a course for every field it lists.
        SGPA is grade points × credits ÷ credits for that semester. 0-credit courses don&rsquo;t count; an F counts with 0 points.
        {awaiting.size > 0 && ' * Not final: a course the ERP lists for that semester has no grade yet.'}
      </Footnote>
    </div>
  );
}
