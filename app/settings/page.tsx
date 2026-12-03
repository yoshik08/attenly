'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowRight, ArrowsClockwise, CaretDown, IdentificationCard, MapPin, Minus, Plus, SignOut, Trash, X } from '@phosphor-icons/react';
import { useStore } from '@/components/store';
import { Sheet } from '@/components/overlay';
import { LinkForm } from '@/components/link-form';
import { BootScreen } from '@/components/states';
import { SignIn } from '@/components/gate';
import { PageHeader } from '@/components/page';
import { cn } from '@/components/cn';
import { COMPONENT_LABELS, COMPONENT_ORDER, DEFAULT_TARGET, DEFAULT_WEIGHTS, TARGETS, TARGET_MAX, TARGET_MIN, cleanTarget, type ComponentKey } from '@/lib/math';
import { ago, useNow } from '@/lib/time';
import { Segmented } from '@/components/segmented';
import { termText, yearsNewestFirst } from '@/lib/terms';
import { courseTitle, summarize } from '@/lib/insights';
import { scriptableWidget } from '@/lib/scriptable';
import { BASE_PATH } from '@/lib/api';
import { useTheme } from '@/components/theme';
import type { Theme } from '@/lib/theme';
import { current, dayOf, daysBetween, isDay, MAX_SPAN_DAYS, newId, ROOM_MAX, type RoomChange } from '@/lib/prefs';
import { fmtRange } from '@/components/dates';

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
      note="Attenly shows the newest semester you have courses in on the ERP. Pick one yourself to look back at an earlier semester."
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
        <p className="mt-4 text-[14px] text-fg-2" aria-live="polite">
          {pending ? 'Finding your newest semester…' : showing ? `Showing ${showing}.` : 'Sync once to find your semester.'}
        </p>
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
function TargetStepper({ value, onChange, labelledBy }: { value: number; onChange: (v: number) => void; labelledBy: string }) {
  const [text, setText] = useState(String(value));
  const [prev, setPrev] = useState(value);
  if (value !== prev) {
    setPrev(value);
    setText(String(value));
  }
  const commit = (raw: string) => {
    const t = cleanTarget(raw);
    if (t != null) onChange(t);
    setText(String(t ?? value));
  };
  return (
    <div className="flex items-center gap-1" role="group" aria-labelledby={labelledBy}>
      <button type="button" className="icon-btn press !h-10 !w-10" disabled={value <= TARGET_MIN} onClick={() => onChange(value - 1)} aria-label="One percent lower">
        <Minus size={15} weight="bold" aria-hidden />
      </button>
      <span className="relative inline-flex items-center">
        <input
          className="figure h-10 w-[64px] rounded-[10px] bg-transparent pr-4 text-center text-[20px] outline-none"
          inputMode="numeric"
          aria-labelledby={labelledBy}
          value={text}
          onChange={(e) => {
            const raw = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
            setText(raw);
            const n = Number(raw);
            if (raw && n >= TARGET_MIN && n <= TARGET_MAX) onChange(n);
          }}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
          }}
        />
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[14px] text-fg-3" aria-hidden>
          %
        </span>
      </span>
      <button type="button" className="icon-btn press !h-10 !w-10" disabled={value >= TARGET_MAX} onClick={() => onChange(value + 1)} aria-label="One percent higher">
        <Plus size={15} weight="bold" aria-hidden />
      </button>
    </div>
  );
}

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
    );
    await navigator.clipboard.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <Section
      title="iPhone widget"
      note="Copies a script for the Scriptable app: a 4×2 grid of your courses. In Scriptable, tap +, paste, then add a Medium Scriptable widget and pick the script. It updates itself after every sync on the website (Google sign-in only). Copy again if you change your target or class weights."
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

const THEME_NOTES: Record<Theme, string> = {
  dark: 'The default: near-black surfaces on a black page.',
  light: 'Dark inverted: dark text on white, bands deepened so they read in daylight.',
  oled: 'True black everywhere with white text. Saves battery on OLED phones.',
};

