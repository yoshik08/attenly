'use client';

/** Settings → Semester: automatic, or a year and semester picked from the ERP's own lists. */
import { useState } from 'react';
import { ArrowsClockwise } from '@/components/icons';
import { useStore } from '@/components/store';
import { Segmented } from '@/components/segmented';
import { termText, yearsNewestFirst } from '@/lib/terms';
import { programName, programTermLabel } from '@/lib/program';
import { Section, Select } from './controls';

/**
 * Which year and semester the shown ERP account syncs: automatic (the newest
 * term with attendance on the ERP) or one picked from the ERP's own lists.
 */
export function SemesterSection() {
  const { activeAccount, snapshot, setTerm, sync } = useStore();
  const options = snapshot?.termOptions ?? null;
  const program = snapshot?.program ?? null;
  const years = options ? yearsNewestFirst(options.years) : [];
  const semesters = options?.semesters ?? [];
  const chosen = activeAccount?.term ?? null;
  const [mode, setMode] = useState<'auto' | 'choose'>(chosen ? 'choose' : 'auto');
  const [year, setYear] = useState(chosen?.academicyear ?? snapshot?.term.academicyear ?? years[0]?.id ?? '');
  const [sem, setSem] = useState(chosen?.semesterid ?? snapshot?.term.semesterid ?? semesters[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!activeAccount) return null;

  const apply = async (term: { academicyear: string; semesterid: string } | null) => {
    setBusy(true);
    setError(null);
    const r = await setTerm(term);
    // Saved but not brought in: say why, and leave the button there to try again.
    if (!r.ok || r.synced === false) setError(r.error ?? (r.ok ? null : 'Could not change the semester.'));
    setBusy(false);
  };
  const pending = busy || sync.running;
  const showing = termText(snapshot?.term);
  const sameAsChosen = chosen && chosen.academicyear === year && chosen.semesterid === sem;

  return (
    <Section id="semester" title="Semester" note="Automatic follows your newest semester (or trimester). Choose one to look back at an older one.">
      <div className="card p-4 sm:p-5">
        <Segmented
          label="Semester choice"
          value={mode}
          onChange={(m) => {
            setMode(m);
            if (m === 'auto' && chosen) void apply(null);
          }}
          options={[
            { value: 'auto', label: 'Automatic' },
            { value: 'choose', label: 'Choose' },
          ]}
        />
        {mode === 'auto' ? (
          <>
            <p className="mt-4 text-[14px] text-fg-2" aria-live="polite">
              {pending ? 'Finding your newest semester…' : showing ? `Showing ${showing}.` : 'Sync once to find your semester.'}
            </p>
            {program && (
              <p className="mt-2 text-[13.5px] text-fg-2 pretty" data-testid="programme">
                <span className="font-semibold text-fg">
                  {programName(program)}
                  {program.branch ? ` · ${program.branch}` : ''}
                </span>
                {programTermLabel(program) ? ` · ${programTermLabel(program)}` : ''}.{' '}
                {program.source ? 'From KL’s programme structure. Moves to the next trimester on its own.' : 'Moves to the next trimester on its own.'}
              </p>
            )}
          </>
        ) : !options ? (
          <p className="mt-4 text-[14px] text-fg-2">Sync once to load the ERP’s list of semesters.</p>
        ) : (
          <div className="mt-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Select id="term-year" label="Academic year" value={year} onChange={setYear} options={years} disabled={pending} />
              <Select id="term-sem" label="Semester" value={sem} onChange={setSem} options={semesters} disabled={pending} />
            </div>
            <button
              type="button"
              className="btn btn-primary press mt-4"
              disabled={pending || !year || !sem || Boolean(sameAsChosen && !error)}
              onClick={() => void apply({ academicyear: year, semesterid: sem })}
            >
              <ArrowsClockwise size={18} className={pending ? 'spin' : ''} aria-hidden />
              {pending ? 'Syncing…' : sameAsChosen ? `Showing ${showing}` : 'Sync this semester'}
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-3 text-[14px] text-det">
            {error}
          </p>
        )}
      </div>
    </Section>
  );
}
