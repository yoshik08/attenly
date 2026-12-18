/**
 * Server-side ERP sync: log in once, then pull attendance, timetable, CGPA,
 * fee orders and the course registers for the current term and parse everything.
 *
 * Used by the link flow (/api/erp/link-and-sync), force/auto sync
 * (/api/erp/hard-sync) and the backend job (/api/cron/sync).
 */
import {
  performLogin,
  unsealSession,
  fetchAttendanceHtml,
  fetchTimetableHtml,
  fetchCgpaHtml,
  fetchFeeOrderPages,
  fetchRegisterHtml,
  isSessionExpiredError,
  isAttendanceDown,
  ErpRateLimited,
  ErpTimeout,
  type AuthedSession,
  type CaptchaSession,
  type LoginResult,
} from './client';
import {
  parseAttendance,
  isAttendanceAnswer,
  isGridAnswer,
  parseTimetable,
  parseCgpa,
  parseFeeOrderPages,
  parseRegister,
  parseRegisterLinks,
  type InternalRow,
  type ResultRow,
  type CgpaRow,
  type TimetableDay,
  type FeeOrder,
  type ClassRecord,
} from './parsers';
import { fetchSolvedCaptcha } from './autocaptcha';
import { computeGpa } from '../gpa';
import { coded } from './errors';
import type { SubjectAttendance } from '../math';
import { termCandidates, type Term } from '../terms';

/** The ERP's ids for the year and semester, plus their labels. */
export type SyncTerm = Term;

export type Dataset = 'attendance' | 'timetable' | 'internals' | 'results' | 'cgpa' | 'fees' | 'registers';

export interface FullSyncData {
  term: SyncTerm;
  attendance: SubjectAttendance[];
  timetable: TimetableDay[];
  internals: InternalRow[];
  results: ResultRow[];
  cgpaRows: CgpaRow[];
  cgpa: number | null;
  sgpaTerms: { key: string; academicYear: string; semester: string; sgpa: number | null; credits: number }[];
  /** Every online fee order, newest first as the ERP prints them. */
  feeOrders: FeeOrder[];
  /** One record per conducted class, from the courses' attendance registers. */
  classes: ClassRecord[];
  syncedAt: string;
  /** Datasets whose ERP fetch failed this run (their arrays are empty, not real). */
  failed: Dataset[];
  /** Why a failed dataset is missing, when the reason is worth showing (the ERP's attendance register is down). */
  issues: Partial<Record<Dataset, string>>;
}

/** How many fresh captchas a headless login tries before giving up. */
const CAPTCHA_ATTEMPTS = 3;

function sessionFrom(res: LoginResult, fallbackCsrf: string): AuthedSession {
  return {
    jar: res.jar ?? {},
    csrf: res.csrf ?? fallbackCsrf,
    exp: Date.now() + 7 * 24 * 3600 * 1000,
    loggedInAt: Date.now(),
    termOptions: res.termOptions
      ? { years: res.termOptions.years ?? [], semesters: res.termOptions.semesters ?? [] }
      : undefined,
  };
}

/** Interactive login: the captcha text came from the person (or was auto-filled and confirmed). */
export async function interactiveLogin(
  universityId: string,
  password: string,
  captchaText: string,
  sessionToken: string,
): Promise<AuthedSession> {
  const pre = unsealSession<CaptchaSession>(sessionToken);
  if (!pre) throw coded('That captcha expired. Load a new one.', 'captcha_expired');
  const res = await performLogin(pre, universityId.trim(), password, captchaText);
  if (!res.ok || !res.jar) throw coded(res.error ?? 'The ERP did not accept the login.', res.code ?? 'unknown');
  return sessionFrom(res, pre.csrf);
}

/**
 * Headless login for syncs: reads the captcha in-process (lib/erp/solve.ts). When the
 * ERP says the captcha was wrong, it tries again with a fresh one, up to
 * CAPTCHA_ATTEMPTS; any other rejection (a wrong password) fails at once.
 */
export async function autoLogin(universityId: string, password: string): Promise<AuthedSession> {
  const attempts = CAPTCHA_ATTEMPTS;
  let lastError = '';
  for (let attempt = 0; attempt < attempts; attempt++) {
    const { preSession, solution } = await fetchSolvedCaptcha();
    const res = await performLogin(preSession, universityId.trim(), password, solution);
    if (res.ok && res.jar) return sessionFrom(res, preSession.csrf);
    lastError = res.error ?? 'The ERP did not accept the login.';
    if (res.code !== 'bad_captcha') throw coded(lastError, res.code ?? 'unknown');
  }
  throw coded(`The captcha solver misread ${attempts} captchas in a row.`, 'bad_captcha');
}

