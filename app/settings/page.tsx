'use client';

import Link from 'next/link';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { ArrowsClockwise, CaretDown, IdentificationCard, Lightning, Minus, PencilSimple, Plus, SignOut, Stop, Trash, X } from '@phosphor-icons/react';
import { useStore } from '@/components/store';
import type { AccountView } from '@/lib/db/users';
import { Sheet } from '@/components/overlay';
import { LinkForm } from '@/components/link-form';
import { BootScreen } from '@/components/states';
import { SignIn } from '@/components/gate';
import { PageHeader } from '@/components/page';
import { cn } from '@/components/cn';
import { COMPONENT_LABELS, COMPONENT_ORDER, DEFAULT_TARGET, DEFAULT_WEIGHTS, TARGETS, type ComponentKey } from '@/lib/math';
import { ago, stopwatch, useNow, useSeconds } from '@/lib/time';
import { Segmented } from '@/components/segmented';
import { TargetStepper } from '@/components/target-stepper';
import { termText, yearsNewestFirst } from '@/lib/terms';
import { courseTitle, summarize } from '@/lib/insights';
import { scriptableWidget } from '@/lib/scriptable';
import { BASE_PATH } from '@/lib/api';
import { useTheme } from '@/components/theme';
import type { Theme } from '@/lib/theme';
import { ROOM_MAX, roomKey, type RoomChange } from '@/lib/prefs';
import { cleanTimings, periodCount, timingRows, type PeriodTime } from '@/lib/timings';
import { programName, programTermLabel } from '@/lib/program';
import { LABEL_MAX } from '@/lib/label';
import { cleanSgpa, groupBySemester } from '@/lib/gpa';
import { useSgpaEdits } from '@/components/sgpa-edits';

export default function SettingsPage() {
  const { phase } = useStore();
  if (phase === 'boot') return <BootScreen />;
  if (phase === 'signed-out') return <SignIn />;
  return <Settings />;
}

function Section({ id, title, children, note }: { id?: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 pt-10">
      <h2 className="h2 text-[18px]">{title}</h2>
      {note && <p className="mt-1.5 max-w-[62ch] text-[13.5px] leading-relaxed text-fg-2 pretty">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** A two-step destructive button: the first tap arms it, the second confirms. */
function ConfirmButton({ label, confirm, onConfirm, busy }: { label: string; confirm: string; onConfirm: () => void; busy?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 5000);
    return () => window.clearTimeout(t);
  }, [armed]);
  return (
    <button
      type="button"
      className="btn btn-danger btn-sm press"
      data-armed={armed}
      disabled={busy}
      onClick={() => (armed ? (setArmed(false), onConfirm()) : setArmed(true))}
    >
      <Trash size={15} aria-hidden />
      {busy ? 'Removing…' : armed ? confirm : label}
    </button>
  );
}

function Select({
  id,
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { id: string; label: string }[];
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <select
          id={id}
          className="field appearance-none pr-10"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        >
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

/**
 * Which year and semester the shown ERP account syncs: automatic (the newest
 * term with attendance on the ERP) or one picked from the ERP's own lists.
 */
function SemesterSection() {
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
    if (!r.ok) setError(r.error ?? 'Could not change the semester.');
    setBusy(false);
  };
  const pending = busy || sync.running;
  const showing = termText(snapshot?.term);
  const sameAsChosen = chosen && chosen.academicyear === year && chosen.semesterid === sem;

  return (
    <Section
      id="semester"
      title="Semester"
      note="Automatic follows your newest semester (or trimester). Choose one to look back at an older one."
    >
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
              {program.source
                ? 'From KL’s programme structure. Moves to the next trimester on its own.'
                : 'Moves to the next trimester on its own.'}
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

/** What a target means against the college's fixed bands. */
function targetNote(t: number): string {
  if (t >= 85) return `Budgets aim at ${t}%${t > 85 ? ', above the 85% safe line' : ''}: a course under it can still be condoned down to 75%.`;
  if (t >= 75) return `Budgets aim at ${t}%: ${t === 75 ? 'the condonation floor' : 'inside the condonation band'}, with detention below 65%.`;
  return `Budgets aim at ${t}%: below the 75% condonation line, so a course on target still needs a medical certificate${t < 65 ? ' and is detained under 65%' : ''}.`;
}

/** A whole-percent target, TARGET_MIN–TARGET_MAX, one step at a time or typed. */

function NumberField({
  id,
  label,
  value,
  onCommit,
  min,
  max,
  hint,
}: {
  id: string;
  label: string;
  value: number;
  onCommit: (v: number) => void;
  min: number;
  max: number;
  hint?: string;
}) {
  const [text, setText] = useState(String(value));
  const [prev, setPrev] = useState(value);
  if (value !== prev) {
    setPrev(value);
    setText(String(value));
  }
  const n = Number(text);
  const valid = text.trim() !== '' && Number.isFinite(n) && n >= min && n <= max;
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="field tnum"
        inputMode="decimal"
        value={text}
        aria-invalid={valid ? undefined : true}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(v) && v >= min && v <= max) onCommit(v);
        }}
        onBlur={() => {
          if (!valid) setText(String(value));
        }}
      />
      {hint && <p className="mt-1.5 text-[12px] text-fg-3">{hint}</p>}
    </div>
  );
}

