/**
 * Server-side ERP client for newerp.kluniversity.in.
 *
 * All ERP traffic MUST go through these helpers (the ERP sends no CORS
 * headers, and its captcha/session cookies must be managed server-side).
 * Never call the ERP directly from browser code.
 */
import { randomBytes, createCipheriv, createDecipheriv } from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  extractCsrf,
  extractCaptchaSrc,
  detectLoginForm,
  parseLoginErrors,
  classifyLoginError,
  pickLoginMessage,
  parseTermOptions,
  decodeEntities,
  gridPageCount,
  type LoginErrorCode,
  type TermList,
} from './parsers';

export const ERP_BASE = process.env.ERP_BASE ?? 'https://newerp.kluniversity.in';
const LOGIN_PATH = '/index.php?r=site%2Flogin';
const ATTENDANCE_PAGE_PATH = '/index.php?r=studentattendance%2Fstudentdailyattendance%2Fsearchgetinput';
const ATTENDANCE_PATH = '/index.php?r=studentattendance%2Fstudentdailyattendance%2Fcourselist';
const CGPA_PATH = '/index.php?r=studentinfo%2Fstudentendexamresult%2Fsearchgetmycgpa';
const FEE_ORDERS_PATH = '/index.php?r=feepayments%2Fstudentfeeorderdetailsinfo%2Fmy_fee_orders';

export type CookieJar = Record<string, string>;

export function emptyJar(): CookieJar {
  return {};
}

function parseSetCookies(headers: Headers): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const raw = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const line of raw) {
    const pair = line.split(';', 1)[0];
    const eq = pair.indexOf('=');
    if (eq > 0) out.push([pair.slice(0, eq).trim(), pair.slice(eq + 1).trim()]);
  }
  return out;
}

export function mergeCookies(jar: CookieJar, headers: Headers): CookieJar {
  const next = { ...jar };
  for (const [k, v] of parseSetCookies(headers)) {
    if (v === '' || v.toLowerCase() === 'deleted') delete next[k];
    else next[k] = v;
  }
  return next;
}

export function jarHeader(jar: CookieJar): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export class ErpRateLimited extends Error {
  constructor() {
    super('ERP is rate-limiting requests. Please try again in a minute.');
    this.name = 'ErpRateLimited';
  }
}

/**
 * The ERP did not answer inside the per-request cap. Its pages are slow and
 * occasionally never finish; a sync must never wait on one forever.
 */
export class ErpTimeout extends Error {
  constructor(ms: number) {
    super(`The ERP did not answer within ${Math.round(ms / 1000)}s.`);
    this.name = 'ErpTimeout';
  }
}

/**
 * Per-request cap (ms) for ERP work that runs without a deadline of its own (on-demand
 * pages); ERP_TIMEOUT_MS overrides it. A sync sets a deadline (withErpDeadline) instead.
 */
export const ERP_TIMEOUT_MS = Number(process.env.ERP_TIMEOUT_MS ?? 8000);

/** When the ERP work running now has to be done by (epoch ms), set by withErpDeadline. */
const erpDeadline = new AsyncLocalStorage<number>();

/**
 * Runs `fn` with every ERP request inside it allowed to wait until `at` (epoch ms), instead
 * of being cut off at ERP_TIMEOUT_MS. A busy ERP takes 30–45 seconds a page but does answer:
 * a request cut off at 8 seconds and asked again only starts that wait over.
 */
export function withErpDeadline<T>(at: number, fn: () => Promise<T>): Promise<T> {
  return erpDeadline.run(at, fn);
}

/** How long the next request may wait: until the deadline in force, else the fixed cap. */
function requestCap(): number {
  const at = erpDeadline.getStore();
  return at == null ? ERP_TIMEOUT_MS : Math.max(1_000, at - Date.now());
}

/**
 * At most this many ERP requests in flight from one server instance. A sync asks for
 * its pages at once (about twenty with the course registers); this keeps that a few
 * short waves instead of one burst the ERP might read as abuse.
 */
const ERP_CONCURRENCY = 8;
let inFlight = 0;
const waiting: (() => void)[] = [];