/** Academic years at KLU start in June/July. */
function fallbackTerm(now = new Date()): SyncTerm {
  const y = now.getFullYear();
  const start = now.getMonth() >= 5 ? y : y - 1;
  return { academicyear: `${start}-${start + 1}`, semesterid: '1', semester: 'Odd Sem' };
}

/** The ERP ids of a term, for comparing two terms. */
const termId = (t: { academicyear: string; semesterid: string }) => `${t.academicyear}:${t.semesterid}`;

/** Whether the ERP's own lists (when the session has them) still carry this term's year and semester ids. */
function termListed(session: AuthedSession, term: SyncTerm): boolean {
  const options = session.termOptions;
  if (!options || options.years.length === 0) return true;
  const year = options.years.find((y) => y.id === term.academicyear);
  if (!year || (term.yearLabel && year.label !== term.yearLabel)) return false;
  return options.semesters.length === 0 || options.semesters.some((s) => s.id === term.semesterid);
}

type Detected = { term: SyncTerm; attendance: SubjectAttendance[] | null; attendanceDown?: Error; html?: string };

/**
 * How far along a trimester (PBL) programme a term's course codes are (lib/program.ts
 * programRank: T05 → 5), or null when the codes aren't a trimester student's.
 */
export type TermRanker = (codes: string[]) => Promise<number | null>;

/**
 * The term to show when nobody picked one: the newest term (two most recent
 * academic years, even before odd) that has courses on the ERP. Its
 * attendance comes back too, so it isn't fetched twice. A term whose
 * attendance register crashes in the ERP's database counts as having courses
 * (the crash happens per registered course); its attendance is reported down.
 *
 * The candidates are asked at once, not one after another: the ERP lists
 * academic years nobody has courses in yet, and walking them in turn cost a
 * round trip each on every sync. `upTo` stops the list at a term known to have
 * courses (the one shown now), so only it and the terms newer than it are asked.
 *
 * A trimester student (`rank` knows their courses) has three terms a year, and
 * the ERP's semester order (even, odd, the rest) says nothing about which of
 * them is newest. For them every semester of the shown term's year is asked as
 * well, and the term holding the latest trimester's courses wins over that order.
 *
 * Any other ERP error while probing never falls through to an emptier term:
 * when no candidate had courses and one of them failed, the error is thrown
 * so the last good data stays.
 */