function WidgetSection() {
  const { snapshot, settings, active, local } = useStore();
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const subjects = snapshot?.attendance ?? [];
    const origin = window.location.origin + BASE_PATH;
    setError(null);
    let live: string | null = null;
    if (!local && active) {
      try {
        const r = await fetch(`${BASE_PATH}/api/widget`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: active, settings }),
        });
        const d = (await r.json()) as { token?: string; error?: string };
        if (d.token) live = `${origin}/api/widget?t=${d.token}`;
        else setError(d.error ?? 'Couldn’t make a live link; the copied script won’t update itself.');
      } catch {
        setError('Couldn’t make a live link; the copied script won’t update itself.');
      }
    }
    const code = scriptableWidget(
      subjects.map((x) => summarize(x, settings)),
      settings.target,
      snapshot ? new Date(snapshot.syncedAt).getTime() : null,
      origin,
      live,
      active,
    );
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      setError('This browser didn’t let Attenly copy. Allow clipboard access for this site, or try again from Safari.');
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <Section
      title="iPhone widget"
      note="A 4×2 grid of your courses for the Scriptable app. Paste it as a new script, then add a Medium widget. Copy it again after changing your target or weights."
    >
      <div className="card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
        <p className="text-[15px] font-semibold">Scriptable widget</p>
        <button type="button" className="btn btn-sm press" disabled={!snapshot} onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy script'}
        </button>
      </div>
      {error && <p className="mt-2 text-[13px] text-fg-3">{error}</p>}
    </Section>
  );
}

/**
 * When each period starts and ends, for the shown account: one row per period the ERP
 * timetable has (P1 to the last one with a class). Prefilled with what is in force: the
 * saved times, the ERP's own, or the programme's bell schedule. With none of them, the
 * app hides times and Up next moves on as attendance is marked.
 */