/** Dark (the default), light or OLED, for this device. */
function ThemeSection() {
  const [theme, setTheme] = useTheme();
  return (
    <Section id="theme" title="Theme" note="How Attenly looks on this device.">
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

/** The courses on the timetable, each with the class types it meets for. */
function timetableCourses(snapshot: ReturnType<typeof useStore>['snapshot']) {
  const titles = new Map((snapshot?.attendance ?? []).map((a) => [a.code, courseTitle(a.title, a.code)]));
  const out = new Map<string, { code: string; title: string; types: Set<ComponentKey> }>();
  for (const d of snapshot?.timetable ?? []) {
    for (const p of d.periods) {
      const c = out.get(p.subjectCode) ?? { code: p.subjectCode, title: titles.get(p.subjectCode) ?? courseTitle(p.subjectTitle, p.subjectCode), types: new Set<ComponentKey>() };
      if (p.type) c.types.add(p.type);
      out.set(p.subjectCode, c);
    }
  }
  return [...out.values()].sort((a, b) => a.title.localeCompare(b.title));
}

/** Temporary room changes: a course (or one class type) in another room between two dates. */
function RoomChangesSection() {
  const { snapshot, roomChanges, setRoomChanges } = useStore();
  const now = useNow(60_000);
  const today = dayOf(new Date(now));
  const courses = timetableCourses(snapshot);
  const titleOf = (code: string) => courses.find((c) => c.code === code)?.title ?? code;
  const live = current(roomChanges, today);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const remove = async (id: string) => {
    setBusy(id);
    setError(null);
    const r = await setRoomChanges(current(roomChanges, today).filter((c) => c.id !== id));
    if (!r.ok) setError(r.error ?? 'Could not remove that.');
    setBusy(null);
  };

  return (
    <Section
      id="room-changes"
      title="Room changes"
      note="A class moved to another room for a while? Note it here. The timetable, Up next, Plan the day and each course’s next class show the new room on those days, then go back to the timetable’s own room."
    >
      {live.length > 0 && (
        <ul className="grouped mb-3" aria-label="Room changes">
          {live.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <p className="truncate text-[14px] font-medium">{titleOf(c.code)}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-fg-2">
                  <span className="mono text-fg-3">{c.code}</span>
                  <span>· {c.type ? COMPONENT_LABELS[c.type] : 'Every class'}</span>
                  <span className="inline-flex items-center gap-1">
                    · <ArrowRight size={11} aria-hidden /> <span className="moved">{c.room}</span>
                  </span>
                  <span className="tnum">· {fmtRange(c.from, c.to)}</span>
                </p>
              </div>
              <button
                type="button"
                className="icon-btn press !h-10 !w-10 shrink-0"
                disabled={busy !== null}
                onClick={() => void remove(c.id)}
                aria-label={`Remove the room change for ${c.code}`}
              >
                <X size={15} weight="bold" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="mb-3 text-[14px] text-det">
          {error}
        </p>
      )}
      {courses.length === 0 ? (
        <p className="text-[14px] text-fg-2">Room changes can be added once your timetable has synced.</p>
      ) : (
        <button type="button" className="btn btn-secondary press" onClick={() => setAdding(true)}>
          <MapPin size={16} aria-hidden /> Add a room change
        </button>
      )}
      <Sheet open={adding} onClose={() => setAdding(false)} title="Add a room change">
        {adding && (
          <RoomChangeForm
            courses={courses}
            today={today}
            onSave={async (change) => {
              const r = await setRoomChanges([...current(roomChanges, today), change]);
              if (r.ok) setAdding(false);
              return r;
            }}
          />
        )}
      </Sheet>
    </Section>
  );
}

function RoomChangeForm({
  courses,
  today,
  onSave,
}: {
  courses: ReturnType<typeof timetableCourses>;
  today: string;
  onSave: (c: RoomChange) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [code, setCode] = useState(courses[0]?.code ?? '');
  const [type, setType] = useState<'all' | ComponentKey>('all');
  const [room, setRoom] = useState('');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const course = courses.find((c) => c.code === code);
  const types = course ? COMPONENT_ORDER.filter((k) => course.types.has(k)) : [];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const r = room.replace(/\s+/g, ' ').trim();
    if (!code) return setError('Pick a course.');
    if (!r) return setError('Type the room it moved to.');
    if (!isDay(from) || !isDay(to)) return setError('Pick both dates.');
    if (to < from) return setError('The last day can’t be before the first.');
    if (to < today) return setError('That change has already ended.');
    if (daysBetween(from, to) > MAX_SPAN_DAYS) return setError(`Keep it to ${MAX_SPAN_DAYS} days or fewer.`);
    setBusy(true);
    setError(null);
    const res = await onSave({ id: newId(), code, type: type === 'all' ? null : type, room: r, from, to });
    setBusy(false);
    if (!res.ok) setError(res.error ?? 'Could not save that.');
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Select
        id="rc-course"
        label="Course"
        value={code}
        onChange={(v) => {
          setCode(v);
          setType('all');
        }}
        options={courses.map((c) => ({ id: c.code, label: `${c.title} (${c.code})` }))}
      />
      {types.length > 1 && (
        <Select
          id="rc-type"
          label="Which classes"
          value={type}
          onChange={(v) => setType(v as 'all' | ComponentKey)}
          options={[{ id: 'all', label: 'Every class of this course' }, ...types.map((k) => ({ id: k, label: `${COMPONENT_LABELS[k]}s only` }))]}
        />
      )}
      <div>
        <label className="label" htmlFor="rc-room">
          New room
        </label>
        <input
          id="rc-room"
          className="field"
          value={room}
          onChange={(e) => setRoom(e.target.value)}
          maxLength={ROOM_MAX}
          placeholder="C-204"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="rc-from">
            From
          </label>
          <input
            id="rc-from"
            type="date"
            className="field tnum"
            value={from}
            min={today}
            onChange={(e) => {
              setFrom(e.target.value);
              if (e.target.value && to < e.target.value) setTo(e.target.value);
            }}
          />
        </div>
        <div>
          <label className="label" htmlFor="rc-to">
            Until
          </label>
          <input id="rc-to" type="date" className="field tnum" value={to} min={from || today} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      {error && (
        <p role="alert" className="text-[14px] text-det">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-lg press w-full" disabled={busy}>
        {busy ? 'Saving…' : 'Save room change'}
      </button>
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
            ? 'Signed in without Google: this account and its data live in this browser only. It re-syncs every 3 minutes while Attenly is open in a tab, even in the background.'
            : 'Each linked account syncs on its own. The primary one opens first.'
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
                    <p className="flex flex-wrap items-center gap-2 text-[16px] font-semibold">
                      {a.label ?? <span className="mono">{a.universityId}</span>}
                      {!local && a.primary && <span data-tone="none" className="chip !min-h-[22px] !text-[11px]">primary</span>}
                      {!local && a.universityId === active && <span data-tone="safe" className="chip !min-h-[22px] !text-[11px]">showing</span>}
                    </p>
                    {a.label && <p className="mono text-[12.5px] text-fg-3">{a.universityId}</p>}
                    <p className={cn('mt-1 text-[13px]', a.needsPassword ? 'text-cond' : a.lastError ? 'text-det' : 'text-fg-2')}>
                      {a.needsPassword
                        ? (a.lastError?.message ?? 'Syncing is paused until you enter the ERP password again.')
                        : a.lastError
                          ? `Last sync didn’t finish: ${a.lastError.message}`
                          : a.lastSyncAt
                            ? `Synced ${ago(a.lastSyncAt, now)}`
                            : 'Not synced yet'}
                    </p>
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

      <ThemeSection />

      <RoomChangesSection />

      <Section
        id="target"
        title="Target attendance"
        note="One figure for the whole app: the budgets on every course, the rings, the verdicts, Up next, the calculator, Plan the day, Forecast and the timetable. Pick 75%, 85% or any figure from 50 to 100. The college's bands themselves (85 safe, 75 condonation, 65 medical, below that detained) do not move."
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
        note="Give a course its own target, say a tougher one for a subject you can’t afford to slip in. Its card, ring, verdicts, Up next, Plan the day, Forecast and the timetable all use it; every other course keeps the target above."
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

      <Section title="Class weights" note="How much each class type counts. The ERP uses lecture 100, tutorial 100, practical 50, skilling 25.">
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

      <Section title="Late-joiner fix" note="Joined a course late? The ERP drops classes held before you registered. Tell Attenly how many, per course, so the figures match.">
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
        <Section title="Signed in without Google" note="Your login and everything Attenly read from the ERP live in this browser only. Signing out forgets both.">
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

          <Section title="This device" note="Attenly keeps a copy of your last sync, your settings and saved calculator results in this browser so the app opens instantly.">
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
