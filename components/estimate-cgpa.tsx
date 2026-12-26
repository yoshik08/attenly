'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowCounterClockwise, X } from '@/components/icons';
import { useStoreData } from './store';
import { useRecord } from './records';
import { RecordLine, RecordProblem, RecordSkeleton, marks, nameCase } from './record-ui';
import { Figure } from './motion';
import { Segmented } from './segmented';
import { cn } from './cn';
import { averageSoFar, buildEstimates, handoutsForTerm, project, sameTermName, splitAnnounced, type CourseEstimate, type Expectations, type OlderPending } from '@/lib/estimate';
import type { GradeRow } from '@/lib/gpa';

const STORE_PREFIX = 'attenly:estimate:v1:';
/** The term picked inside Estimate CGPA, per account. It never changes the app's synced term. */
const TERM_PREFIX = 'attenly:estimate-term:v1:';

/** "2026-2027" → "2026–27". */
const shortYear = (label: string) => label.replace(/^(\d{4})\s*[-–]\s*\d{2}(\d{2})$/, '$1–$2');
/** Odd, then Even, then Term 3 / summer. */
const semRank = (s: string) => (/odd/i.test(s) ? 1 : /even/i.test(s) ? 2 : 3);

type Pick = { ay: string; sem: string };
function readPick(key: string): Pick | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Pick | null;
    return v && typeof v.ay === 'string' && typeof v.sem === 'string' ? v : null;
  } catch {
    return null;
  }
}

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
export function EstimateCgpa({
  pastRows,
  olderPending = [],
  onClose,
}: {
  pastRows: GradeRow[];
  /** Earlier terms' courses still waiting for a result: estimated alongside the synced term. */
  olderPending?: OlderPending[];
  onClose: () => void;
}) {
  const { snapshot, active } = useStoreData();
  // The synced term unless a year and semester were picked here (kept for this account only).
  const termKey = `${TERM_PREFIX}${active ?? '-'}`;
  const [picked, setPicked] = useState<Pick | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- this device's pick, read after hydration
    setPicked(readPick(termKey));
  }, [termKey]);
  const choose = (p: Pick | null) => {
    setPicked(p);
    try {
      if (p) localStorage.setItem(termKey, JSON.stringify(p));
      else localStorage.removeItem(termKey);
    } catch {
      /* storage unavailable: the pick lasts this visit */
    }
  };
  const synced = snapshot?.term ? { ay: snapshot.term.academicyear, sem: snapshot.term.semesterid } : null;
  const want = picked ?? synced ?? {};
  const internals = useRecord('marks', want);
  const handouts = useRecord('handouts', want);

  const term = internals.data?.term ?? handouts.data?.term ?? null;
  const all = useMemo(
    // A handout read for another term than the internals (the ERP's answer to a term it lacks) isn't this term's plan.
    () => buildEstimates(internals.data?.courses ?? [], handoutsForTerm(internals.data?.term, handouts.data), internals.data?.credits),
    [internals.data, handouts.data],
  );
  // Only what the ERP hasn't graded yet: a course already on My CGPA keeps the ERP's grade.
  const { pending: termCourses, announced } = useMemo(() => splitAnnounced(all, pastRows, term), [all, pastRows, term]);

  // On the synced term, an earlier term's course whose result isn't declared yet (a language
  // course graded late, say) is estimated too, from that term's internals and handout. Two at most.
  const termsList = internals.data?.terms ?? handouts.data?.terms;
  const viewingSynced = !picked || (synced != null && picked.ay === synced.ay && picked.sem === synced.sem);
  const extra = useMemo(() => {
    if (!viewingSynced) return [];
    const list = termsList ?? [];
    return olderPending
      .filter((o) => !term || !sameTermName(o, term))
      .map((o) => ({ o, t: list.find((t) => sameTermName(o, { yearLabel: t.yearLabel, semester: t.semester })) }))
      .filter((x): x is { o: OlderPending; t: NonNullable<typeof x.t> } => x.t != null)
      .slice(0, 2);
  }, [olderPending, term, termsList, viewingSynced]);
  const want1 = extra[0] ? { ay: extra[0].t.academicyear, sem: extra[0].t.semesterid } : {};
  const want2 = extra[1] ? { ay: extra[1].t.academicyear, sem: extra[1].t.semesterid } : {};
  const marks1 = useRecord('marks', want1, Boolean(extra[0]));
  const hand1 = useRecord('handouts', want1, Boolean(extra[0]));
  const marks2 = useRecord('marks', want2, Boolean(extra[1]));
  const hand2 = useRecord('handouts', want2, Boolean(extra[1]));
  const olderCourses = useMemo(() => {
    const out: CourseEstimate[] = [];
    const reads = [
      { x: extra[0], m: marks1.data, h: hand1.data },
      { x: extra[1], m: marks2.data, h: hand2.data },
    ];
    for (const { x, m, h } of reads) {
      if (!x) continue;
      // Only a read for that very term: the ERP answers an unknown term with another one.
      const okTerm = (d: { term: { academicyear: string; semesterid: string } | null } | null) =>
        d?.term != null && d.term.academicyear === x.t.academicyear && d.term.semesterid === x.t.semesterid;
      const codes = new Set(x.o.codes);
      const built = buildEstimates(okTerm(m) ? (m?.courses ?? []) : [], okTerm(h) ? (h?.handouts ?? []) : [], okTerm(m) ? m?.credits : undefined).filter((c) =>
        codes.has(c.code.trim().toUpperCase()),
      );
      const { pending } = splitAnnounced(built, pastRows, { yearLabel: x.t.yearLabel, semester: x.t.semester });
      for (const c of pending) {
        if (!termCourses.some((t) => t.code.trim().toUpperCase() === c.code.trim().toUpperCase())) out.push({ ...c, from: `${x.t.semester} ${x.t.yearLabel}` });
      }
    }
    return out;
  }, [extra, marks1.data, hand1.data, marks2.data, hand2.data, pastRows, termCourses]);
  const courses = useMemo(() => [...termCourses, ...olderCourses], [termCourses, olderCourses]);
  const average = useMemo(() => averageSoFar(courses), [courses]);

  const terms = useMemo(() => internals.data?.terms ?? handouts.data?.terms ?? [], [internals.data, handouts.data]);
  const years = useMemo(() => {
    const by = new Map<string, string>();
    for (const t of terms) by.set(t.academicyear, t.yearLabel);
    return [...by.entries()].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [terms]);
  const selAy = picked?.ay ?? term?.academicyear ?? '';
  const selSem = picked?.sem ?? term?.semesterid ?? '';
  const semesters = terms.filter((t) => t.academicyear === selAy).sort((a, b) => semRank(a.semester) - semRank(b.semester));
  const pickYear = (ay: string) => {
    const inYear = terms.filter((t) => t.academicyear === ay).sort((a, b) => semRank(a.semester) - semRank(b.semester));
    const current = terms.find((t) => t.academicyear === selAy && t.semesterid === selSem);
    const next = inYear.find((t) => current && t.semester === current.semester) ?? [...inYear].reverse().find((t) => semRank(t.semester) < 3) ?? inYear[0];
    if (next) choose({ ay, sem: next.semesterid });
  };
  const onSynced = !picked || (synced != null && picked.ay === synced.ay && picked.sem === synced.sem);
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
    () => project(courses, saved.expect, saved.credits, pastRows, fallback, term),
    [courses, saved, pastRows, fallback, term],
  );
  const missingCredits = courses.filter((c) => c.credits == null && saved.credits[c.code] == null);
  const loading = (internals.loading || handouts.loading) && courses.length === 0;
  const refresh = () => {
    void internals.refresh();
    void handouts.refresh();
    if (extra[0]) {
      void marks1.refresh();
      void hand1.refresh();
    }
    if (extra[1]) {
      void marks2.refresh();
      void hand2.refresh();
    }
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

      {years.length > 0 && selAy && (
        <div className="mt-5 flex flex-col items-start gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <Segmented
            label="Estimate year"
            value={selAy}
            onChange={pickYear}
            options={years.map((y) => ({ value: y.id, label: shortYear(y.label), hint: y.label }))}
          />
          {semesters.length > 0 && (
            <Segmented
              label="Estimate semester"
              value={selSem}
              onChange={(sem) => choose({ ay: selAy, sem })}
              options={semesters.map((t) => ({ value: t.semesterid, label: t.semester }))}
            />
          )}
          {!onSynced && (
            <button type="button" className="link text-[13px]" onClick={() => choose(null)}>
              Back to the synced semester
            </button>
          )}
        </div>
      )}

      <RecordProblem error={internals.error} code={internals.code} hasData={Boolean(internals.data)} />
      {!internals.error && <RecordProblem error={handouts.error} code={handouts.code} hasData={Boolean(handouts.data)} />}

      {loading ? (
        <RecordSkeleton cards={2} tall />
      ) : courses.length === 0 ? (
        all.length > 0 ? (
          <div className="mt-6" data-testid="estimate-all-announced">
            <p className="text-[14px] text-fg-2 pretty">
              Every course of this term already has its result on the ERP, so there is nothing left to estimate here.
            </p>
            <AnnouncedList announced={announced} />
          </div>
        ) : (
          <p className="mt-6 text-[14px] text-fg-2">No courses for this term on the ERP yet, so there is nothing to estimate.</p>
        )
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

          {announced.length > 0 && <AnnouncedList announced={announced} />}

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

/** Courses of the term left out of the estimate: their grade is already on the ERP. */
function AnnouncedList({ announced }: { announced: { code: string; title: string; grade: string }[] }) {
  return (
    <div className="mt-4 rounded-[14px] bg-raised/60 px-4 py-3 hair" data-testid="estimate-announced">
      <p className="text-[12.5px] text-fg-2 pretty">
        {announced.length === 1 ? 'Already graded on the ERP, so not estimated:' : `${announced.length} courses already graded on the ERP, so not estimated:`}
      </p>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {announced.map((a) => (
          <li key={a.code} className="inline-flex items-center gap-2 rounded-[10px] bg-surface px-2.5 py-1 text-[12.5px] font-medium hair">
            {nameCase(a.title)}
            <span data-tone={gradeTone(a.grade)} className="figure text-[13px] text-tone">
              {a.grade}
            </span>
          </li>
        ))}
      </ul>
    </div>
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
          {course.from && (
            <p data-tone="condonation" className="mt-1 text-[12px] font-semibold text-tone">
              From {course.from}, result not declared yet
            </p>
          )}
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
        {knownWeight > 0 ? `${marks(course.secured)} of ${marks(knownWeight)} secured` : 'Nothing marked yet'} · estimated{' '}
        <span className="font-semibold text-fg">{marks(total)}</span> / 100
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
            className="w-20 rounded-[10px] bg-raised-2 px-2.5 py-1.5 text-[14px] text-fg hair tnum focus-visible:outline-2"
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