function TimingsSection() {
  const { snapshot, timings, setTimings, activeAccount } = useStore();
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

const THEME_NOTES: Record<Theme, string> = {
  dark: 'Default.',
  light: 'Warm cream. Easier on the eyes in daylight.',
  oled: 'Pure black. Saves battery on OLED screens.',
};

/** Dark (the default), light or OLED, for this device. */
function ThemeSection() {
  const [theme, setTheme] = useTheme();
  return (
    <Section id="theme" title="Theme" note="On this device.">
      <div className="card p-4 sm:p-5">
        <Segmented
          label="Theme"
          value={theme}
          onChange={setTheme}
          stretch
          options={[
            { value: 'dark', label: 'Dark', aria: 'Dark (default)' },
            { value: 'light', label: 'Light' },
            { value: 'oled', label: 'OLED' },
          ]}
        />
        <p className="mt-3 text-[13.5px] text-fg-2 pretty" aria-live="polite">
          {THEME_NOTES[theme]}
        </p>
      </div>
    </Section>
  );
}

/** Every room on the timetable: the room as the ERP has it (left) and the room it is now (right, blank until typed). */
function RoomChangesSection() {
  const { snapshot, roomChanges, setRoomChanges } = useStore();
  const rooms = useMemo(() => {
    const seen = new Map<string, string>();
    for (const d of snapshot?.timetable ?? []) {
      for (const p of d.periods) {
        const room = p.room.replace(/\s+/g, ' ').trim();
        if (room && !seen.has(roomKey(room))) seen.set(roomKey(room), room);
      }
    }
    return [...seen.values()].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
  }, [snapshot]);
  const saved = useMemo(() => new Map(roomChanges.map((c) => [roomKey(c.current), c.updated])), [roomChanges]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);

  const valueOf = (room: string) => draft[roomKey(room)] ?? saved.get(roomKey(room)) ?? '';
  const dirty = rooms.some((r) => valueOf(r).trim() !== (saved.get(roomKey(r)) ?? ''));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !dirty) return;
    setBusy('save');
    setError(null);
    // Rooms on the timetable take what is typed; changes for rooms it no longer lists are kept.
    const onTimetable = new Set(rooms.map(roomKey));
    const list: RoomChange[] = roomChanges.filter((c) => !onTimetable.has(roomKey(c.current)));
    for (const r of rooms) {
      const updated = valueOf(r).trim();
      if (updated) list.push({ current: r, updated });
    }
    const res = await setRoomChanges(list);
    if (res.ok) setDraft({});
    else setError(res.error ?? 'Could not save that.');
    setBusy(null);
  };

  const reset = async () => {
    if (busy) return;
    setBusy('reset');
    setError(null);
    const res = await setRoomChanges([]);
    if (res.ok) setDraft({});
    else setError(res.error ?? 'Could not reset that.');
    setBusy(null);
  };

  return (
    <Section
      id="room-changes"
      title="Room changes"
      note="Class moved? Type the new room next to the old one. Leave blank to keep it."
    >
      {rooms.length === 0 ? (
        <p className="text-[14px] text-fg-2">Rooms can be changed once your timetable has synced.</p>
      ) : (
        <form onSubmit={save} className="card p-4 sm:p-5" noValidate>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
            <p className="label !mb-0">Current room</p>
            <p className="label !mb-0">Updated room</p>
            {rooms.map((r) => (
              <Fragment key={roomKey(r)}>
                <div className="flex min-h-[44px] items-center">
                  <span className="mono truncate text-[14px] font-medium" title={r}>
                    {r}
                  </span>
                </div>
                <input
                  className="field"
                  value={valueOf(r)}
                  onChange={(e) => setDraft((d) => ({ ...d, [roomKey(r)]: e.target.value }))}
                  maxLength={ROOM_MAX}
                  aria-label={`Updated room for ${r}`}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Fragment>
            ))}
          </div>
          {error && (
            <p role="alert" className="mt-3 text-[14px] text-det">
              {error}
            </p>
          )}
          <button type="submit" className="btn btn-primary btn-lg press mt-4 w-full" disabled={!dirty || busy !== null}>
            {busy === 'save' ? 'Saving…' : 'Save rooms'}
          </button>
        </form>
      )}
      <div className="card mt-3 flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
        <div className="min-w-0">
          <p className="text-[15px] font-semibold">Reset rooms</p>
          <p className="mt-0.5 text-[13px] text-fg-2">Back to the rooms your timetable lists.</p>
        </div>
        <button type="button" className="btn btn-sm press" disabled={roomChanges.length === 0 || busy !== null} onClick={() => void reset()}>
          {busy === 'reset' ? 'Resetting…' : 'Reset rooms'}
        </button>
      </div>
    </Section>
  );
}

