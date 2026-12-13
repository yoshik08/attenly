'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowCounterClockwise, X } from '@phosphor-icons/react';
import { useStore } from './store';
import { useRecord } from './records';
import { RecordLine, RecordProblem, RecordSkeleton, marks, nameCase } from './record-ui';
import { Figure } from './motion';
import { cn } from './cn';
import { averageSoFar, buildEstimates, project, type CourseEstimate, type Expectations } from '@/lib/estimate';
import type { GradeRow } from '@/lib/gpa';

const STORE_PREFIX = 'attenly:estimate:v1:';

interface Saved {
  fallback: number | null;
  expect: Expectations;
  credits: Record<string, number>;
}

function readSaved(key: string): Saved | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Saved | null;
    return v && typeof v === 'object' && v.expect && v.credits ? v : null;
  } catch {
    return null;
  }
}

function gradeTone(grade: string) {
  if (grade === 'O' || grade === 'A+' || grade === 'A') return 'safe';
  if (grade === 'F') return 'detained';
  if (grade === 'C' || grade === 'P') return 'condonation';
  return 'mark';
}

/**
 * Estimate CGPA (on the CGPA screen): this term's internals and handouts from the ERP,
 * a bar for every mark the ERP doesn't have yet, and the SGPA and CGPA they come to.
 * What the student sets is kept on this device, per account and term.
 */
export function EstimateCgpa({ pastRows, onClose }: { pastRows: GradeRow[]; onClose: () => void }) {
  const { snapshot, active } = useStore();
  const want = snapshot?.term ? { ay: snapshot.term.academicyear, sem: snapshot.term.semesterid } : {};
  const internals = useRecord('marks', want);
  const handouts = useRecord('handouts', want);

  const courses = useMemo(
    () => buildEstimates(internals.data?.courses ?? [], handouts.data?.handouts ?? []),
    [internals.data, handouts.data],
  );
  const average = useMemo(() => averageSoFar(courses), [courses]);

  const term = internals.data?.term ?? handouts.data?.term ?? null;
  const storeKey = `${STORE_PREFIX}${active ?? '-'}:${term ? `${term.academicyear}:${term.semesterid}` : '-'}`;
  const [saved, setSaved] = useState<Saved>({ fallback: null, expect: {}, credits: {} });
  useEffect(() => {
    // What was set last time for this account and term, read after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaved(readSaved(storeKey) ?? { fallback: null, expect: {}, credits: {} });
  }, [storeKey]);
  const update = (fn: (s: Saved) => Saved) =>
    setSaved((s) => {
      const next = fn(s);
      try {
        localStorage.setItem(storeKey, JSON.stringify(next));
      } catch {
        /* storage unavailable: the estimate still works for this visit */
      }
      return next;
    });

  const fallback = saved.fallback ?? average ?? 75;
  const projection = useMemo(
    () => project(courses, saved.expect, saved.credits, pastRows, fallback),
    [courses, saved, pastRows, fallback],
  );
  const missingCredits = courses.filter((c) => c.credits == null && saved.credits[c.code] == null);
  const loading = (internals.loading || handouts.loading) && courses.length === 0;
  const refresh = () => {
    void internals.refresh();
    void handouts.refresh();
  };
  const fetchedAt = [internals.fetchedAt, handouts.fetchedAt].filter(Boolean).sort()[0] ?? null;

  return (
    <section aria-label="Estimate CGPA" className="card mt-6 p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="h2 text-[22px]">Estimate CGPA</h2>
          <div className="mt-1.5 text-[13px] text-fg-2">
            <RecordLine fetchedAt={fetchedAt} loading={internals.loading || handouts.loading} onRefresh={refresh}>
              {term && (
                <span className="tnum">
                  {term.semester} {term.yearLabel}
                </span>
              )}
            </RecordLine>
          </div>
        </div>
        <button type="button" onClick={onClose} className="btn btn-ghost btn-sm press" aria-label="Close the estimate">
          <X size={16} aria-hidden /> Close
        </button>
      </div>

      <RecordProblem error={internals.error} code={internals.code} hasData={Boolean(internals.data)} />
      {!internals.error && <RecordProblem error={handouts.error} code={handouts.code} hasData={Boolean(handouts.data)} />}

      {loading ? (
        <RecordSkeleton cards={2} tall />
      ) : courses.length === 0 ? (
        <p className="mt-6 text-[14px] text-fg-2">No courses for this term on the ERP yet, so there is nothing to estimate.</p>
      ) : (
        <>
          <div className="mt-6 grid gap-6 sm:grid-cols-3" aria-live="polite">
            <Stat label="Estimated CGPA" value={projection.cgpa} big />
            <Stat label="Estimated SGPA, this term" value={projection.sgpa} />
            <div>
              <p className="text-[13px] font-semibold text-fg-2">Credits this term</p>
              <p className="figure mt-1 text-[34px] tnum">{projection.termCredits}</p>
            </div>
          </div>

          {missingCredits.length > 0 && (
            <p className="mt-4 text-[13px] text-cond">
              {missingCredits.length === 1 ? 'One course has' : `${missingCredits.length} courses have`} no handout with credits: enter them below to count
              {missingCredits.length === 1 ? ' it' : ' them'}.
            </p>
          )}

          <div className="mt-7 rounded-[16px] bg-raised p-4 hair">
            <Bar
              id="estimate-all"
              label="Everything not marked yet"
              hint={average != null ? `Your internals so far average ${average}%` : 'Nothing marked yet'}
              value={fallback}
              onChange={(v) => update((s) => ({ ...s, fallback: v }))}
            />
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                className="link inline-flex items-center gap-1 text-[13px]"
                onClick={() => update(() => ({ fallback: null, expect: {}, credits: saved.credits }))}
              >
                <ArrowCounterClockwise size={13} aria-hidden /> Reset bars
              </button>
            </div>
          </div>

          <div className="mt-6 grid items-start gap-3 md:grid-cols-2 lg:gap-4">
            {courses.map((c) => {
              const p = projection.courses.find((x) => x.code === c.code)!;
              return (
                <CourseCard
                  key={c.code}
                  course={c}
                  total={p.total}
                  grade={p.grade}
                  credits={p.credits}
                  expect={saved.expect[c.code] ?? {}}
                  fallback={fallback}
                  onExpect={(key, v) => update((s) => ({ ...s, expect: { ...s.expect, [c.code]: { ...s.expect[c.code], [key]: v } } }))}
                  onCredits={(v) =>
                    update((s) => {
                      const credits = { ...s.credits };
                      if (v == null) delete credits[c.code];
                      else credits[c.code] = v;
                      return { ...s, credits };
                    })
                  }
                />
              );
            })}
          </div>

          <p className="mt-6 text-[12.5px] leading-relaxed text-fg-3">
            Marks already on the ERP are used as they are; the bars fill in the rest from each course&rsquo;s handout. Grades assume absolute grading (O 90+, A+ 80+, A 70+, B+ 60+, B 50+, C 45+, P 40+); a course graded relative to the class can come out differently. Your past semesters count as the ERP shows them.
          </p>
        </>
      )}
    </section>
  );
}