async function slot(): Promise<() => void> {
  if (inFlight >= ERP_CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
  inFlight++;
  return () => {
    inFlight--;
    waiting.shift()?.();
  };
}

/**
 * fetch() with a hard cap, reported as a coded timeout rather than a bare abort. Without
 * `fixedMs` the cap is the deadline in force (withErpDeadline), counted from when the
 * request actually goes out, not from when it started queueing for a slot.
 */
async function fetchWithin(url: string, init: RequestInit, fixedMs?: number): Promise<Response> {
  // Held until the answer starts; the ERP's pages are small, so reading them is quick.
  const release = await slot();
  const ms = fixedMs ?? requestCap();
  try {
    return await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(ms) });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') throw new ErpTimeout(ms);
    throw e;
  } finally {
    release();
  }
}

export function looksRateLimited(status: number, text: string): boolean {
  if (status === 429) return true;
  // Ignore matches inside scripts/styles — the ERP's own login page embeds
  // this message in its client-side JS, which is not an actual rate limit.
  const visible = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');
  return /too many requests/i.test(visible);
}

interface ErpResponse {
  status: number;
  text: string;
  jar: CookieJar;
  finalUrl: string;
}

/**
 * Fetch within the ERP origin, following 301/302/303 redirects manually
 * (converting to GET) so cookies stay under our control. With `stopAtRedirect` a
 * redirect is not followed: it comes back as is (empty text, `finalUrl` its target),
 * its cookies already in the jar.
 */
export async function erpFetch(
  path: string,
  init: RequestInit,
  jar: CookieJar,
  maxRedirects = 8,
  stopAtRedirect = false,
): Promise<ErpResponse> {
  let url = new URL(path, ERP_BASE).toString();
  let method = (init.method ?? 'GET').toUpperCase();
  let body = init.body;
  let headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
    Referer: new URL(LOGIN_PATH, ERP_BASE).toString(),
    ...(init.headers as Record<string, string> | undefined),
  };
  let currentJar = { ...jar };

  for (let i = 0; i <= maxRedirects; i++) {
    if (Object.keys(currentJar).length > 0) headers['Cookie'] = jarHeader(currentJar);
    const res = await fetchWithin(url, {
      ...init,
      method,
      body,
      headers,
      redirect: 'manual',
    });
    currentJar = mergeCookies(currentJar, res.headers);

    if ([301, 302, 303].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error('ERP redirect without location');
      const next = new URL(loc, url);
      if (next.origin !== new URL(ERP_BASE).origin) {
        throw new Error('ERP redirected off-origin; refusing to follow');
      }
      if (stopAtRedirect) {
        await res.arrayBuffer().catch(() => null);
        return { status: res.status, text: '', jar: currentJar, finalUrl: next.toString() };
      }
      url = next.toString();
      method = 'GET';
      body = undefined;
      headers = { ...headers, Referer: url };
      delete headers['Content-Type'];
      delete headers['Content-Length'];
      await res.arrayBuffer().catch(() => null);
      continue;
    }

    const text = await res.text();
    if (looksRateLimited(res.status, text)) throw new ErpRateLimited();
    // An error page parses as "no rows"; never let it pass for real data. The
    // page's own heading (e.g. Yii's exception name) goes into the message.
    if (res.status >= 400) {
      // Yii answers XHR errors in plain text ("Name: message"), pages with an <h1>.
      const visible = (s: string) =>
        decodeEntities(
          s
            .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
            .replace(/<[^>]+>/g, ' '),
        )
          .replace(/\b\d{8,12}\b/g, '#')
          .replace(/\s+/g, ' ')
          .trim();
      const heading = visible(
        text.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? text,
      ).slice(0, 160);
      throw Object.assign(new Error(`ERP answered HTTP ${res.status}${heading ? ` (${heading})` : ''}`), {
        status: res.status,
        detail: visible(text).slice(0, 1500),
      });
    }
    return { status: res.status, text, jar: currentJar, finalUrl: url };
  }
  throw new Error('Too many redirects talking to the ERP');
}

function formBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}

// ---------------------------------------------------------------------------
// Session encryption (AES-256-GCM). Used for both the short-lived pre-login
// session token and the httpOnly login session cookie.
// ---------------------------------------------------------------------------

let devKey: Buffer | null = null;

/**
 * The 32-byte key SESSION_SECRET holds, or null when it is not set. Throws when it is set
 * but malformed, so a bad value fails loudly instead of quietly falling back.
 */