/** An account's nickname, edited in place on its card: Enter saves, Escape puts it back, empty shows the ID. */
function NicknameForm({ account, onDone }: { account: AccountView; onDone: () => void }) {
  const { renameAccount } = useStore();
  const [draft, setDraft] = useState(account.label ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `nick-${account.universityId}`;
  return (
    <form
      className="w-full"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const r = await renameAccount(account.universityId, draft.trim() ? draft : null);
        setBusy(false);
        if (r.ok) onDone();
        else setError(r.error ?? 'Could not save the nickname.');
      }}
    >
      <label htmlFor={id} className="label !mb-1.5">
        Nickname for <span className="mono">{account.universityId}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          className="field !min-h-[40px] min-w-0 max-w-[280px] flex-1 !text-[15px]"
          value={draft}
          maxLength={LABEL_MAX}
          placeholder="Me, Sister, Roommate…"
          autoComplete="off"
          autoFocus
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-note`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onDone();
            }
          }}
        />
        <button type="submit" className="btn btn-primary btn-sm press" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn btn-secondary btn-sm press" onClick={onDone} disabled={busy}>
          Cancel
        </button>
      </div>
      <p id={`${id}-note`} className={cn('mt-1.5 text-[12.5px]', error ? 'text-det' : 'text-fg-3')} role={error ? 'alert' : undefined}>
        {error ?? 'Shown in the account menu and here. Leave it empty to show the University ID.'}
      </p>
    </form>
  );
}

function Settings() {
  const store = useStore();
  const { settings, updateSettings, accounts, active, user, snapshot, local } = store;
  const { target, weights, tcbr, courseTargets } = settings;
  const now = useNow(30_000);
  const [customOpen, setCustomOpen] = useState(false);
  const customTarget = customOpen || !TARGETS.includes(target);
  const setCourseTarget = (code: string, v: number | null) => {
    const next = { ...courseTargets };
    if (v == null) delete next[code];
    else next[code] = v;
    updateSettings({ courseTargets: next });
  };
  const [repair, setRepair] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const { persist, persistSync, stopPersist } = store;
  const persisting = Boolean(persist && !persist.done);
  const tick = useSeconds(persisting);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [accError, setAccError] = useState<string | null>(null);
  const [cleared, setCleared] = useState(false);
  // Re-mount the semester picker when the shown account or its synced term changes.
  const activeAccountKey = `${active ?? ''}|${store.activeAccount?.term ? `${store.activeAccount.term.academicyear}:${store.activeAccount.term.semesterid}` : 'auto'}|${snapshot?.termOptions ? 'o' : ''}`;

  const setTcbr = (code: string, v: number) => {
    const perCourse = { ...tcbr.perCourse };
    if (v <= 0) delete perCourse[code];
    else perCourse[code] = v;
    updateSettings({ tcbr: { ...tcbr, perCourse } });
  };

  return (
    <div className="page-in max-w-[780px]">
      <PageHeader title="Settings" />

      <Section
        id="accounts"
        title={local ? 'ERP account' : 'ERP accounts'}
        note={
          local
            ? 'Signed in without Google, so everything stays in this browser.'
            : 'The primary account opens first.'
        }
      >
        {accounts.length === 0 ? (
          <p className="text-[14px] text-fg-2">No ERP account linked yet. Link one on the Attendance tab.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {accounts.map((a) => (
              <li key={a.universityId} className="card p-4 sm:p-5">
                <div className="flex items-start gap-3.5">
                  <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-raised hair">
                    <IdentificationCard size={22} className="text-fg-2" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    {naming === a.universityId ? (
                      <NicknameForm account={a} onDone={() => setNaming(null)} />
                    ) : (
                      <>
                        <p className="flex flex-wrap items-center gap-2 text-[16px] font-semibold">
                          <span className="min-w-0 break-words">{a.label ?? <span className="mono">{a.universityId}</span>}</span>
                          {!local && a.primary && <span data-tone="none" className="chip !min-h-[22px] !text-[11px]">primary</span>}
                          {!local && a.universityId === active && <span data-tone="safe" className="chip !min-h-[22px] !text-[11px]">showing</span>}
                          <button
                            type="button"
                            className="press -my-1 inline-flex h-7 items-center gap-1 rounded-full px-2 text-[12.5px] font-medium text-fg-3 hover:bg-raised hover:text-fg"
                            onClick={() => setNaming(a.universityId)}
                            aria-label={a.label ? `Rename ${a.label} (${a.universityId})` : `Add nickname for ${a.universityId}`}
                          >
                            <PencilSimple size={14} aria-hidden />
                            {a.label ? 'Rename' : 'Add nickname'}
                          </button>
                        </p>
                        {a.label && <p className="mono text-[12.5px] text-fg-3">{a.universityId}</p>}
                      </>
                    )}
                    {a.universityId === active && persisting ? (
                      <p className="mt-1 text-[13px] text-fg-2 tnum" role="status">
                        Force sync · waiting for the ERP {stopwatch(tick - persist!.startedAt)}
                      </p>
                    ) : (
                      <p className={cn('mt-1 text-[13px]', a.needsPassword ? 'text-cond' : a.lastError ? 'text-det' : 'text-fg-2')}>
                        {a.needsPassword
                          ? (a.lastError?.message ?? 'Syncing is paused until you enter the ERP password again.')
                          : a.lastError
                            ? `Last sync didn’t finish: ${a.lastError.message}`
                            : a.lastSyncAt
                              ? `Synced ${ago(a.lastSyncAt, now)}`
                              : 'Not synced yet'}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 hair-t pt-4">
                  <div className="flex flex-wrap gap-2">
                    {a.universityId !== active && (
                      <button type="button" className="btn btn-secondary btn-sm press" onClick={() => void store.switchAccount(a.universityId)}>
                        Show this account
                      </button>
                    )}
                    {!local && !a.primary && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm press"
                        disabled={busyId === a.universityId}
                        onClick={async () => {
                          setBusyId(a.universityId);
                          setAccError(null);
                          const r = await store.makePrimary(a.universityId);
                          if (!r.ok) setAccError(r.error ?? null);
                          setBusyId(null);
                        }}
                      >
                        Make primary
                      </button>
                    )}
                    <button type="button" className={cn('btn btn-sm press', a.needsPassword ? 'btn-primary' : 'btn-secondary')} onClick={() => setRepair(a.universityId)}>
                      {a.needsPassword ? 'Enter password' : 'Change password'}
                    </button>
                    {a.universityId === active && !a.needsPassword &&
                      (persisting ? (
                        <button type="button" className="btn btn-secondary btn-sm press" onClick={stopPersist} disabled={persist!.stopping}>
                          <Stop size={14} weight="fill" aria-hidden />
                          {persist!.stopping ? 'Stopping…' : 'Stop waiting'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm press"
                          onClick={() => void persistSync()}
                          title="For a slow ERP: waits for every page to load instead of giving up"
                        >
                          <Lightning size={14} weight="fill" aria-hidden />
                          Force sync
                        </button>
                      ))}
                  </div>
                  {!local && (
                    <ConfirmButton
                      label="Remove"
                      confirm="Remove it and its data"
                      busy={busyId === `rm-${a.universityId}`}
                      onConfirm={async () => {
                        setBusyId(`rm-${a.universityId}`);
                        setAccError(null);
                        const r = await store.removeAccount(a.universityId);
                        if (!r.ok) setAccError(r.error ?? null);
                        setBusyId(null);
                      }}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {accError && (
          <p role="alert" className="mt-3 text-[14px] text-det">
            {accError}
          </p>
        )}
        {!local && (
          <button type="button" className="btn btn-secondary press mt-3" onClick={() => setAdding(true)}>
            <Plus size={16} aria-hidden /> Link another ERP account
          </button>
        )}
      </Section>

      <SemesterSection key={activeAccountKey} />

      <TimingsSection key={`timings-${active ?? ''}`} />

      <ThemeSection />

      <Section id="up-next" title="Up next" note="The next-class card at the top of Attendance. On this device.">
        <div className="grouped">
          <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
            <span id="hide-up-next-label" className="text-[15px] font-medium">
              Remove up next bar
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.hideUpNext}
              aria-labelledby="hide-up-next-label"
              onClick={() => updateSettings({ hideUpNext: !settings.hideUpNext })}
              className="switch press"
            />
          </div>
        </div>
        {settings.hideUpNext && (
          <p className="mt-2.5 text-[13px] text-fg-2 pretty">
            Removed. Each course still shows its next class, and{' '}
            <Link href="/plan" className="link">
              Plan the day
            </Link>{' '}
            still lists the whole day.
          </p>
        )}
      </Section>

      <Section
        id="exact"
        title="Exact percentages"
        note="Off, every figure is the whole number the ERP shows, rounded up. On, figures read to two decimals and are never rounded, and bands, budgets and verdicts go by that figure too, so 84.21 counts as under 85. On this device."
      >
        <div className="grouped">
          <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
            <span id="exact-pct-label" className="text-[15px] font-medium">
              Show two decimals
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.exactPct}
              aria-labelledby="exact-pct-label"
              onClick={() => updateSettings({ exactPct: !settings.exactPct })}
              className="switch press"
            />
          </div>
        </div>
      </Section>

      <RoomChangesSection />

      <Section
        id="target"
        title="Target attendance"
        note="Every budget, ring and verdict in the app aims at this. The college's bands (85, 75, 65) don't change."
      >
        <div className="card p-4 sm:p-5">
        <Segmented
          label="Target attendance"
          value={customTarget ? 'custom' : String(target)}
          onChange={(v) => {
            if (v === 'custom') setCustomOpen(true);
            else {
              setCustomOpen(false);
              updateSettings({ target: Number(v) });
            }
          }}
          options={[
            ...TARGETS.map((t) => ({
              value: String(t),
              label: `${t}%`,
              hint: t === 75 ? 'Hold the condonation line' : 'Hold the safe line',
            })),
            { value: 'custom', label: 'Custom', hint: customTarget ? `${target}%` : 'Any figure' },
          ]}
        />
        {customTarget && (
          <div className="mt-4 flex items-center justify-between gap-3">
            <span id="target-custom-label" className="text-[15px] font-medium">
              Your target
            </span>
            <TargetStepper labelledBy="target-custom-label" value={target} onChange={(v) => updateSettings({ target: v })} />
          </div>
        )}
        <p className="mt-3 text-[13.5px] text-fg-2 pretty">{targetNote(target)}</p>
        {target !== DEFAULT_TARGET && (
          <button
            type="button"
            className="btn btn-secondary btn-sm press mt-4"
            onClick={() => {
              setCustomOpen(false);
              updateSettings({ target: DEFAULT_TARGET });
            }}
          >
            Back to {DEFAULT_TARGET}%
          </button>
        )}
        </div>
      </Section>

      <Section
        id="course-targets"
        title="Targets per course"
        note="A different target for one course. Everything else keeps the one above."
      >
        <div className="grouped">
          {(snapshot?.attendance ?? []).length === 0 && (
            <p className="px-4 py-3.5 text-[14px] text-fg-2 sm:px-5">Courses appear here after your first sync.</p>
          )}
          {(snapshot?.attendance ?? []).map((s) => {
            const own = courseTargets[s.code];
            const labelId = `ct-${s.code}`;
            return (
              <div key={s.code} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
                <div className="min-w-[10rem] flex-1">
                  <p id={labelId} className="truncate text-[14px] font-medium">
                    {courseTitle(s.title, s.code)}
                  </p>
                  <p className="text-[12px] text-fg-3">
                    <span className="mono">{s.code}</span>
                    {own == null ? ` · uses ${target}%` : ' · own target'}
                  </p>
                </div>
                {own == null ? (
                  <button type="button" className="btn btn-secondary btn-sm press" onClick={() => setCourseTarget(s.code, target)}>
                    Set own
                  </button>
                ) : (
                  <div className="ml-auto flex items-center gap-2">
                    <TargetStepper labelledBy={labelId} value={own} onChange={(v) => setCourseTarget(s.code, v)} />
                    <button
                      type="button"
                      className="icon-btn press !h-10 !w-10"
                      onClick={() => setCourseTarget(s.code, null)}
                      aria-label={`Use ${target}% for ${s.code} again`}
                    >
                      <X size={15} weight="bold" aria-hidden />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {Object.keys(courseTargets).length > 0 && (
          <button type="button" className="btn btn-secondary btn-sm press mt-3" onClick={() => updateSettings({ courseTargets: {} })}>
            Every course back to {target}%
          </button>
        )}
      </Section>

      <SgpaSection />

      <Section title="Class weights" note="The ERP uses 100 / 100 / 50 / 25.">
        <div className="card p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {COMPONENT_ORDER.map((k: ComponentKey) => (
            <NumberField key={k} id={`w-${k}`} label={COMPONENT_LABELS[k]} value={weights[k]} min={0} max={1000} onCommit={(v) => updateSettings({ weights: { ...weights, [k]: v } })} />
          ))}
        </div>
        <button type="button" className="btn btn-secondary btn-sm press mt-4" onClick={() => updateSettings({ weights: DEFAULT_WEIGHTS })}>
          Reset to {DEFAULT_WEIGHTS.L} / {DEFAULT_WEIGHTS.T} / {DEFAULT_WEIGHTS.P} / {DEFAULT_WEIGHTS.S}
        </button>
        </div>
      </Section>

      <Section title="Late-joiner fix" note="Joined late? Leave out the classes held before you registered, per course.">
        <div className="grouped">
          <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
            <span id="tcbr-label" className="text-[15px] font-medium">Leave out classes held before I registered</span>
            <button
              type="button"
              role="switch"
              aria-checked={tcbr.enabled}
              aria-labelledby="tcbr-label"
              onClick={() => updateSettings({ tcbr: { ...tcbr, enabled: !tcbr.enabled } })}
              className="switch press"
            />
          </div>
          {tcbr.enabled && (snapshot?.attendance ?? []).length === 0 && (
            <p className="px-4 py-3.5 text-[14px] text-fg-2 sm:px-5">Courses appear here after your first sync.</p>
          )}
          {tcbr.enabled &&
            (snapshot?.attendance ?? []).map((s) => {
              const v = tcbr.perCourse[s.code] ?? 0;
              return (
                <div key={s.code} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium">{courseTitle(s.title, s.code)}</p>
                    <p className="mono text-[12px] text-fg-3">{s.code}</p>
                  </div>
                  <div className="flex items-center gap-1" role="group" aria-label={`Classes before registration for ${s.code}`}>
                    <button type="button" className="icon-btn press !h-10 !w-10" disabled={v <= 0} onClick={() => setTcbr(s.code, v - 1)} aria-label="One fewer">
                      <Minus size={15} weight="bold" aria-hidden />
                    </button>
                    <span className="figure w-8 text-center text-[20px]">{v}</span>
                    <button type="button" className="icon-btn press !h-10 !w-10" disabled={v >= 60} onClick={() => setTcbr(s.code, v + 1)} aria-label="One more">
                      <Plus size={15} weight="bold" aria-hidden />
                    </button>
                  </div>
                </div>
              );
            })}
        </div>
      </Section>

      <WidgetSection />

      {local ? (
        <Section title="Signed in without Google" note="Your login and data stay in this browser. Signing out clears them.">
          <div className="card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
            <p className="min-w-0 text-[15px] font-semibold">
              <span className="mono">{active}</span>
            </p>
            <button type="button" className="btn btn-danger btn-sm press" onClick={() => void store.signOut()}>
              <SignOut size={15} aria-hidden /> Sign out
            </button>
          </div>
        </Section>
      ) : (
        <>
          <Section title="Google account">
            <div className="card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold">{user?.name ?? 'Signed in'}</p>
                {user?.email && <p className="truncate text-[13.5px] text-fg-2">{user.email}</p>}
              </div>
              <button type="button" className="btn btn-danger btn-sm press" onClick={() => void store.signOut()}>
                <SignOut size={15} aria-hidden /> Sign out of Google
              </button>
            </div>
          </Section>

          <Section title="This device" note="A copy of your last sync and settings, so the app opens instantly.">
            {cleared ? (
              <p className="text-[14px] text-safe">Cleared. The next load pulls everything from the cloud again.</p>
            ) : (
              <ConfirmButton
                label="Forget data on this device"
                confirm="Yes, forget it"
                onConfirm={() => {
                  store.clearDevice();
                  setCleared(true);
                }}
              />
            )}
          </Section>
        </>
      )}

      <p className="pt-12 text-[12.5px] text-fg-3">
        Attenly is an unofficial student project, not affiliated with KL University.{' '}
        <Link href="/privacy" className="link">
          Privacy
        </Link>
      </p>

      <Sheet open={repair !== null} onClose={() => setRepair(null)} title={accounts.find((a) => a.universityId === repair)?.needsPassword ? 'Enter your ERP password' : 'Change the saved password'}>
        {repair && (
          <LinkForm
            mode="repair"
            universityId={repair}
            onLinked={(linked) => {
              setRepair(null);
              void store.onLinked(linked);
            }}
          />
        )}
      </Sheet>
      <Sheet open={adding} onClose={() => setAdding(false)} title="Link another ERP account">
        {adding && (
          <LinkForm
            mode="add"
            onLinked={(linked) => {
              setAdding(false);
              void store.onLinked(linked);
            }}
          />
        )}
      </Sheet>
    </div>
  );
}

/** "2025-2026" → "2025–2026". */
const yearText = (y: string) => y.replace(/(\d{4})\s*-\s*(\d{2,4})/, '$1–$2');

/**
 * Your own SGPA per semester, in place of the ERP's: the CGPA page works the CGPA out from
 * them and marks each one edited, with the ERP's figure beside it. On this device.
 */
function SgpaSection() {
  const { snapshot } = useStore();
  const { edits, setSgpa, clear } = useSgpaEdits();
  const semesters = useMemo(
    () => [...groupBySemester(snapshot?.cgpaRows ?? []).semesters].reverse().filter((t) => t.credits > 0),
    [snapshot],
  );
  const edited = semesters.filter((t) => edits[t.key] != null && edits[t.key] !== t.gpa).length;
  return (
    <Section
      id="sgpa"
      title="Your own SGPA"
      note="A figure of your own for a semester, used instead of the ERP's. The CGPA page works the CGPA out from it and marks it edited, with the ERP's beside it. On this device."
    >
      <div className="grouped">
        {semesters.length === 0 && <p className="px-4 py-3.5 text-[14px] text-fg-2 sm:px-5">Semesters appear here once the ERP has grades.</p>}
        {semesters.map((t) => {
          const id = `sgpa-${t.key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
          const own = edits[t.key];
          const isEdited = own != null && own !== t.gpa;
          return (
            <div key={t.key} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
              <div className="min-w-0 flex-1">
                <label htmlFor={id} className="block truncate text-[14px] font-medium">
                  {yearText(t.academicYear)} · {t.semester}
                </label>
                <p className="text-[12px] text-fg-3 tnum">
                  ERP {t.gpa == null ? '—' : t.gpa.toFixed(2)} · {t.credits} credits
                  {isEdited ? ' · edited' : ''}
                </p>
              </div>
              <SgpaField id={id} value={isEdited ? own : null} placeholder={t.gpa == null ? '' : t.gpa.toFixed(2)} onCommit={(v) => setSgpa(t.key, v == null || v === t.gpa ? null : v)} />
              {isEdited && (
                <button
                  type="button"
                  className="icon-btn press !h-10 !w-10 shrink-0"
                  onClick={() => setSgpa(t.key, null)}
                  aria-label={`Use the ERP's SGPA for ${t.semester} ${t.academicYear} again`}
                >
                  <X size={15} weight="bold" aria-hidden />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {edited > 0 && (
        <button type="button" className="btn btn-secondary btn-sm press mt-3" onClick={clear}>
          Every semester back to the ERP&rsquo;s
        </button>
      )}
    </Section>
  );
}

/** An SGPA from 0 to 10, saved when it is left or Enter is pressed; empty puts the ERP's back. */
function SgpaField({ id, value, placeholder, onCommit }: { id: string; value: number | null; placeholder: string; onCommit: (v: number | null) => void }) {
  const shown = value == null ? '' : value.toFixed(2);
  const [text, setText] = useState(shown);
  const [prev, setPrev] = useState(shown);
  if (shown !== prev) {
    setPrev(shown);
    setText(shown);
  }
  const valid = text.trim() === '' || cleanSgpa(text) != null;
  const commit = () => {
    if (text.trim() === '') return onCommit(null);
    const v = cleanSgpa(text);
    if (v == null) setText(shown);
    else onCommit(v);
  };
  return (
    <input
      id={id}
      className="field tnum !min-h-10 !w-[92px] shrink-0 text-center"
      inputMode="decimal"
      placeholder={placeholder}
      value={text}
      aria-invalid={valid ? undefined : true}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}