function Stat({ label, value, big = false }: { label: string; value: number | null; big?: boolean }) {
  return (
    <div>
      <p className="text-[13px] font-semibold text-fg-2">{label}</p>
      <Figure value={value} suffix="" decimals={2} className={cn('figure mt-1 block', big ? 'text-[56px] sm:text-[64px]' : 'text-[34px]')} />
    </div>
  );
}

function Bar({
  id,
  label,
  hint,
  value,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="min-w-0 text-[13.5px] font-semibold leading-snug">
          {label}
        </label>
        <span className="figure shrink-0 text-[15px] tnum">{value}%</span>
      </div>
      {hint && <p className="mt-0.5 text-[12px] text-fg-3">{hint}</p>}
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="range mt-2"
        style={{ ['--fill' as string]: `${value}%` }}
      />
    </div>
  );
}

function CourseCard({
  course,
  total,
  grade,
  credits,
  expect,
  fallback,
  onExpect,
  onCredits,
}: {
  course: CourseEstimate;
  total: number;
  grade: string;
  credits: number | null;
  expect: Record<string, number>;
  fallback: number;
  onExpect: (key: string, v: number) => void;
  onCredits: (v: number | null) => void;
}) {
  const knownWeight = course.known.reduce((a, k) => a + k.weight, 0);
  const idBase = `est-${course.code.replace(/[^a-z0-9]/gi, '')}`;
  return (
    <article className="rounded-[18px] bg-raised/60 p-4 hair sm:p-5" aria-label={nameCase(course.title)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold leading-snug">{nameCase(course.title)}</h3>
          <p className="mono mt-0.5 text-[12px] text-fg-3">
            {course.code}
            {credits != null && <span className="font-sans"> · {credits} credits</span>}
          </p>
        </div>
        <span
          data-tone={gradeTone(grade)}
          className="figure inline-flex h-10 min-w-11 shrink-0 items-center justify-center rounded-[12px] bg-tone/12 px-2 text-[17px] text-tone"
          aria-label={`Estimated grade ${grade}`}
        >
          {grade}
        </span>
      </div>
      <p className="mt-3 text-[13px] text-fg-2 tnum">
        {marks(course.secured)} of {marks(knownWeight)} secured · estimated <span className="font-semibold text-fg">{marks(total)}</span> / 100
      </p>

      {course.credits == null && (
        <div className="mt-3 flex items-center gap-2 text-[13px]">
          <label htmlFor={`${idBase}-cr`} className="text-cond">
            Credits?
          </label>
          <input
            id={`${idBase}-cr`}
            type="number"
            inputMode="decimal"
            min={0}
            max={10}
            step={0.5}
            className="w-20 rounded-[10px] bg-surface px-2.5 py-1.5 text-[14px] hair tnum"
            value={credits ?? ''}
            onChange={(e) => {
              const n = e.target.value === '' ? null : Number(e.target.value);
              onCredits(n != null && Number.isFinite(n) && n >= 0 && n <= 10 ? n : null);
            }}
          />
        </div>
      )}

      {course.unknown.length === 0 ? (
        <p className="mt-3 text-[13px] text-fg-3">Every component is marked.</p>
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          {course.unknown.map((u) => {
            const v = expect[u.key] ?? fallback;
            return (
              <Bar
                key={u.key}
                id={`${idBase}-${u.key}`}
                label={u.name}
                hint={`Worth ${marks(u.weight)} · ${marks((u.weight * v) / 100)} at this score${u.max ? ` (${marks((u.max * v) / 100)} of ${marks(u.max)})` : ''}`}
                value={v}
                onChange={(n) => onExpect(u.key, n)}
              />
            );
          })}
        </div>
      )}
      {!course.fromHandout && course.unknown.length > 0 && (
        <p className="mt-3 text-[12px] text-fg-3">No handout on the ERP for this course, so the rest is one bar.</p>
      )}
    </article>
  );
}