export function configuredSessionKey(): Buffer | null {
  const s = process.env.SESSION_SECRET;
  if (!s || !s.trim()) return null;
  return decodeSessionSecret(s);
}

/** A SESSION_SECRET value as its 32 key bytes (64 hex chars or base64); throws otherwise. */
export function decodeSessionSecret(s: string): Buffer {
  const hex = s.replace(/[^0-9a-f]/gi, '');
  if (hex.length === 64) return Buffer.from(hex, 'hex');
  const b64 = Buffer.from(s.replace(/\s/g, ''), 'base64');
  if (b64.length === 32) return b64;
  throw new Error('SESSION_SECRET must decode to 32 bytes (64 hex chars or base64)');
}

function sessionKey(): Buffer {
  const configured = configuredSessionKey();
  if (configured) return configured;
  if (!devKey) {
    devKey = randomBytes(32);
    console.warn(
      '[erp] SESSION_SECRET not set — using an ephemeral key. Sessions will not survive restarts. Set SESSION_SECRET in production.',
    );
  }
  return devKey;
}

/** Seal a JSON-serializable payload into an opaque token string. */
export function sealSession(payload: Record<string, unknown>): string {
  const key = sessionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const pt = Buffer.from(JSON.stringify(payload), 'utf8');
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString('base64url');
}

