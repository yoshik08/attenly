'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { AppleLogo, CalendarPlus, Check, Copy, DownloadSimple, GoogleLogo } from '@phosphor-icons/react';
import { Sheet } from './overlay';
import { useStore } from './store';
import { instructionEnd, lastTeachingWeekday } from '@/lib/program';
import { useFaculty } from './faculty';
import { api, BASE_PATH } from '@/lib/api';
import { calendarClasses, defaultUntil, isDay } from '@/lib/ics';
import { courseTitle, localDayKey } from '@/lib/insights';

/** Google Calendar's own import screen (Settings → Import & export). */
const GOOGLE_IMPORT = 'https://calendar.google.com/calendar/r/settings/export';
/** A hidden frame downloads land in, so an error page never replaces the app. */
const DOWNLOAD_FRAME = 'attenly-ics-download';

/** iPhone, or an iPad (which says it is a Mac, but has a touch screen). */
function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

/** "Add to calendar" for the Timetable header, and its sheet. */
export function CalendarButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm press" onClick={() => setOpen(true)}>
        <CalendarPlus size={17} aria-hidden /> Add to calendar
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Add your timetable to a calendar">
        {open && <CalendarExport />}
      </Sheet>
    </>
  );
}

function CalendarExport() {
  const { local, timetable } = useStore();
  const { classes, untimed } = useMemo(() => calendarClasses(timetable), [timetable]);

  return (
    <div>
      <p className="text-[14px] leading-relaxed text-fg-2 pretty">
        Every class of your week as a weekly event, with its room and faculty, in India time.{' '}
        <span className="text-fg tnum">
          {classes.length} {classes.length === 1 ? 'class' : 'classes'} a week
        </span>
        {untimed > 0 && (
          <>
            ; {untimed} {untimed === 1 ? 'has' : 'have'} no known time and {untimed === 1 ? 'is' : 'are'} left out (
            <Link href="/settings#timings" className="link">
              add timings
            </Link>
            )
          </>
        )}
        .
      </p>
      {classes.length === 0 ? (
        <p className="mt-5 text-[14px] text-fg-2">
          There’s nothing to add yet: no class on your timetable has a known time.{' '}
          <Link href="/settings#timings" className="link font-semibold">
            Add timings
          </Link>
        </p>
      ) : local ? (
        <FileExport />
      ) : (
        <LiveExport />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Google sign-in: a live calendar that follows each sync              */
/* ------------------------------------------------------------------ */

function LiveExport() {
  const { active } = useStore();
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!active) return;
    let gone = false;
    void (async () => {
      try {
        const r = await fetch(api('/api/calendar/link'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: active }),
          cache: 'no-store',
        });
        const d = (await r.json().catch(() => ({}))) as { token?: string; error?: string };
        if (gone) return;
        if (d.token) setLink(`${window.location.origin}${BASE_PATH}/api/calendar?t=${d.token}`);
        else setError(d.error ?? 'Attenly couldn’t make a calendar link right now.');
      } catch {
        if (!gone) setError('You look offline. Try again once you’re connected.');
      }
    })();
    return () => {
      gone = true;
    };
  }, [active]);

  if (error) {
    return (
      <p role="alert" className="mt-5 text-[14px] text-det">
        {error}
      </p>
    );
  }
  const webcal = link?.replace(/^https?:/, 'webcal:') ?? '';
  const google = link ? `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}` : '';

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Couldn’t copy. Long-press the Download link and copy it instead.');
    }
  };

  return (
    <>
      <div className="mt-5 grid gap-2.5 sm:grid-cols-2" aria-busy={!link}>
        <a
          className="btn btn-primary press aria-disabled:opacity-40"
          href={webcal || undefined}
          aria-disabled={!link}
          onClick={(e) => !link && e.preventDefault()}
        >
          <AppleLogo size={18} weight="fill" aria-hidden /> Apple Calendar
        </a>
        <a
          className="btn btn-secondary press aria-disabled:opacity-40"
          href={google || undefined}
          target="_blank"
          rel="noopener noreferrer"
          aria-disabled={!link}
          onClick={(e) => !link && e.preventDefault()}
        >
          <GoogleLogo size={18} weight="bold" aria-hidden /> Google Calendar
        </a>
      </div>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <a className="btn btn-ghost btn-sm press aria-disabled:opacity-40" href={link ? `${link}&dl=1` : undefined} aria-disabled={!link} download="attenly-timetable.ics">
          <DownloadSimple size={16} aria-hidden /> Download .ics
        </a>
        <button type="button" className="btn btn-ghost btn-sm press" disabled={!link} onClick={() => void copy()}>
          {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? 'Copied' : 'Copy link'}
        </button>
      </div>
      <ul className="mt-5 flex flex-col gap-2.5 text-[13px] leading-relaxed text-fg-2 pretty">
        <li>
          <span className="font-semibold text-fg">It stays up to date.</span> Both buttons subscribe to a live copy: when the ERP
          changes your timetable, the calendar follows after Attenly’s next sync. Apple checks every few hours, Google about
          twice a day.
        </li>
        <li>
          <span className="font-semibold text-fg">Apple Calendar</span> opens on an iPhone, iPad or Mac: tap Subscribe, then pick
          iCloud as the account so it shows on all your Apple devices.
        </li>
        <li>
          <span className="font-semibold text-fg">Google Calendar</span> adds it on the web, then it appears in the Google
          Calendar app too. On a phone, if the app opens instead, open the link in your browser (or on a computer). You can
          also paste the copied link under Other calendars → From URL.
        </li>
        <li className="text-fg-3">Anyone with this link can see your timetable, so keep it to yourself.</li>
      </ul>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Signed in without Google: a file, made from this browser's copy     */
/* ------------------------------------------------------------------ */

function FileExport() {
  const { snapshot, active, lastInstructionDay, holidays, roomChanges, timetable } = useStore();
  const faculty = useFaculty();
  const today = localDayKey(new Date());
  // The picked last instruction day, else a trimester's estimate (lib/program.ts).
  const end = instructionEnd({
    saved: lastInstructionDay,
    program: snapshot?.program,
    classDates: snapshot?.classes?.map((c) => c.date),
    today,
    holidays,
    lastWeekday: lastTeachingWeekday(timetable),
  });
  const [until, setUntil] = useState(() => defaultUntil(today, end.day));
  const valid = isDay(until) && until >= today;

  /** Posts the timetable to /api/calendar, which hands back the .ics (see the route for why a form). */
  const post = (download: boolean) => {
    if (!valid || !snapshot) return;
    const titles: Record<string, string> = {};
    for (const s of snapshot.attendance) titles[s.code] = courseTitle(s.title, s.code);
    const data = JSON.stringify({ timetable, titles, faculty, from: today, until, seed: active ?? 'local', holidays, roomChanges });
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = api('/api/calendar');
    // iPhone and iPad Safari open a calendar response straight in Calendar; everywhere else it is a download.
    form.target = download || !isIos() ? DOWNLOAD_FRAME : '_blank';
    form.hidden = true;
    for (const [name, value] of Object.entries({ data, dl: download ? '1' : '0' })) {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
    form.remove();
  };

  return (
    <>
      <div className="mt-5 max-w-[260px]">
        <label className="label" htmlFor="ics-until">
          Repeat every week until
        </label>
        <input
          id="ics-until"
          type="date"
          className="field tnum"
          value={until}
          min={today}
          aria-invalid={valid ? undefined : true}
          onChange={(e) => setUntil(e.target.value)}
        />
        <p className="mt-1.5 text-[12px] text-fg-3">
          {end.source === 'saved'
            ? 'Your last instruction day, from Forecast.'
            : end.source === 'estimate' && end.day && end.day >= today
              ? 'This trimester’s estimated last instruction day.'
              : 'Set it to your last instruction day.'}
        </p>
      </div>
      <div className="mt-5 grid gap-2.5 sm:grid-cols-2">
        <button type="button" className="btn btn-primary press" disabled={!valid} onClick={() => post(false)}>
          <AppleLogo size={18} weight="fill" aria-hidden /> Apple Calendar
        </button>
        <button
          type="button"
          className="btn btn-secondary press"
          disabled={!valid}
          onClick={() => {
            post(true);
            window.open(GOOGLE_IMPORT, '_blank', 'noopener');
          }}
        >
          <GoogleLogo size={18} weight="bold" aria-hidden /> Google Calendar
        </button>
      </div>
      <button type="button" className="btn btn-ghost btn-sm press mt-2.5" disabled={!valid} onClick={() => post(true)}>
        <DownloadSimple size={16} aria-hidden /> Download .ics
      </button>
      <iframe name={DOWNLOAD_FRAME} title="Calendar download" hidden />
      <ul className="mt-5 flex flex-col gap-2.5 text-[13px] leading-relaxed text-fg-2 pretty">
        <li>
          <span className="font-semibold text-fg">Apple Calendar</span>: on an iPhone or iPad, tap Add All; on a Mac, open the
          downloaded file. Choose your iCloud calendar to have it everywhere.
        </li>
        <li>
          <span className="font-semibold text-fg">Google Calendar</span>: the file downloads and Google’s Import screen opens.
          Pick the file under Import, choose a calendar, then Import.
        </li>
        <li className="text-fg-3">
          This is a one-time copy: add it again if your timetable changes. Signed in with Google, the calendar follows every
          change on its own.
        </li>
      </ul>
    </>
  );
}
