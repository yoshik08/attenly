'use client';

/** Settings → Class timings. */
import { Fragment, useMemo, useState } from 'react';
import { useStoreData } from '@/components/store';
import { cleanTimings, periodCount, timingRows, type PeriodTime } from '@/lib/timings';
import { Section } from './controls';

/**
 * When each period starts and ends, for the shown account: one row per period the ERP
 * timetable has (P1 to the last one with a class). Prefilled with what is in force: the
 * saved times, the ERP's own, or the programme's bell schedule. With none of them, the
 * app hides times and Up next moves on as attendance is marked.
 */
export function TimingsSection() {
  const { snapshot, timings, setTimings, activeAccount } = useStoreData();
  const raw = useMemo(() => snapshot?.timetable ?? [], [snapshot]);
  const count = Math.max(periodCount(raw), timings.saved.at(-1)?.period ?? 0);
  const rows = useMemo(() => timingRows(count, raw, timings), [count, raw, timings]);
  const [draft, setDraft] = useState<Record<number, { start?: string; end?: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);
  const [saved, setSaved] = useState(false);
  if (!activeAccount) return null;

  const valueOf = (period: number, key: 'start' | 'end') => draft[period]?.[key] ?? rows[period - 1]?.[key] ?? '';
  const dirty = rows.some((r) => valueOf(r.period, 'start') !== r.start || valueOf(r.period, 'end') !== r.end);
  const anyKnown = rows.some((r) => r.from != null);
  const problems = rows.flatMap((r) => {
    const start = valueOf(r.period, 'start');
    const end = valueOf(r.period, 'end');
    if (!start && !end) return [];
    if (!start || !end) return [`Give P${r.period} both a start and an end.`];
    return start >= end ? [`P${r.period} has to end after it starts.`] : [];
  });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !dirty) return;
    if (problems.length > 0) {
      setError(problems[0]);
      return;
    }
    // Only what is the account's own: periods saved before, and the ones changed here. A
    // prefilled time left as it was (the ERP's or the programme's) keeps following its source.
    const own = rows.filter((r) => r.from === 'saved' || valueOf(r.period, 'start') !== r.start || valueOf(r.period, 'end') !== r.end);
    const list: PeriodTime[] = cleanTimings(own.map((r) => ({ period: r.period, start: valueOf(r.period, 'start'), end: valueOf(r.period, 'end') })));
    setBusy('save');
    setError(null);
    const res = await setTimings(list.length > 0 ? list : null);
    if (res.ok) {
      setDraft({});
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    } else setError(res.error ?? 'Could not save the timings.');
    setBusy(null);
  };

  const reset = async () => {
    if (busy) return;
    setBusy('reset');
    setError(null);
    const res = await setTimings(null);
    if (res.ok) setDraft({});
    else setError(res.error ?? 'Could not reset the timings.');
    setBusy(null);
  };

  const status =
    timings.source === 'saved'
      ? 'Saved for this account.'
      : timings.source === 'programme'
        ? `Using the ${timings.programme} bell schedule. Change any period to save your own.`
        : anyKnown
          ? 'From the times your ERP timetable prints.'
          : 'Not set. Times are hidden, and Up next moves on to the next class as each one’s attendance is marked.';

  return (
    <Section
      id="timings"
      title="Class timings"
      note="Start and end of each period."
    >
      {count === 0 ? (
        <p className="text-[14px] text-fg-2">Timings can be set once your timetable has synced.</p>
      ) : (
        <form onSubmit={save} className="card p-4 sm:p-5" noValidate aria-label="Class timings">
          <p className="text-[13.5px] text-fg-2 pretty" data-testid="timings-status">
            {status}
          </p>
          <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5">
            <span aria-hidden />
            <p className="label !mb-0">Starts</p>
            <p className="label !mb-0">Ends</p>
            {rows.map((r) => (
              <Fragment key={r.period}>
                <span className="mono w-9 text-[14px] font-semibold">P{r.period}</span>
                <input
                  type="time"
                  className="field tnum"
                  value={valueOf(r.period, 'start')}
                  onChange={(e) => setDraft((d) => ({ ...d, [r.period]: { ...d[r.period], start: e.target.value } }))}
                  aria-label={`P${r.period} starts`}
                  aria-invalid={problems.some((x) => x.startsWith(`Give P${r.period} `) || x.startsWith(`P${r.period} `)) || undefined}
                />
                <input
                  type="time"
                  className="field tnum"
                  value={valueOf(r.period, 'end')}
                  onChange={(e) => setDraft((d) => ({ ...d, [r.period]: { ...d[r.period], end: e.target.value } }))}
                  aria-label={`P${r.period} ends`}
                  aria-invalid={problems.some((x) => x.startsWith(`Give P${r.period} `) || x.startsWith(`P${r.period} `)) || undefined}
                />
              </Fragment>
            ))}
          </div>
          <p className="mt-3 text-[12.5px] text-fg-3 pretty">
            {count} {count === 1 ? 'period' : 'periods'}, as many as your ERP timetable has. Leave a period blank if you don’t know it.
          </p>
          {error && (
            <p role="alert" className="mt-3 text-[14px] text-det">
              {error}
            </p>
          )}
          <button type="submit" className="btn btn-primary btn-lg press mt-4 w-full" disabled={!dirty || busy !== null}>
            {busy === 'save' ? 'Saving…' : saved && !dirty ? 'Saved' : 'Save timings'}
          </button>
        </form>
      )}
      {timings.source === 'saved' && (
        <div className="card mt-3 flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
          <div className="min-w-0">
            <p className="text-[15px] font-semibold">Reset timings</p>
            <p className="mt-0.5 text-[13px] text-fg-2">
              {timings.known.length > 0 ? `Back to the ${timings.programme} bell schedule.` : 'Back to the times your ERP timetable prints, if any.'}
            </p>
          </div>
          <button type="button" className="btn btn-sm press" disabled={busy !== null} onClick={() => void reset()}>
            {busy === 'reset' ? 'Resetting…' : 'Reset timings'}
          </button>
        </div>
      )}
    </Section>
  );
}