/** Unseal a token; returns null when invalid, tampered, or expired. */
export function unsealSession<T = Record<string, unknown>>(token: string): (T & { exp?: number }) | null {
  try {
    const key = sessionKey();
    const buf = Buffer.from(token, 'base64url');
    if (buf.length < 12 + 16 + 1) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ct = buf.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
    const obj = JSON.parse(pt.toString('utf8')) as T & { exp?: number };
    if (obj.exp && Date.now() > obj.exp) return null;
    return obj;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Protocol flows
// ---------------------------------------------------------------------------

export interface CaptchaSession {
  jar: CookieJar;
  csrf: string;
  exp: number;
}

export async function startLoginSession(): Promise<{
  captchaImage: string;
  contentType: string;
  sessionToken: string;
}> {
  const loginUrl = new URL(LOGIN_PATH, ERP_BASE).toString();
  const page = await erpFetch(LOGIN_PATH, { method: 'GET' }, emptyJar());
  const csrf = extractCsrf(page.text);
  const captchaSrc = extractCaptchaSrc(page.text);
  if (!csrf || !captchaSrc) {
    throw new Error('Could not read the ERP login page (CSRF/captcha missing)');
  }
  const captchaUrl = new URL(captchaSrc, loginUrl).toString();
  // Fetch the image bytes directly with the same session cookies (the captcha
  // is bound to the PHP session, so it must be fetched in-session).
  const bin = await fetchWithin(captchaUrl, {
    headers: {
      Referer: loginUrl,
      Cookie: jarHeader(page.jar),
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      Accept: 'image/*',
    },
    redirect: 'manual',
  });
  if (bin.status === 429) throw new ErpRateLimited();
  if (!bin.ok) throw new Error(`ERP captcha answered HTTP ${bin.status}`);
  const jar = mergeCookies(page.jar, bin.headers);
  const buf = Buffer.from(await bin.arrayBuffer());
  const contentType = bin.headers.get('content-type') ?? 'image/png';
  const sessionToken = sealSession({
    jar,
    csrf,
    exp: Date.now() + 5 * 60 * 1000,
  } satisfies CaptchaSession);
  return {
    captchaImage: `data:${contentType};base64,${buf.toString('base64')}`,
    contentType,
    sessionToken,
  };
}

export interface LoginResult {
  ok: boolean;
  jar?: CookieJar;
  csrf?: string;
  termOptions?: TermList;
  error?: string;
  code?: LoginErrorCode;
}

const LOGIN_MESSAGES: Record<LoginErrorCode, string> = {
  bad_captcha: 'The captcha was read wrong.',
  bad_credentials: 'The ERP rejected that University ID or password.',
  rate_limited: 'The ERP is rate-limiting logins. Try again in a minute.',
  unknown: 'The ERP did not accept the login.',
};

export async function performLogin(
  session: CaptchaSession,
  username: string,
  password: string,
  captchaText: string,
): Promise<LoginResult> {
  try {
    const res = await erpFetch(
      LOGIN_PATH,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: new URL(ERP_BASE).origin,
          Referer: new URL(LOGIN_PATH, ERP_BASE).toString(),
        },
        body: formBody({
          _csrf: session.csrf,
          'LoginForm[username]': username,
          'LoginForm[password]': password,
          'LoginForm[captcha]': captchaText.trim().toLowerCase(),
          'LoginForm[qr_code]': '',
          'LoginForm[rememberMe]': '1',
          'login-button': '',
        }),
      },
      session.jar,
      8,
      // A good login answers with a redirect to the ERP's dashboard, a heavy page nothing
      // here reads; the session cookies come on the redirect itself, so it isn't followed.
      true,
    );
    const redirected = res.status >= 300 && res.status < 400;

    // A failed login re-renders the login form with per-field errors; read
    // them straight away instead of spending another ERP request on a probe.
    const formErrors = !redirected && detectLoginForm(res.text) ? parseLoginErrors(res.text) : [];
    if (formErrors.length > 0) {
      const code = classifyLoginError(formErrors);
      return { ok: false, code, error: pickLoginMessage(formErrors, code) ?? LOGIN_MESSAGES[code] };
    }

    // Verify auth by loading an authenticated page (the filter shell — the
    // courselist action needs a POSTed filter and can't serve as a probe).
    const ready = (html: string) => !detectLoginForm(html) && /academicyear/i.test(html);
    let probe = await erpFetch(ATTENDANCE_PAGE_PATH, { method: 'GET' }, res.jar);
    if (redirected && !ready(probe.text)) {
      // An ERP that finishes the login on the page it redirects to: visit it once, then look again.
      const landed = await erpFetch(res.finalUrl, { method: 'GET' }, probe.jar);
      // Or one that redirects a refused login back to its form, errors and all.
      const landedErrors = detectLoginForm(landed.text) ? parseLoginErrors(landed.text) : [];
      if (landedErrors.length > 0) {
        const code = classifyLoginError(landedErrors);
        return { ok: false, code, error: pickLoginMessage(landedErrors, code) ?? LOGIN_MESSAGES[code] };
      }
      probe = await erpFetch(ATTENDANCE_PAGE_PATH, { method: 'GET' }, landed.jar);
    }
    if (ready(probe.text)) {
      return {
        ok: true,
        jar: probe.jar,
        csrf: extractCsrf(probe.text) ?? session.csrf,
        termOptions: parseTermOptions(probe.text),
      };
    }
    const errs = parseLoginErrors(probe.text);
    const code = classifyLoginError(errs);
    return { ok: false, code, error: pickLoginMessage(errs, code) ?? LOGIN_MESSAGES[code] };
  } catch (e) {
    if (e instanceof ErpRateLimited) {
      return { ok: false, error: e.message, code: 'rate_limited' };
    }
    throw e;
  }
}

export interface AuthedSession {
  jar: CookieJar;
  csrf: string;
  exp: number;
  /** When this session's login happened (epoch ms); absent on sessions saved before it was kept. */
  loggedInAt?: number;
  term?: { academicyear: string; semesterid: string; semester: string };
  termOptions?: { years: { id: string; label: string }[]; semesters: { id: string; label: string }[] };
}

function xhrHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    'Content-Type': 'application/x-www-form-urlencoded',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: new URL(ERP_BASE).origin,
    Referer: new URL(ATTENDANCE_PATH, ERP_BASE).toString(),
    ...(extra ?? {}),
  };
}

async function postXhr(
  session: AuthedSession,
  path: string,
  fields: Record<string, string>,
): Promise<{ html: string; jar: CookieJar; csrf: string }> {
  const res = await erpFetch(path, { method: 'POST', headers: xhrHeaders(), body: formBody(fields) }, session.jar);
  if (detectLoginForm(res.text)) {
    const e = new Error('ERP session expired') as Error & { expired?: boolean };
    e.expired = true;
    throw e;
  }
  return { html: res.text, jar: res.jar, csrf: extractCsrf(res.text) ?? session.csrf };
}

/** The ERP's attendance list failed inside its own database (not something a retry can fix). */
export const ATTENDANCE_DOWN = 'erp_attendance_down';

