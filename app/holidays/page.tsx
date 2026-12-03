'use client';

import { useMemo, useState } from 'react';
import { CalendarX, Plus, X } from '@phosphor-icons/react';
import { useStore } from '@/components/store';
import { BootScreen, LoadError } from '@/components/states';
import { FirstLink, SignIn } from '@/components/gate';
import { Footnote, PageHeader } from '@/components/page';
import { MonthCalendar, dayCellClass, MONTHS } from '@/components/month-calendar';
import { cn } from '@/components/cn';
import { dateOfKey, fmtRange } from '@/components/dates';
import { WEEK } from '@/lib/insights';
import {
  current,
  dayOf,
  daysBetween,
  holidayDays,
  holidayOn,
  isDay,
  MAX_HOLIDAYS,
  MAX_SPAN_DAYS,
  NAME_MAX,
  newId,
  type Holiday,
} from '@/lib/prefs';
import { useNow } from '@/lib/time';

export default function HolidaysPage() {
  const { phase, snapshot, loadError, refresh, accounts } = useStore();
  if (phase === 'boot') return <BootScreen />;
  if (phase === 'signed-out') return <SignIn />;
  if (phase === 'error' && !snapshot) return <LoadError message={loadError} onRetry={refresh} />;
  if (accounts.length === 0) return <FirstLink />;
  return <Holidays />;
}