async function detectTerm(session: AuthedSession, upTo?: SyncTerm, rank?: TermRanker): Promise<Detected> {
  let candidates = session.termOptions ? termCandidates(session.termOptions) : [];
  if (candidates.length === 0) return { term: session.term ?? fallbackTerm(), attendance: null };
  if (upTo) {
    const at = candidates.findIndex((c) => termId(c) === termId(upTo));
    if (at >= 0) candidates = candidates.filter((c, i) => i <= at || (rank != null && c.academicyear === upTo.academicyear));
  }
  // Asked at once; read in the ERP's order as each answers, so a slow older term never holds
  // back a newer one that already answered with courses.
  const asked = candidates.map((term) =>
    fetchAttendanceHtml(session, term).then(
      (value): PromiseSettledResult<{ html: string }> => ({ status: 'fulfilled', value }),
      (reason): PromiseSettledResult<{ html: string }> => ({ status: 'rejected', reason }),
    ),
  );
  let probeError: unknown = null;
  // One log line per sync: which terms were tried and what each returned (term ids, counts, no personal data).
  const tried: string[] = [];
  const report = (chosen: string) =>
    console.info(
      `[full-sync] term ${chosen}; tried ${tried.join(', ')}; options years=${session.termOptions?.years.map((y) => `${y.id}:${y.label}`).join('|')} sems=${session.termOptions?.semesters.map((s) => `${s.id}:${s.label}`).join('|')}`,
    );
  const nameOf = (term: SyncTerm) => `${term.semester} ${term.yearLabel ?? term.academicyear} (${termId(term)})`;
  /** Every candidate that answered with courses, in the ERP's order. */
  const withCourses: Detected[] = [];
  let chosen: Detected | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const term = candidates[i];
    let answer = await asked[i];
    const name = nameOf(term);
    if (answer.status === 'fulfilled' && !isAttendanceAnswer(answer.value.html)) {
      answer = { status: 'rejected', reason: new Error('the ERP answered without an attendance table') };
    }
    if (answer.status === 'fulfilled') {
      const rows = parseAttendance(answer.value.html);
      tried.push(`${name}=${rows.length} rows`);
      if (rows.length > 0) {
        // The same page carries each course's register link, used for History.
        const d = { term, attendance: rows, html: answer.value.html };
        withCourses.push(d);
        chosen ??= d;
        if (!rank) break;
      }
      continue;
    }
    const e = answer.reason;
    if (isSessionExpiredError(e) || e instanceof ErpRateLimited) throw e;
    if (isAttendanceDown(e)) {
      tried.push(`${name}=courses, attendance register down`);
      chosen ??= { term, attendance: null, attendanceDown: e as Error };
      if (!rank) break;
      continue;
    }
    tried.push(`${name}=${e instanceof Error ? e.message : 'error'}`);
    if (!chosen) probeError = e;
  }
  // A newer term that failed (a 503, a maintenance page) may well be the current one: an older
  // term that answered is not chosen over it, so the last good data stays until it answers.
  // The term shown now (`upTo`) is the exception: it is the one the app already shows.
  if (chosen && probeError && !(upTo && termId(chosen.term) === termId(upTo))) {
    report('none: a newer term failed');
    const why = probeError instanceof Error ? probeError.message : String(probeError);
    throw coded(`The ERP's attendance page for a newer term failed (${why}).`, 'erp_unreachable');
  }
  if (chosen && rank && withCourses.length > 1) {
    // Trimester students: the term a later trimester's courses are in is the current one.
    // It has to beat the ordered choice outright, so a term whose probe failed never loses
    // its place to an older one that answered.
    // A choice that answered with courses but has no trimester rank (its courses matched no
    // trimester) gives way to a term that does; one whose register was down never does.
    let best = chosen;
    let bestRank = chosen.attendance ? await rank(chosen.attendance.map((r) => r.code)).catch(() => null) : null;
    for (const d of withCourses) {
      if (d === chosen) continue;
      const r = await rank(d.attendance!.map((x) => x.code)).catch(() => null);
      if (r != null && (bestRank != null ? r > bestRank : best.attendance != null)) {
        best = d;
        bestRank = r;
      }
    }
    if (best !== chosen) tried.push(`trimester order picked ${nameOf(best.term)}`);
    chosen = best;
  }
  if (chosen) {
    report(nameOf(chosen.term));
    return chosen;
  }
  report('none with attendance');
  if (probeError) {
    const why = probeError instanceof Error ? probeError.message : String(probeError);
    throw coded(`The ERP's attendance pages failed (${why}).`, 'erp_unreachable');
  }
  return { term: candidates[0], attendance: [] };
}

export interface PullOptions {
  /** Read every course's attendance register too (History). */
  registers?: boolean;
  /**
   * The term shown now, when it had courses. Its pages are pulled straight away while
   * the newer terms are checked alongside; only when one of those turns out to have
   * courses is everything pulled again for it.
   */
  hint?: SyncTerm;
  /**
   * The hinted term held a class in the last few days (termIsRunning), so no newer term
   * has started: it is pulled without asking about the newer ones at all.
   */
  hintRunning?: boolean;
  /** Registers still unanswered at this time (epoch ms) are left out and reported failed. */
  registersBy?: number;
  /**
   * Once attendance, timetable, CGPA and fees are in, registers still out this much later
   * are left out too (History keeps its previous copy): on a slow ERP the course registers,
   * one request each, shouldn't hold back the numbers everyone opens the app for.
   */
  registersGraceMs?: number;
  /** For a trimester student: orders terms by trimester instead of the ERP's semester order (detectTerm). */
  rank?: TermRanker;
  /**
   * Credits by course code from the batch sites (lib/klef.ts creditsReader): the grade list
   * prints a failed course's as 0. Asked only when the list has an F.
   */
  credits?: (codes: string[]) => Promise<Record<string, number>>;
}

