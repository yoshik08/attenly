'use client';

import { useMemo, useState } from 'react';
import { ArrowsClockwise, Calculator, CaretDown, GraduationCap } from '@phosphor-icons/react';
import { useStore } from '@/components/store';
import { DataGate } from '@/components/states';
import { Figure } from '@/components/motion';
import { Empty, Footnote, PageHeader } from '@/components/page';
import { cn } from '@/components/cn';
import { EstimateCgpa } from '@/components/estimate-cgpa';
import { useRecord } from '@/components/records';
import { RecordLine, marks } from '@/components/record-ui';
import { awaitingResults, computeCGPA, groupBySemester, type GradeRow, type SemesterResult } from '@/lib/gpa';
import { courseTitle } from '@/lib/insights';
import { olderPendingTerms } from '@/lib/estimate';
import type { CgpaSummary, GradeDetail } from '@/lib/erp/records-parse';

/** Courses the ERP lists for a semester but hasn't graded yet. */
type Awaited = { code: string; title: string }[];

/** A course's View page on My CGPA (its marks), found by code, year and semester. */
type DetailOf = (row: GradeRow) => GradeDetail | undefined;

/** "2025-2026" / "2025 – 2026", "Odd Sem" / "odd sem": one key. */
const part = (s: string) => s.replace(/[–—]/g, '-').replace(/\s+/g, '').toLowerCase();
const detailKey = (code: string, year: string, sem: string) => `${code.trim().toUpperCase()}|${part(year)}|${part(sem)}`;

export default function CgpaPage() {
  return (
    <DataGate title="CGPA">
      <Cgpa />
    </DataGate>
  );
}

function gradeTone(grade: string): 'safe' | 'mark' | 'condonation' | 'detained' {
  const g = grade.trim().toUpperCase();
  if (g === 'O' || g === 'A+' || g === 'A') return 'safe';
  if (g === 'F' || g === 'AB' || g === 'I' || g === 'R') return 'detained';
  if (g === 'C' || g === 'D' || g === 'P') return 'condonation';
  return 'mark';
}

/** "2025-2026" → "2025–2026". */
const yearText = (y: string) => y.replace(/(\d{4})\s*-\s*(\d{2,4})/, '$1–$2');

/** "Odd Sem" + "2025-2026" → "Odd 25–26" for a bar label. */
function shortTerm(semester: string, year: string) {
  const sem = semester.replace(/\s*sem(ester)?\s*/i, '').trim() || semester;
  const m = /(\d{2})(\d{2})\s*[-–/]\s*(?:\d{2})?(\d{2})/.exec(year);
  return m ? `${sem} ${m[2]}–${m[3]}` : `${sem} ${year}`;
}