/**
 * True when the ERP's course list crashed in its database. It runs one stored
 * procedure per registered course (student_course_attendance_register), so a
 * database error there also means the term has courses.
 */
export function isAttendanceDown(e: unknown): boolean {
  return (e as { code?: string })?.code === ATTENDANCE_DOWN;
}

function databaseError(e: unknown): boolean {
  const text = `${(e as { detail?: string })?.detail ?? ''} ${e instanceof Error ? e.message : ''}`;
  return /SQLSTATE|Database Exception|yii\\db\\Exception|attendance_register/i.test(text);
}

export async function fetchAttendanceHtml(
  session: AuthedSession,
  term: { academicyear: string; semesterid: string; semester: string },
): Promise<{ html: string; jar: CookieJar; csrf: string }> {
  // The searchgetinput page is only the filter shell; the ERP's own JS posts
  // the filter to the courselist action and injects the returned table.
  const fields = {
    _csrf: session.csrf,
    'DynamicModel[academicyear]': term.academicyear,
    'DynamicModel[semesterid]': term.semesterid,
  };
  const at = `${term.academicyear}:${term.semesterid}`;
  const down = (e: unknown) => {
    console.warn(`[erp] attendance ${at}: the ERP's database failed: ${((e as { detail?: string })?.detail ?? '').slice(0, 300)}`);
    return Object.assign(
      new Error('The ERP’s own attendance page fails with a database error on the university’s side.'),
      { code: ATTENDANCE_DOWN, status: 500 },
    );
  };
  let first: unknown;
  try {
    return await postXhr(session, ATTENDANCE_PATH, fields);
  } catch (e) {
    if ((e as { status?: number })?.status !== 500) throw e;
    if (databaseError(e)) throw down(e);
    first = e;
  }

  // Any other 500: post again the way the ERP's own page does, from the
  // filter page (its token, its URL as referrer).
  const pageUrl = new URL(ATTENDANCE_PAGE_PATH, ERP_BASE).toString();
  const page = await erpFetch(ATTENDANCE_PAGE_PATH, { method: 'GET' }, session.jar);
  if (detectLoginForm(page.text)) throw Object.assign(new Error('ERP session expired'), { expired: true });
  const csrf = extractCsrf(page.text) ?? session.csrf;
  try {
    const res = await erpFetch(
      ATTENDANCE_PATH,
      { method: 'POST', headers: xhrHeaders({ Referer: pageUrl }), body: formBody({ ...fields, _csrf: csrf }) },
      page.jar,
    );
    if (detectLoginForm(res.text)) throw Object.assign(new Error('ERP session expired'), { expired: true });
    return { html: res.text, jar: res.jar, csrf };
  } catch (e) {
    if ((e as { status?: number })?.status !== 500) throw e;
    if (databaseError(e)) throw down(e);
    const why = (x: unknown) => (x instanceof Error ? x.message : String(x));
    throw Object.assign(new Error(`attendance failed (${why(first)}; again from the filter page: ${why(e)})`), { status: 500 });
  }
}

export async function fetchTimetableHtml(
  session: AuthedSession,
  term: { academicyear: string; semesterid: string; semester: string },
): Promise<{ html: string; jar: CookieJar; csrf: string }> {
  // The timetable filter is a GET form (data-pjax) targeting
  // individualstudenttimetableget with UniversityMasterAcademicTimetableView fields.
  const params = new URLSearchParams({
    r: 'timetables/universitymasteracademictimetableview/individualstudenttimetableget',
    'UniversityMasterAcademicTimetableView[academicyear]': term.academicyear,
    'UniversityMasterAcademicTimetableView[semesterid]': term.semesterid,
  });
  const res = await erpFetch(`/index.php?${params.toString()}`, { method: 'GET' }, session.jar);
  if (detectLoginForm(res.text)) {
    const e = new Error('ERP session expired') as Error & { expired?: boolean };
    e.expired = true;
    throw e;
  }
  return { html: res.text, jar: res.jar, csrf: extractCsrf(res.text) ?? session.csrf };
}