/**
 * Pull every dataset for the term (the chosen one, or the newest with
 * attendance). Each fetch is independent: one failing (internals not
 * published yet, a slow page) doesn't sink the others, and the failures are
 * reported so callers can keep previously synced values. The course registers
 * start the moment the attendance page (which links them) is in, so a full pull
 * is about two ERP round trips, not one per step.
 */
export async function pullAll(session: AuthedSession, termOverride?: SyncTerm, opts: PullOptions = {}): Promise<FullSyncData> {
  if (termOverride) return pullTerm(session, termOverride, null, opts);
  // The hint is the term the last sync showed, by the ERP's ids. Trusted only while the ERP
  // still lists that year id with the same label: the ids are internal and could be
  // renumbered, and pulling a stale id straight away would show another year's (empty) term.
  if (opts.hint && !termListed(session, opts.hint)) opts = { ...opts, hint: undefined, hintRunning: false };
  if (opts.hint && opts.hintRunning) return pullTerm(session, opts.hint, null, opts);
  if (opts.hint) {
    const probe = detectTerm(session, opts.hint, opts.rank);
    // Awaited below; this only keeps an early throw elsewhere from leaving it unhandled.
    probe.catch(() => undefined);
    // Nothing on the hinted term's attendance until the probe answers: the probe reads it.
    const attendance = probe.then((d) => (termId(d.term) === termId(opts.hint!) ? d : null));
    const data = await pullTerm(session, opts.hint, attendance, opts);
    const d = await probe;
    if (termId(d.term) === termId(opts.hint)) return data;
    // A newer term has courses now (a new semester began): pull that one instead.
    return pullTerm(session, d.term, Promise.resolve(d), opts);
  }
  const d = await detectTerm(session, undefined, opts.rank);
  return pullTerm(session, d.term, Promise.resolve(d), opts);
}

/**
 * One term's datasets. `detected` is the term probe's answer when it already read (or
 * is reading) this term's attendance; null, or a probe that settled on another term,
 * means the attendance is fetched here.
 */
