'use client';

/** The CGPA screen's sections: the ERP's own totals, each semester's table of courses, and a course's marks. */
import { useState } from 'react';
import { CaretDown } from '@/components/icons';
import { cn } from '@/components/cn';
import { RecordLine, marks } from '@/components/record-ui';
import { type GradeRow, type SemesterResult } from '@/lib/gpa';
import { courseTitle } from '@/lib/insights';
import type { CgpaSummary, GradeDetail } from '@/lib/erp/records-parse';

/** Courses the ERP lists for a semester but hasn't graded yet. */
export type Awaited = { code: string; title: string }[];

/** A course's View page on My CGPA (its marks), found by code, year and semester. */
export type DetailOf = (row: GradeRow) => GradeDetail | undefined;

/** "2025-2026" / "2025 – 2026", "Odd Sem" / "odd sem": one key (a row's element id). */
export const part = (s: string) => s.replace(/[–—]/g, '-').replace(/\s+/g, '').toLowerCase();

export function gradeTone(grade: string): 'safe' | 'mark' | 'condonation' | 'detained' {
  const g = grade.trim().toUpperCase();
  if (g === 'O' || g === 'A+' || g === 'A') return 'safe';
  if (g === 'F' || g === 'AB' || g === 'I' || g === 'R') return 'detained';
  if (g === 'C' || g === 'D' || g === 'P') return 'condonation';
  return 'mark';
}

/** "2025-2026" → "2025–2026". */
export const yearText = (y: string) => y.replace(/(\d{4})\s*-\s*(\d{2,4})/, '$1–$2');

export const sgpaText = (n: number | null) => (n == null ? '—' : n.toFixed(2));

export const sectionId = (key: string) => `sem-${key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;

/** "A", "A and B", "A, B and C". */
export function listOf(names: string[]) {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The totals My CGPA prints above its list, as printed. */
export function ErpSummary({
  summary,
  figures,
  fetchedAt,
  loading,
  error,
  onRefresh,
}: {
  summary: CgpaSummary | null;
  figures: boolean;
  fetchedAt: string | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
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
    <section aria-label="As on the ERP" className="mt-12" data-testid="erp-summary">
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
          <dl className={cn('mt-4 grid grid-cols-2 gap-2.5', stats.length > 4 ? 'sm:grid-cols-3 lg:grid-cols-6' : 'sm:grid-cols-4')}>
            {stats.map((s, i) => (
              <div key={s.label} className="rise rounded-[16px] bg-raised px-4 py-3 hair" style={{ '--i': i } as React.CSSProperties}>
                <dt className="text-[12px] font-semibold text-fg-3">{s.label}</dt>
                <dd className="figure mt-1 text-[24px] tnum" data-testid={s.testId}>
                  {s.value == null ? '—' : marks(s.value)}
                </dd>
              </div>
            ))}
          </dl>
          {summary.degreeNote && <p className="mt-2 text-[12.5px] text-fg-3 pretty">Degree requirements: {summary.degreeNote}</p>}
        </>
      )}
    </section>
  );
}

export function SemesterSection({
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
          {personalSgpa == null ? 'This' : 'The ERP-based'} SGPA counts the {sem.counted} graded {sem.counted === 1 ? 'one' : 'ones'} and changes once{' '}
          {awaited.length === 1 ? 'it’s' : 'they’re'} in.
        </p>
      )}
      <CourseTable rows={sem.courses} awaited={awaited} detailOf={detailOf} marksLoading={marksLoading} />
    </section>
  );
}

export function Unclassified({ rows, detailOf }: { rows: GradeRow[]; detailOf: DetailOf }) {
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
              <span className="block text-[14px] font-semibold leading-snug">{courseTitle(c.title, c.code)}</span>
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
  const title = courseTitle(r.courseName, r.courseCode);
  const id = `grade-${r.courseCode}-${part(r.academicYear)}-${part(r.semester)}`.replace(/[^a-z0-9-]/gi, '');
  const internal = detail?.internal ?? null;
  const external = detail?.external ?? null;
  const total = detail?.total ?? (internal != null && external != null ? internal + external : null);
  const cell = (v: number | null, strong = false) => (
    <span className={cn('hidden text-right text-[14px] tnum sm:block', strong ? 'font-semibold text-fg' : 'text-fg-2', v == null && 'text-fg-3')}>
      {v == null ? marksLoading ? <span className="skel ml-auto block h-4 w-7 rounded" aria-hidden /> : '—' : marks(v)}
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
          <span className="block text-[14px] font-semibold leading-snug">{title}</span>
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
        <div className="t-acc-panel" id={id} role="region" aria-label={`${title} on the ERP`}>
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
