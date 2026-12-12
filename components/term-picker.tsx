'use client';

import Link from 'next/link';
import { useId, useState } from 'react';
import { ArrowCounterClockwise, ArrowsClockwise, CaretDown, X } from '@phosphor-icons/react';
import { useStore } from './store';
import { cn } from './cn';
import { termText, yearsNewestFirst } from '@/lib/terms';
import { stopwatch, useSeconds } from '@/lib/time';

/**
 * "Change" next to the semester a screen shows: opens the year and semester right there
 * instead of sending you to Settings. A pick is saved with the account (in this browser
 * without Google), so it stays after a reload until Reset puts it back to automatic.
 */
export function TermChange({ term }: { term: string }) {
  const { activeAccount } = useStore();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const pinned = activeAccount?.term ?? null;
  return (
    <>
      <button
        type="button"
        className="link text-[13px]"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        Change
      </button>
      {pinned && !open && <ResetTerm compact />}
      {open && (
        <span className="basis-full">
          <TermPanel id={panel} shown={term} onClose={() => setOpen(false)} />
        </span>
      )}
    </>
  );
}

/** Back to the newest semester with attendance. Shown only while a semester is picked. */
function ResetTerm({ compact, onDone }: { compact?: boolean; onDone?: () => void }) {
  const { setTerm, sync } = useStore();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    await setTerm(null);
    setBusy(false);
    onDone?.();
  };
  if (compact) {
    return (
      <button
        type="button"
        className="press inline-flex items-center gap-1 text-[13px] font-medium text-fg-3 hover:text-fg"
        onClick={() => void go()}
        disabled={busy || sync.running}
        title="Go back to the newest semester you have courses in"
      >
        <ArrowCounterClockwise size={13} aria-hidden />
        {busy ? 'Resetting…' : 'Reset'}
      </button>
    );
  }
  return (
    <button type="button" className="btn btn-ghost btn-sm press" onClick={() => void go()} disabled={busy || sync.running}>
      <ArrowCounterClockwise size={15} aria-hidden />
      {busy ? 'Resetting…' : 'Reset to automatic'}
    </button>
  );
}

function Field({ id, label, value, onChange, options, disabled }: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { id: string; label: string }[];
  disabled?: boolean;
}) {
  return (
    <div className="min-w-0">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <select id={id} className="field appearance-none pr-10" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        <CaretDown size={16} className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-fg-2" aria-hidden />
      </div>
    </div>
  );
}

function TermPanel({ id, shown, onClose }: { id: string; shown: string; onClose: () => void }) {
  const { snapshot, activeAccount, setTerm, sync, local } = useStore();
  const options = snapshot?.termOptions ?? null;
  const years = options ? yearsNewestFirst(options.years) : [];
  const semesters = options?.semesters ?? [];
  const pinned = activeAccount?.term ?? null;
  const [year, setYear] = useState(pinned?.academicyear ?? snapshot?.term.academicyear ?? years[0]?.id ?? '');
  const [sem, setSem] = useState(pinned?.semesterid ?? snapshot?.term.semesterid ?? semesters[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const tick = useSeconds(busy);
  const fid = useId();

  const showing = snapshot?.term && snapshot.term.academicyear === year && snapshot.term.semesterid === sem;
  const label = termText({
    semester: semesters.find((s) => s.id === sem)?.label,
    yearLabel: years.find((y) => y.id === year)?.label,
  });

  const apply = async () => {
    setBusy(true);
    setError(null);
    setStartedAt(Date.now());
    const r = await setTerm({ academicyear: year, semesterid: sem });
    setBusy(false);
    if (!r.ok) setError(r.error ?? 'Could not change the semester.');
  };
  const pending = busy || sync.running;
  // The pick is saved even when the ERP was too slow to send it this time.
  const late = !busy && pinned && pinned.academicyear === year && pinned.semesterid === sem && !showing && sync.code && sync.code !== 'synced' && sync.code !== 'fresh';

  return (
    <div id={id} role="group" aria-label="Change semester" className="card mt-3 w-full max-w-[560px] p-4 text-fg sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[15px] font-semibold">Show another semester</p>
          <p className="mt-0.5 text-[13px] text-fg-2 pretty">
            {pinned ? `Kept on ${shown || 'the one you picked'} until you reset it.` : `Automatic: the newest semester you have courses in${shown ? `, now ${shown}` : ''}.`}
          </p>
        </div>
        <button type="button" className="icon-btn press -mr-1 -mt-1 !h-9 !w-9 shrink-0" onClick={onClose} aria-label="Close">
          <X size={15} weight="bold" aria-hidden />
        </button>
      </div>
      {!options ? (
        <p className="mt-4 text-[14px] text-fg-2">Sync once to load the ERP&rsquo;s list of semesters.</p>
      ) : (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field id={`${fid}-year`} label="Academic year" value={year} onChange={setYear} options={years} disabled={pending} />
            <Field id={`${fid}-sem`} label="Semester" value={sem} onChange={setSem} options={semesters} disabled={pending} />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-primary btn-sm press" disabled={pending || !year || !sem || Boolean(showing && pinned)} onClick={() => void apply()}>
              <ArrowsClockwise size={16} className={busy ? 'spin' : ''} aria-hidden />
              {busy ? `Syncing · ${stopwatch(tick - startedAt)}` : showing && pinned ? `Showing ${label}` : `Show ${label || 'this semester'}`}
            </button>
            {pinned && <ResetTerm />}
          </div>
        </>
      )}
      <p className="mt-3 text-[12.5px] text-fg-3 pretty" aria-live="polite">
        {busy
          ? 'Pulling that semester from the ERP. When it’s slow this takes a minute or more; Attenly waits for it.'
          : late
            ? `Saved. The ERP didn’t send ${label || 'it'} yet (${sync.message ?? 'it was too slow'}); the background sync keeps trying.`
            : local
              ? 'Saved in this browser, so it stays after a reload.'
              : 'Saved with your account, so it stays after a reload, on every device.'}{' '}
        {!busy && (
          <Link href="/settings#semester" className="link">
            More in Settings
          </Link>
        )}
      </p>
      {error && (
        <p role="alert" className={cn('mt-2 text-[13.5px] text-det')}>
          {error}
        </p>
      )}
    </div>
  );
}