const sgpaText = (n: number | null) => (n == null ? '—' : n.toFixed(2));
const sectionId = (key: string) => `sem-${key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;

function Cgpa() {
  const { active, snapshot, sync, forceSync } = useStore();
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
          action={
            <button type="button" className="btn btn-secondary press" disabled={sync.running} onClick={() => void forceSync()}>
              <ArrowsClockwise size={18} className={sync.running ? 'spin' : ''} aria-hidden />
              {sync.running ? 'Syncing…' : 'Check now'}
            </button>
          }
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

      <ErpSummary
        summary={summary}
        // An account-specific display figure stands: the ERP's own CGPA and points aren't printed beside it.
        figures={activeSnapshot?.displayCgpa == null}
        fetchedAt={grades.fetchedAt}
        loading={grades.loading}
        error={grades.error}
        onRefresh={() => void grades.refresh()}
        titleOf={(code) => {
          const want = code.trim().toUpperCase();
          const r = rows.find((x) => x.courseCode.trim().toUpperCase() === want);
          if (r) return courseTitle(r.courseName, code);
          const c = (registered ?? []).find((x) => x.code.trim().toUpperCase() === want);
          if (c?.title) return courseTitle(c.title, code);
          const a = activeSnapshot?.attendance.find((x) => x.code.trim().toUpperCase() === want);
          return a?.title ? courseTitle(a.title, code) : null;
        }}
      />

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

      <Footnote>
        Marks are the ERP&rsquo;s own, from each course&rsquo;s View page on My CGPA: tap a course for every field it lists.
        SGPA is grade points × credits ÷ credits for that semester. 0-credit courses don&rsquo;t count; an F counts with 0 points.
        {awaiting.size > 0 && ' * Not final: a course the ERP lists for that semester has no grade yet.'}
      </Footnote>
    </div>
  );
}

/** "A", "A and B", "A, B and C". */
function listOf(names: string[]) {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The totals My CGPA prints above its list, as printed, and the courses it says are still to be declared. */
function ErpSummary({
  summary,
  figures,
  fetchedAt,
  loading,
  error,
  onRefresh,
  titleOf,
}: {
  summary: CgpaSummary | null;
  figures: boolean;
  fetchedAt: string | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  titleOf: (code: string) => string | null;
}) {
  const stats: { label: string; value: number | null; testId?: string }[] = summary
    ? [
        { label: 'Registered credits', value: summary.registeredCredits },
        { label: 'Result declared', value: summary.declaredCredits },
        { label: 'Obtained credits', value: summary.obtainedCredits },
        { label: 'Result awaiting', value: summary.awaitingCredits },
        ...(figures
          ? [
              { label: 'Cumulative points', value: summary.cumulative },
              { label: 'CGPA on the ERP', value: summary.cgpa, testId: 'erp-cgpa' },
            ]
          : []),
      ]
    : [];
  return (
    <section aria-label="As on the ERP" className="mt-8" data-testid="erp-summary">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="h2 text-[22px]">As on the ERP</h2>
        <span className="text-[13px]">
          <RecordLine fetchedAt={fetchedAt} loading={loading} onRefresh={onRefresh} />
        </span>
      </div>
      {error && !summary && <p className="mt-2 text-[13px] text-fg-2">{error}</p>}
      {!summary && loading && (
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6" aria-hidden>
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="skel h-[74px] rounded-[16px]" />
          ))}
        </div>
      )}
      {summary && (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            {stats.map((s, i) => (
              <div key={s.label} className="rise rounded-[16px] bg-raised px-4 py-3 hair" style={{ '--i': i } as React.CSSProperties}>
                <dt className="text-[12px] font-semibold text-fg-3">{s.label}</dt>
                <dd className="figure mt-1 text-[24px] tnum" data-testid={s.testId}>
                  {s.value == null ? '—' : marks(s.value)}
                </dd>
              </div>
            ))}
          </dl>
          {summary.notDeclared.length > 0 && (
            <div className="mt-3 rounded-[16px] bg-raised/60 px-4 py-3 hair">
              <p className="text-[12px] font-semibold text-fg-3">Result not yet declared</p>
              <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Courses with no result yet">
                {summary.notDeclared.map((code) => {
                  const title = titleOf(code);
                  return (
                    <li key={code} data-tone="condonation" className="rounded-[12px] bg-tone/10 px-2.5 py-1 text-[12.5px] font-medium text-fg">
                      {title ?? <span className="mono">{code}</span>}
                      {title && <span className="mono ml-1.5 text-[11px] text-fg-3">{code}</span>}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {summary.degreeNote && <p className="mt-2 text-[12.5px] text-fg-3 pretty">Degree requirements: {summary.degreeNote}</p>}
        </>
      )}
    </section>
  );
}

function SemesterSection({
  sem,
  awaited,
  personalSgpa,
  detailOf,
  marksLoading,
}: {
  sem: SemesterResult;
  awaited: Awaited;
  personalSgpa?: number;
  detailOf: DetailOf;
  marksLoading: boolean;
}) {
  return (
    <section id={sectionId(sem.key)} aria-label={`${sem.semester} ${sem.academicYear}`} className="scroll-mt-24">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="h2 text-[22px]">
          {yearText(sem.academicYear)} <span className="text-fg-3">·</span> {sem.semester}
        </h2>
        <p className="text-[13px] text-fg-2 tnum">
          SGPA <span className="font-semibold text-fg">{sgpaText(personalSgpa ?? sem.gpa)}</span>
          {awaited.length > 0 && (
            <span data-tone="condonation" className="font-semibold text-tone">
              {' '}
              (not final)
            </span>
          )}{' '}
          · {sem.credits} credits · {sem.counted} {sem.counted === 1 ? 'course' : 'courses'}
        </p>
      </div>
      {awaited.length > 0 && (
        <p className="mt-1.5 text-[13px] text-fg-2 pretty">
          The ERP lists {awaited.length === 1 ? 'a course' : `${awaited.length} courses`} for this semester with no grade yet.{' '}
          {personalSgpa == null ? 'This' : 'The ERP-based'} SGPA counts the{' '}
          {sem.counted} graded {sem.counted === 1 ? 'one' : 'ones'} and changes once {awaited.length === 1 ? 'it’s' : 'they’re'} in.
        </p>
      )}
      <CourseTable rows={sem.courses} awaited={awaited} detailOf={detailOf} marksLoading={marksLoading} />
    </section>
  );
}

function Unclassified({ rows, detailOf }: { rows: GradeRow[]; detailOf: DetailOf }) {
  return (
    <section aria-label="Not matched to a semester">
      <h2 className="h2 text-[22px]">Not matched to a semester</h2>
      <p className="mt-1 text-[13px] text-fg-2">The ERP gave no semester for these, so they count toward the CGPA but no SGPA.</p>
      <CourseTable rows={rows} detailOf={detailOf} />
    </section>
  );
}

const GRID = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[minmax(0,1fr)_64px_64px_64px_56px_56px_56px_20px]';

function CourseTable({
  rows,
  awaited = [],
  detailOf,
  marksLoading = false,
}: {
  rows: GradeRow[];
  awaited?: Awaited;
  detailOf: DetailOf;
  marksLoading?: boolean;
}) {
  return (
    <div className="card mt-4 px-4 sm:px-5">
      <div className={cn(GRID, 'hidden py-3 text-[12px] font-semibold text-fg-3 sm:grid')} aria-hidden>
        <span>Course</span>
        <span className="text-right">Internal</span>
        <span className="text-right">External</span>
        <span className="text-right">Total</span>
        <span className="text-center">Grade</span>
        <span className="text-right">Points</span>
        <span className="text-right">Credits</span>
        <span />
      </div>
      <ul aria-label="Courses">
        {rows.map((r, i) => (
          <CourseRow key={`${r.courseCode}-${r.grade}-${i}`} row={r} detail={detailOf(r)} marksLoading={marksLoading} />
        ))}
        {awaited.map((c) => (
          <li key={`awaited-${c.code}`} className={cn(GRID, 'border-t border-line py-3.5 first:border-t-0 sm:first:border-t')}>
            <span className="min-w-0">
              <span className="block text-[14px] font-semibold leading-snug">{c.title}</span>
              <span className="mono text-[12px] text-fg-3">
                {c.code}
                <span data-tone="condonation" className="ml-2 font-sans font-semibold text-tone">
                  · no grade yet
                </span>
              </span>
            </span>
            <span className="hidden text-right text-[14px] text-fg-3 sm:block">—</span>
            <span className="hidden text-right text-[14px] text-fg-3 sm:block">—</span>
            <span className="hidden text-right text-[14px] text-fg-3 sm:block">—</span>
            <span className="flex justify-center">
              <span className="figure inline-flex h-10 w-11 items-center justify-center rounded-[12px] bg-white/[0.06] text-[17px] text-fg-3">
                <span aria-hidden>…</span>
                <span className="sr-only">No grade yet</span>
              </span>
            </span>
            <span className="hidden text-right text-[14px] text-fg-3 sm:block">—</span>
            <span className="hidden text-right text-[14px] text-fg-3 sm:block">—</span>
            <span className="hidden sm:block" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One course as My CGPA lists it, with its marks; opens to every field of its View page. */
function CourseRow({ row: r, detail, marksLoading }: { row: GradeRow; detail?: GradeDetail; marksLoading: boolean }) {
  const [open, setOpen] = useState(false);
  const id = `grade-${r.courseCode}-${part(r.academicYear)}-${part(r.semester)}`.replace(/[^a-z0-9-]/gi, '');
  const internal = detail?.internal ?? null;
  const external = detail?.external ?? null;
  const total = detail?.total ?? (internal != null && external != null ? internal + external : null);
  const cell = (v: number | null, strong = false) => (
    <span className={cn('hidden text-right text-[14px] tnum sm:block', strong ? 'font-semibold text-fg' : 'text-fg-2', v == null && 'text-fg-3')}>
      {v == null ? (marksLoading ? <span className="skel ml-auto block h-4 w-7 rounded" aria-hidden /> : '—') : marks(v)}
    </span>
  );
  return (
    <li className="t-acc border-t border-line first:border-t-0 sm:first:border-t" data-open={open}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={id}
        disabled={!detail}
        className={cn(GRID, 'press w-full py-3.5 text-left disabled:cursor-default')}
      >
        <span className="min-w-0">
          <span className="block text-[14px] font-semibold leading-snug">{r.courseName}</span>
          <span className="mono text-[12px] text-fg-3">
            {r.courseCode}
            {!(r.credits > 0) ? (
              <span className="ml-2 font-sans text-fg-3">· 0 credits, not counted</span>
            ) : (
              <span className="ml-2 font-sans text-fg-3 sm:hidden">
                · {r.credits} credits · {r.gradePoint} points
              </span>
            )}
          </span>
          {/* Phones: the marks under the name, and a bar of internal + external out of 100. */}
          {total != null && (
            <span className="mt-2 flex flex-col gap-1.5 sm:hidden">
              <span className="flex flex-wrap gap-x-3 text-[12.5px] text-fg-2 tnum">
                {internal != null && (
                  <span>
                    Internal <b className="font-semibold text-fg">{marks(internal)}</b>
                  </span>
                )}
                {external != null && (
                  <span>
                    External <b className="font-semibold text-fg">{marks(external)}</b>
                  </span>
                )}
                <span>
                  Total <b className="font-semibold text-fg">{marks(total)}</b>
                </span>
              </span>
              <MarksBar internal={internal} external={external} total={total} />
            </span>
          )}
          {total == null && marksLoading && <span className="skel mt-2 block h-3 w-40 rounded sm:hidden" aria-hidden />}
        </span>
        {cell(internal)}
        {cell(external)}
        {cell(total, true)}
        <span className="flex items-center justify-end gap-2 sm:justify-center">
          <span
            data-tone={gradeTone(r.grade)}
            className="figure inline-flex h-10 w-11 items-center justify-center rounded-[12px] bg-tone/12 text-[17px] text-tone"
          >
            {r.grade || '—'}
          </span>
          {detail && (
            <span className="sm:hidden">
              <CaretDown size={14} className="t-acc-chevron text-fg-3" aria-hidden />
            </span>
          )}
        </span>
        <span className="hidden text-right text-[14px] text-fg-2 tnum sm:block">{r.gradePoint}</span>
        <span className="hidden text-right text-[14px] text-fg-2 tnum sm:block">{r.credits}</span>
        <span className="hidden justify-end sm:flex">{detail && <CaretDown size={14} className="t-acc-chevron text-fg-3" aria-hidden />}</span>
      </button>
      {detail && (
        <div className="t-acc-panel" id={id} role="region" aria-label={`${r.courseName} on the ERP`}>
          <div className="t-acc-panel-inner">
            <dl className="mb-4 grid grid-cols-2 gap-x-4 gap-y-2 rounded-[14px] bg-raised/70 p-3.5 text-[13px] hair sm:grid-cols-3 lg:grid-cols-4">
              {detail.fields.map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="truncate text-[11.5px] font-semibold text-fg-3">{k}</dt>
                  <dd className="mt-0.5 break-words font-medium text-fg tnum">{v || '—'}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </li>
  );
}

/** Internal and external marks as one bar out of 100. */
function MarksBar({ internal, external, total }: { internal: number | null; external: number | null; total: number }) {
  const pct = (n: number) => `${Math.max(0, Math.min(100, n))}%`;
  const split = internal != null && external != null;
  return (
    <span className="flex h-1.5 w-full max-w-[220px] overflow-hidden rounded-full bg-white/[0.07]" aria-hidden>
      {split ? (
        <>
          <span className="bar-sweep h-full bg-fg/85" style={{ width: pct(internal!) }} />
          <span className="bar-sweep h-full bg-safe/80" style={{ width: pct(external!), animationDelay: '120ms' }} />
        </>
      ) : (
        <span className="bar-sweep h-full bg-fg/85" style={{ width: pct(total) }} />
      )}
    </span>
  );
}