export async function fetchCgpaHtml(
  session: AuthedSession,
): Promise<{ html: string; jar: CookieJar; csrf: string }> {
  // The CGPA grid answers to GET (and tolerates POST); prefer GET.
  const res = await erpFetch(CGPA_PATH, { method: 'GET' }, session.jar);
  if (detectLoginForm(res.text)) {
    const e = new Error('ERP session expired') as Error & { expired?: boolean };
    e.expired = true;
    throw e;
  }
  return { html: res.text, jar: res.jar, csrf: extractCsrf(res.text) ?? session.csrf };
}

export function isSessionExpiredError(e: unknown): boolean {
  return (e as { expired?: boolean })?.expired === true;
}

/** The ERP path of a page we already hold a link to (registers, receipts). */
function sameOriginPath(href: string): string {
  const url = new URL(href, ERP_BASE);
  if (url.origin !== new URL(ERP_BASE).origin) throw new Error('ERP link points off-origin; refusing to follow');
  return `${url.pathname}${url.search}`;
}

/** GET one of the ERP's own linked pages (a course register, a fee receipt). */
async function fetchLinkedPage(session: AuthedSession, href: string): Promise<{ html: string; jar: CookieJar; csrf: string }> {
  const res = await erpFetch(sameOriginPath(href), { method: 'GET' }, session.jar);
  if (detectLoginForm(res.text)) {
    const e = new Error('ERP session expired') as Error & { expired?: boolean };
    e.expired = true;
    throw e;
  }
  return { html: res.text, jar: res.jar, csrf: extractCsrf(res.text) ?? session.csrf };
}

/** One course's attendance register: every conducted class with its date and period. */
export function fetchRegisterHtml(session: AuthedSession, href: string) {
  return fetchLinkedPage(session, href);
}

/** One fee order's online payment receipt. */
export function fetchFeeReceiptHtml(session: AuthedSession, href: string) {
  return fetchLinkedPage(session, href);
}

/** The most pages of fee orders read (the ERP lists 20 orders a page). */
const FEE_ORDER_PAGES_MAX = 25;

/**
 * Every online fee order of the student (all academic years), as the pages of the ERP's
 * grid, page 1 first. The grid shows 20 orders a page, so a student with more has the
 * oldest on later pages; those are asked for at once once page 1 says how many there are.
 * Any page failing fails the lot, so a sync keeps its last complete list, not a cut one.
 */
export async function fetchFeeOrderPages(session: AuthedSession): Promise<{ pages: string[]; jar: CookieJar; csrf: string }> {
  const get = async (n: number, jar: CookieJar) => {
    const res = await erpFetch(n === 1 ? FEE_ORDERS_PATH : `${FEE_ORDERS_PATH}&page=${n}`, { method: 'GET' }, jar);
    if (detectLoginForm(res.text)) throw expired();
    return res;
  };
  const first = await get(1, session.jar);
  const count = Math.min(FEE_ORDER_PAGES_MAX, gridPageCount(first.text));
  const rest = await Promise.all(Array.from({ length: count - 1 }, (_, i) => get(i + 2, first.jar)));
  return {
    pages: [first.text, ...rest.map((r) => r.text)],
    jar: rest.at(-1)?.jar ?? first.jar,
    csrf: extractCsrf(first.text) ?? session.csrf,
  };
}

// ---------------------------------------------------------------------------
// On-demand pages (lib/erp/records.ts): marks, profile, fees, circulars.
// ---------------------------------------------------------------------------

function expired(): Error & { expired: boolean } {
  return Object.assign(new Error('ERP session expired'), { expired: true });
}

/** GET an ERP page by route ("studentinfo/…/viewprofileindi") or by a same-origin link the ERP gave us. */
export async function erpPage(session: AuthedSession, routeOrHref: string): Promise<{ html: string; jar: CookieJar }> {
  const path = routeOrHref.includes('index.php') ? sameOriginPath(routeOrHref) : `/index.php?r=${encodeURIComponent(routeOrHref)}`;
  const res = await erpFetch(path, { method: 'GET' }, session.jar);
  if (detectLoginForm(res.text)) throw expired();
  return { html: res.text, jar: res.jar };
}

/**
 * A search form posted back to its own page (year and semester filters). The form's
 * CSRF token comes from `formHtml` (the page as just loaded), else the session's.
 */