function Holidays() {
  const { holidays, setHolidays, snapshot, local } = useStore();
  const now = useNow(60_000);
  const today = dayOf(new Date(now));
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showPast, setShowPast] = useState(false);

  /** Timetabled periods per weekday, to say how many classes a holiday takes off. */
  const perDay = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of snapshot?.timetable ?? []) m.set(d.day, d.periods.length);
    return m;
  }, [snapshot]);
  const classesIn = (h: { from: string; to: string }) => {
    let n = 0;
    const end = dateOfKey(h.to);
    for (let d = dateOfKey(h.from); d <= end; d.setDate(d.getDate() + 1)) {
      if (d.getDay() !== 0) n += perDay.get(WEEK[d.getDay()]) ?? 0;
    }
    return n;
  };

  const upcoming = current(holidays, today);
  const past = holidays.filter((h) => h.to < today).reverse();
  const end = to || from;

  /** Tap a day to start a range, a later day to stretch it, any day after that to start again. */
  const pick = (key: string) => {
    setError(null);
    if (from && from === to && key > from && daysBetween(from, key) <= MAX_SPAN_DAYS) setTo(key);
    else {
      setFrom(key);
      setTo(key);
    }
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!isDay(from)) return setError('Pick the first day off on the calendar or type it.');
    const last = isDay(end) ? end : from;
    if (last < from) return setError('The last day can’t be before the first.');
    if (daysBetween(from, last) > MAX_SPAN_DAYS) return setError(`Keep one holiday to ${MAX_SPAN_DAYS} days or fewer.`);
    if (holidays.length >= MAX_HOLIDAYS) return setError(`Attenly keeps up to ${MAX_HOLIDAYS} holidays. Remove a past one first.`);
    const overlap = holidays.find((h) => h.from <= last && from <= h.to);
    if (overlap) return setError(`That overlaps ${overlap.name || 'a holiday'} (${fmtRange(overlap.from, overlap.to)}). Remove it first or pick other days.`);
    setBusy('add');
    setError(null);
    const entry: Holiday = { id: newId(), from, to: last, name: name.replace(/\s+/g, ' ').trim() };
    const r = await setHolidays([...holidays, entry]);
    setBusy(null);
    if (!r.ok) return setError(r.error ?? 'Could not save that holiday.');
    setFrom('');
    setTo('');
    setName('');
  };

  const remove = async (id: string) => {
    setBusy(id);
    setError(null);
    const r = await setHolidays(holidays.filter((h) => h.id !== id));
    setBusy(null);
    if (!r.ok) setError(r.error ?? 'Could not remove that holiday.');
  };

  const row = (h: Holiday, dim = false) => {
    const n = classesIn(h);
    const days = holidayDays(h);
    return (
      <li key={h.id} className={cn('flex items-center justify-between gap-3 px-4 py-3 sm:px-5', dim && 'opacity-70')}>
        <div className="flex min-w-0 items-center gap-3">
          <span className="hatch inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] hair" aria-hidden>
            <span className="figure text-[15px]">{dateOfKey(h.from).getDate()}</span>
          </span>
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold">{h.name || 'Holiday'}</p>
            <p className="text-[12.5px] text-fg-2 tnum">
              {fmtRange(h.from, h.to)}
              {days > 1 ? ` · ${days} days` : ` · ${dateOfKey(h.from).toLocaleDateString('en-IN', { weekday: 'long' })}`}
              {n > 0 ? ` · ${n} ${n === 1 ? 'class' : 'classes'} off` : ''}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn press !h-10 !w-10 shrink-0"
          disabled={busy !== null}
          onClick={() => void remove(h.id)}
          aria-label={`Remove ${h.name || 'the holiday'} on ${fmtRange(h.from, h.to)}`}
        >
          <X size={15} weight="bold" aria-hidden />
        </button>
      </li>
    );
  };

  return (
    <div className="page-in">
      <PageHeader title="Holidays" sub="Days without classes. Forecast, Up next, Plan the day and History leave them out." />

      <div className="mt-7 grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-10">
        <section aria-label="Pick days" className="card self-start p-4 sm:p-6">
          <MonthCalendar
            month={month}
            onMonthChange={setMonth}
            label={`Days of ${MONTHS[month.getMonth()]}`}
            renderDay={(date) => {
              const key = dayOf(date);
              const h = holidayOn(holidays, key);
              const selected = !!from && key >= from && key <= (end || from);
              const sunday = date.getDay() === 0;
              const isToday = key === today;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  aria-label={`${date.getDate()} ${MONTHS[date.getMonth()]}${h ? `: ${h.name || 'holiday'}` : sunday ? ': Sunday' : ''}`}
                  onClick={() => pick(key)}
                  className={cn(
                    dayCellClass,
                    'gap-1',
                    selected
                      ? 'bg-fg text-black'
                      : h
                        ? 'hatch text-fg hair'
                        : sunday
                          ? 'text-fg-3 hover:bg-raised'
                          : key < today
                            ? 'text-fg-3 hover:bg-raised'
                            : 'bg-surface text-fg hair hover:bg-raised',
                    isToday && !selected && '!shadow-[inset_0_0_0_2px_var(--color-fg)]',
                  )}
                >
                  {date.getDate()}
                  {h && !selected && <span className="h-[4px] w-[4px] rounded-full bg-fg/70" aria-hidden />}
                </button>
              );
            }}
          />
          <ul className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px] text-fg-2" aria-label="How to read the days">
            <li className="inline-flex items-center gap-2">
              <span className="hatch h-3.5 w-3.5 rounded-[5px] hair" aria-hidden /> holiday
            </li>
            <li className="inline-flex items-center gap-2">
              <span className="h-3.5 w-3.5 rounded-[5px] bg-fg" aria-hidden /> picked
            </li>
            <li className="text-fg-3">Tap a day, then a later one for a stretch of days.</li>
          </ul>
        </section>

        <div className="flex flex-col gap-8 self-start">
          <section aria-label="Add a holiday">
            <h2 className="h2">Add a holiday</h2>
            <form onSubmit={add} className="card mt-4 flex flex-col gap-4 p-4 sm:p-5" noValidate>
              <div>
                <label className="label" htmlFor="hol-name">
                  Name <span className="text-fg-3">(optional)</span>
                </label>
                <input
                  id="hol-name"
                  className="field"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={NAME_MAX}
                  placeholder="Diwali"
                  autoComplete="off"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label" htmlFor="hol-from">
                    First day
                  </label>
                  <input
                    id="hol-from"
                    type="date"
                    className="field tnum"
                    value={from}
                    onChange={(e) => {
                      const v = e.target.value;
                      setFrom(v);
                      if (!to || to < v) setTo(v);
                      if (isDay(v)) setMonth(new Date(dateOfKey(v).getFullYear(), dateOfKey(v).getMonth(), 1));
                    }}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="hol-to">
                    Last day
                  </label>
                  <input id="hol-to" type="date" className="field tnum" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
                </div>
              </div>
              {error && (
                <p role="alert" className="text-[14px] text-det">
                  {error}
                </p>
              )}
              <button type="submit" className="btn btn-primary press w-full sm:w-auto sm:self-start" disabled={busy === 'add' || !from}>
                <Plus size={16} weight="bold" aria-hidden />
                {busy === 'add' ? 'Saving…' : from ? `Add ${fmtRange(from, end || from)}` : 'Add holiday'}
              </button>
            </form>
          </section>

          <section aria-label="Upcoming holidays">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="h2">
                Upcoming <span className="font-sans text-[15px] font-medium tracking-normal text-fg-3 tnum">{upcoming.length}</span>
              </h2>
            </div>
            {upcoming.length === 0 ? (
              <div className="card mt-4 flex items-center gap-3 p-4 sm:p-5">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-raised hair">
                  <CalendarX size={20} className="text-fg-2" aria-hidden />
                </span>
                <p className="text-[14px] text-fg-2 pretty">No holidays coming up. Add the ones your college declares and the forecast stops counting them.</p>
              </div>
            ) : (
              <ul className="grouped mt-4">{upcoming.map((h) => row(h))}</ul>
            )}
            {past.length > 0 && (
              <div className="mt-4">
                <button type="button" className="btn btn-ghost btn-sm press" aria-expanded={showPast} onClick={() => setShowPast((v) => !v)}>
                  {showPast ? 'Hide past holidays' : `Past holidays (${past.length})`}
                </button>
                {showPast && <ul className="grouped mt-2">{past.map((h) => row(h, true))}</ul>}
              </div>
            )}
          </section>
        </div>
      </div>

      <Footnote>
        Sundays are always off. {local ? 'Signed in without Google, holidays are kept in this browser only.' : 'Holidays are saved to your Google account, so every device you sign in on sees them.'}{' '}
        Up next and Plan the day skip a holiday; Forecast counts it for neither side, like a Sunday.
      </Footnote>
    </div>
  );
}