async function pullTerm(
  session: AuthedSession,
  term: SyncTerm,
  detected: Promise<Detected | null> | null,
  opts: PullOptions,
): Promise<FullSyncData> {
  let attendance: SubjectAttendance[] = [];
  let timetable: TimetableDay[] = [];
  // Internal marks and results are read on demand (Marks, lib/erp/records.ts), never on a
  // sync: nothing shows the sync's copy, the real ERP's results page answers with a broken
  // redirect, and every request a sync skips keeps it further from the ERP's rate limit.
  const internals: InternalRow[] = [];
  const results: ResultRow[] = [];
  let cgpaRows: CgpaRow[] = [];
  let feeOrders: FeeOrder[] = [];

  // The attendance page, either the probe's copy or a fetch of its own.
  const attendanceHtml: Promise<string> = (async () => {
    const d = detected ? await detected : null;
    if (d && d.attendanceDown) throw d.attendanceDown;
    if (d && d.attendance) {
      attendance = d.attendance;
      return d.html ?? '';
    }
    const { html } = await fetchAttendanceHtml(session, term);
    // A maintenance or error page served as a plain 200 is a failed read, not an empty term.
    if (!isAttendanceAnswer(html)) throw new Error('The ERP answered without an attendance table.');
    attendance = parseAttendance(html);
    return html;
  })();

  // When the registers stop being waited for: at `registersBy`, or a grace period after
  // everything else is in, whichever comes first.
  const timers: ReturnType<typeof setTimeout>[] = [];
  let coreIn: () => void = () => undefined;
  const cutoff =
    opts.registersBy != null || opts.registersGraceMs != null
      ? new Promise<void>((resolve) => {
          if (opts.registersBy != null) timers.push(setTimeout(resolve, Math.max(0, opts.registersBy - Date.now())));
          if (opts.registersGraceMs != null) coreIn = () => void timers.push(setTimeout(resolve, opts.registersGraceMs));
        })
      : null;

  // History: one request per course register, from the links the attendance page
  // carries, started as soon as that page is in.
  const registers: Promise<{ classes: ClassRecord[]; complete: boolean } | null> = opts.registers
    ? attendanceHtml.then(
        (html) => readRegisters(session, html, cutoff),
        () => null,
      )
    : Promise.resolve(null);

  const names: Dataset[] = ['attendance', 'timetable', 'cgpa', 'fees'];
  const settled = await Promise.allSettled([
    attendanceHtml,
    fetchTimetableHtml(session, term).then(({ html }) => {
      // A maintenance or error page served as a plain 200 is a failed read, not a week without classes.
      if (!isGridAnswer(html)) throw new Error('the ERP answered the timetable without a table');
      timetable = parseTimetable(html);
    }),
    fetchCgpaHtml(session).then(async ({ html }) => {
      if (!isGridAnswer(html)) throw new Error('the ERP answered My CGPA without a table');
      cgpaRows = parseCgpa(html);
      const failed = cgpaRows.filter((r) => r.grade.trim().toUpperCase() === 'F').map((r) => r.courseCode);
      if (failed.length > 0 && opts.credits) {
        const known = await opts.credits(failed).catch(() => ({}));
        if (Object.keys(known).length > 0) cgpaRows = parseCgpa(html, known);
      }
    }),
    fetchFeeOrderPages(session).then(({ pages }) => {
      // A later page without a single order is an error page the ERP served with a 200:
      // the last complete list stays rather than one cut short.
      if (pages.slice(1).some((html) => parseFeeOrderPages([html]).length === 0)) {
        throw new Error('a page of fee orders came back without orders');
      }
      // The first page may rightly hold none (no online payment yet), but only as the ERP's grid.
      if (!isGridAnswer(pages[0] ?? '')) throw new Error('the ERP answered the fee orders without a table');
      feeOrders = parseFeeOrderPages(pages);
    }),
  ]);
  coreIn();
  const read = await registers
    .catch((e) => {
      if (isSessionExpiredError(e) || e instanceof ErpRateLimited) throw e;
      return null;
    })
    .finally(() => timers.forEach(clearTimeout));

  const failed: Dataset[] = [];
  const issues: FullSyncData['issues'] = {};
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') return;
    const reason = s.reason as Error & { expired?: boolean };
    if (isSessionExpiredError(reason) || reason instanceof ErpRateLimited) throw reason;
    failed.push(names[i]);
    if (isAttendanceDown(reason)) issues[names[i]] = reason.message;
    else console.warn(`[full-sync] ${names[i]} pull failed:`, reason instanceof Error ? reason.message : reason);
  });

  // A partial set of registers is reported failed, so a caller with a complete older
  // copy keeps that one; with no older copy the partial one is still shown.
  const classes = read?.classes ?? [];
  if (!read || !read.complete || failed.includes('attendance')) failed.push('registers');

  const { cgpa, terms } = computeGpa(cgpaRows);
  return {
    term,
    attendance,
    timetable,
    internals,
    results,
    cgpaRows,
    cgpa,
    sgpaTerms: terms,
    feeOrders,
    classes,
    syncedAt: new Date().toISOString(),
    failed,
    issues,
  };
}

/**
 * Every course register the attendance page links, read at once; null when there are none
 * to read. Those still out when `cutoff` settles are left out.
 */
async function readRegisters(
  session: AuthedSession,
  attendanceHtml: string,
  cutoff: Promise<void> | null,
): Promise<{ classes: ClassRecord[]; complete: boolean } | null> {
  const links = attendanceHtml ? parseRegisterLinks(attendanceHtml) : [];
  if (links.length === 0) return null;
  const late = Symbol('late');
  const stop: Promise<typeof late> | null = cutoff?.then((): typeof late => late) ?? null;
  const pages = await Promise.allSettled(
    links.map((l) => {
      const page = fetchRegisterHtml(session, l.href);
      return stop ? Promise.race([page, stop]) : page;
    }),
  );
  let classes: ClassRecord[] = [];
  let ok = 0;
  pages.forEach((r, i) => {
    if (r.status !== 'fulfilled') {
      const reason = r.reason as Error & { expired?: boolean };
      if (isSessionExpiredError(reason) || reason instanceof ErpRateLimited) throw reason;
      return;
    }
    if (r.value === late) return;
    // A register that came back as a maintenance page is a register not read (History keeps its copy).
    if (!isGridAnswer(r.value.html)) return;
    ok++;
    classes = classes.concat(parseRegister(r.value.html, links[i].code, links[i].component));
  });
  console.info(`[full-sync] registers: ${ok}/${links.length} read, ${classes.length} classes`);
  if (ok === 0) return null;
  return { classes, complete: ok === links.length };
}

export { isSessionExpiredError, ErpRateLimited, ErpTimeout, coded };
export type { AuthedSession };