export async function erpSearch(
  session: AuthedSession,
  route: string,
  fields: Record<string, string>,
  formHtml?: string,
): Promise<{ html: string; jar: CookieJar }> {
  const path = `/index.php?r=${encodeURIComponent(route)}`;
  const csrf = (formHtml && extractCsrf(formHtml)) || session.csrf;
  const res = await erpFetch(
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: new URL(ERP_BASE).origin, Referer: new URL(path, ERP_BASE).toString() },
      body: formBody({ _csrf: csrf, ...fields }),
    },
    session.jar,
  );
  if (detectLoginForm(res.text)) throw expired();
  return { html: res.text, jar: res.jar };
}

/**
 * Posts one of the ERP's own forms exactly as a browser would: `fields` in document
 * order (duplicate names allowed), to the form's same-origin action. The only ERP
 * write Attenly makes; lib/erp/feedback.ts uses it for course feedback.
 */
export async function erpPostForm(
  session: AuthedSession,
  action: string,
  fields: [string, string][],
  referer: string,
): Promise<{ html: string; jar: CookieJar; finalUrl: string; status: number }> {
  const path = sameOriginPath(action);
  const body = new URLSearchParams();
  for (const [k, v] of fields) body.append(k, v);
  const res = await erpFetch(
    path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: new URL(ERP_BASE).origin,
        Referer: new URL(sameOriginPath(referer), ERP_BASE).toString(),
      },
      body: body.toString(),
    },
    session.jar,
  );
  if (detectLoginForm(res.text)) throw expired();
  return { html: res.text, jar: res.jar, finalUrl: res.finalUrl, status: res.status };
}

/** A document the ERP serves (a circular's PDF), as bytes. Same-origin links only. */
export async function erpDocument(session: AuthedSession, href: string): Promise<{ bytes: Buffer; contentType: string; filename: string | null }> {
  let url = new URL(sameOriginPath(href), ERP_BASE).toString();
  for (let i = 0; i < 6; i++) {
    const res = await fetchWithin(
      url,
      {
        headers: {
          Cookie: jarHeader(session.jar),
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
          Referer: new URL('/index.php', ERP_BASE).toString(),
        },
        redirect: 'manual',
      },
      20_000,
    );
    if ([301, 302, 303].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) break;
      const next = new URL(loc, url);
      if (next.origin !== new URL(ERP_BASE).origin) throw new Error('ERP redirected off-origin; refusing to follow');
      url = next.toString();
      continue;
    }
    if (res.status === 429) throw new ErpRateLimited();
    if (!res.ok) throw new Error(`ERP answered HTTP ${res.status}`);
    const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
    const bytes = Buffer.from(await res.arrayBuffer());
    if (contentType.includes('text/html') && detectLoginForm(bytes.toString('utf8'))) throw expired();
    const disposition = res.headers.get('content-disposition') ?? '';
    const filename = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1] ?? null;
    return { bytes, contentType, filename };
  }
  throw new Error('Too many redirects talking to the ERP');
}

/**
 * A large ERP file (a scanned answer script, several MB), streamed rather than held in
 * memory. Same-origin links only; the caller checks what came back.
 */
export async function erpStream(session: AuthedSession, href: string): Promise<{ body: ReadableStream<Uint8Array>; contentType: string; length: number | null }> {
  const url = new URL(sameOriginPath(href), ERP_BASE).toString();
  const res = await fetchWithin(
    url,
    {
      headers: {
        Cookie: jarHeader(session.jar),
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Referer: new URL('/index.php', ERP_BASE).toString(),
      },
      redirect: 'manual',
    },
    45_000,
  );
  if (res.status === 429) throw new ErpRateLimited();
  if (res.status >= 300 && res.status < 400) throw expired(); // the ERP sends a lapsed session to its login page
  if (!res.ok || !res.body) throw new Error(`ERP answered HTTP ${res.status}`);
  // fetch decompresses a gzipped answer (the ERP labels these files text/html, which servers
  // compress), so its Content-Length then counts the compressed bytes, not the ones streamed on.
  const encoded = (res.headers.get('content-encoding') ?? 'identity').trim().toLowerCase() !== 'identity';
  const length = encoded ? NaN : Number(res.headers.get('content-length'));
  return { body: res.body, contentType: res.headers.get('content-type') ?? '', length: Number.isFinite(length) && length > 0 ? length : null };
}
