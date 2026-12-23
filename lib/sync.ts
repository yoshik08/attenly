import { findAccount, getUser, passwordStillSaved, pausedByUnreadableSeal, recordSync, resolvePassword, UNREADABLE_HERE, type ErpAccount, type UserDoc } from './db/users';
import { passwordKeyFingerprint, sealFingerprint } from './db/password-seal';
import { deleteSnapshots, getLatestSnapshot, saveFullSnapshot, toClientSnapshot, type ClientSnapshot, type SnapshotDoc } from './db/snapshots';
import { waitForLock, withLock } from './db/locks';
import { clearErpSession, loadErpSession, saveErpSession } from './db/erp-session';
import { autoLogin, coded, pullAll, isSessionExpiredError, type AuthedSession } from './erp/full-sync';
import { withErpDeadline } from './erp/client';
import { classifySyncError, MANUAL_SLOW_MESSAGE, nothingUsable, SYNC_MESSAGES, type SyncCode } from './sync-codes';
import { sameTermIds, termFromIds, type Term } from './terms';
import { creditsReader, programOf, programRanker } from './klef';
import { hintIsRunning } from './program';
import { betterProgram } from './local-snapshot';
import { FRESH_MS, freshAt } from './freshness';

export { FRESH_MS } from './freshness';

/** A crashed sync releases its lock after this long. */
const LOCK_MS = 150_000;
/**
 * The manual sync button promises an answer within five seconds. Everything it
 * asks the ERP runs against this budget; past it the sync stops and says why
 * instead of leaving the button spinning.
 */
export const MANUAL_BUDGET_MS = 4_500;
/**
 * Force sync: one sync that waits for a slow ERP instead of giving up and asking again.
 * A busy ERP takes 30–45 seconds a page but answers; this is as long as the server may
 * run one request (Vercel's 300-second limit) less room to save what came back.
 */
export const PATIENT_BUDGET_MS = 280_000;
/**
 * The app's background refresh and the backend job log in again once the saved session's
 * login is this old: that is how a password changed on the ERP is noticed.
 */
const REFRESH_LOGIN_MS = 30 * 60_000;
/**
 * Once attendance, timetable, CGPA and fees are in, a sync that isn't the backend job waits
 * this much longer for the course registers (History); any still out keep their last copy.
 */
const REGISTERS_GRACE_MS = 45_000;
/** Force sync starts over after a captcha misread or a dropped connection only while this much time is left. */
const PATIENT_RETRY_MIN_MS = 45_000;
/** Answers Force sync starts over on: the ERP didn't refuse anything, it just didn't get through. */
const PATIENT_RETRY: ReadonlySet<SyncCode> = new Set(['bad_captcha', 'solver_unavailable', 'erp_unreachable', 'failed']);
/**
 * How long a sync without a budget (the backend job, the app's own refresh) may wait to read
 * a batch's programme-structure site (lib/klef.ts) when its daily copy is missing or old.
 * A sync with a budget (the button, Force sync) never waits: it uses the stored copy.
 */
const PROGRAM_WAIT_MS = 20_000;


export type { SyncCode } from './sync-codes';

export interface SyncResult {
  ok: boolean;
  code: SyncCode;
  message?: string;
  snapshot: ClientSnapshot | null;
}

const MESSAGES = SYNC_MESSAGES;

/** The account was unlinked while its sync was running: nothing it pulled is kept. */
class Unlinked extends Error {}

/**
 * The account as it is saved right now, or null once it is unlinked. A sync waits on the ERP for
 * up to minutes, and the account can be unlinked, or another semester picked for it, meanwhile.
 */
async function accountNow(googleId: string, universityId: string): Promise<ErpAccount | null> {
  const now = await getUser(googleId);
  return now ? findAccount(now, universityId) : null;
}

/** Whether two picks in Settings ask for the same semester (none picked is the automatic one). */
const samePick = (a: ErpAccount['term'], b: ErpAccount['term']): boolean => (a && b ? sameTermIds(a, b) : !a && !b);

const classify = classifySyncError;

/** Resolve `p`, or give up at `at` with a coded, readable timeout. */
function withDeadline<T>(p: Promise<T>, at: number): Promise<T> {
  const ms = Math.max(1, at - Date.now());
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(coded(`The ERP took longer than ${Math.round(ms / 1000)} seconds.`, 'erp_slow')), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * The term shown now, when it had courses: pulled straight away while only the terms
 * newer than it are checked alongside (lib/erp/full-sync.ts pullAll `hint`).
 */
function termHint(previous: SnapshotDoc | null): Term | undefined {
  if (!previous || (previous.attendance?.length ?? 0) === 0 || !previous.term) return undefined;
  return previous.term;
}

/** How a sync that hit its deadline is explained, by the kind of sync it was. */
function slowMessage(opts: { manual?: boolean; patient?: boolean }): string {
  if (opts.patient) {
    return `The ERP didn’t finish within ${Math.round(PATIENT_BUDGET_MS / 60_000 * 2) / 2} minutes. Attenly kept the numbers it has, and the background sync keeps trying.`;
  }
  if (opts.manual) return MANUAL_SLOW_MESSAGE;
  return MESSAGES.erp_slow;
}

/**
 * Sync one ERP account of a Google user.
 *  - not forced and the latest snapshot is fresh → returned as-is, no ERP traffic
 *  - the saved password is missing or was rejected → stops until it is re-entered
 *  - a password an earlier build stored in plain text is sealed on the next write
 *
 * Every ERP request in it may wait until the sync's deadline (lib/erp/client.ts
 * withErpDeadline): a slow page is waited for, never cut off and asked again.
 */
export async function syncAccount(opts: {
  user: UserDoc;
  universityId?: string | null;
  force?: boolean;
  /** The sync button: reuses the saved ERP session and answers within MANUAL_BUDGET_MS. */
  manual?: boolean;
  /**
   * Force sync: waits up to PATIENT_BUDGET_MS for a slow ERP, reuses any saved session that
   * still works, and waits out another sync of the account instead of answering 'busy'.
   * A captcha misread or a dropped connection starts it over while there is time left;
   * nothing it already asked the ERP for is asked again because it was slow.
   */
  patient?: boolean;
  /**
   * Reuse the saved ERP session while its login is under half an hour old (the app's own
   * refresh and the backend job). Logging in again after that is what notices a password
   * changed on the ERP.
   */
  reuseSession?: boolean;
  /** A hard stop (epoch ms) of the caller's own, such as the backend job's time limit. */
  until?: number;
}): Promise<SyncResult> {
  const { user } = opts;
  const account = findAccount(user, opts.universityId);
  if (!account) return { ok: false, code: 'no_account', message: MESSAGES.no_account, snapshot: null };
  const { universityId } = account;
  const started = Date.now();
  // Everything this run asks the ERP has to fit in the promise made to the button.
  const budget = opts.patient ? PATIENT_BUDGET_MS : opts.manual ? MANUAL_BUDGET_MS : null;
  const deadline = Math.min(started + (budget ?? LOCK_MS), opts.until ?? Infinity);
  // The lock outlives the run, so nobody takes over a sync that is still waiting on the ERP.
  const lockMs = Math.max(LOCK_MS, deadline - started + 15_000);

  let previous = await getLatestSnapshot(user.googleId, universityId);
  let prevView = previous ? toClientSnapshot(previous) : null;
  /** The semester this sync is for; follows a pick made while it runs. */
  let pick = account.term ?? null;
  // A snapshot synced before the semester was last picked (or set back to automatic) shows
  // the old choice, however recent it is: the pick has to stick even when the sync that
  // followed it didn't get through.
  const syncedAt = previous ? new Date(previous.syncedAt).getTime() : 0;
  const choiceChanged = account.termChangedAt != null && new Date(account.termChangedAt).getTime() > syncedAt;
  if (!opts.force && previous && !choiceChanged && Date.now() - freshAt(previous) < FRESH_MS) {
    return { ok: true, code: 'fresh', snapshot: prevView };
  }

  // A pause written only because some deployment couldn't open the seal is not a reason to
  // stop: the ERP never rejected the password (see pausedByUnreadableSeal).
  if (account.needsPassword && !pausedByUnreadableSeal(account)) {
    return { ok: false, code: 'needs_password', message: account.lastError?.message ?? MESSAGES.needs_password, snapshot: prevView };
  }
  const creds = resolvePassword(account);
  if (!creds) {
    if (!account.creds && !account.otherSeals?.length) {
      await recordSync(user.googleId, universityId, { ok: false, code: 'needs_password', message: MESSAGES.needs_password, needsPassword: true });
      return { ok: false, code: 'needs_password', message: MESSAGES.needs_password, snapshot: prevView };
    }
    // Saved, but sealed with a key this deployment doesn't have. Nothing is written: the
    // deployment whose key it is keeps syncing it, and this one asks for it on its own screen.
    const theirs = [account.creds, ...(account.otherSeals ?? [])].map(sealFingerprint).filter(Boolean).join(',') || 'pre-p2';
    console.error(`[sync] …${universityId.slice(-3)} password sealed with key ${theirs}; this deployment has ${passwordKeyFingerprint() ?? 'none'}. Set the same SESSION_SECRET on every deployment.`);
    return { ok: false, code: 'needs_password', message: UNREADABLE_HERE, snapshot: prevView };
  }

  const lockKey = `sync:${universityId}`;
  const run = async (): Promise<SnapshotDoc> => {
    // Read again now the lock is held: another sync (another device, the backend job) may have
    // saved a newer copy since the one read above, and what this sync keeps for a failed read
    // has to come from that copy, never an older one.
    previous = (await getLatestSnapshot(user.googleId, universityId)) ?? previous;
    // A saved ERP session skips the captcha solve and the login entirely;
    // that is the difference between a five-second sync and a twenty-second one.
    const login = async (): Promise<AuthedSession> => autoLogin(universityId, creds.password);
    // The button and Force sync reuse whatever saved session still works. The app's own
    // refresh and the backend job take only one logged in within REFRESH_LOGIN_MS, so a
    // password changed on the ERP still surfaces within that.
    const any = opts.manual || opts.patient;
    const kept = any || opts.reuseSession ? await loadErpSession(universityId, any ? undefined : REFRESH_LOGIN_MS) : null;
    let session: AuthedSession = kept ?? (await withDeadline(login(), deadline));

    // The button and Force sync can't wait on a batch's 10 MB programme page; they use the stored copy.
    const programWait = { waitMs: budget != null ? 0 : PROGRAM_WAIT_MS };
    // A term picked in Settings wins; otherwise the term shown now is pulled at once
    // while only the newer terms are checked alongside.
    const pulled = (s: AuthedSession) => {
      const picked = pick ? termFromIds(pick, s.termOptions) : undefined;
      // Course registers (History) start as soon as the attendance page is in. The button
      // leaves any still out shortly before its deadline; every sync but the backend job
      // stops waiting for them a while after everything else is in.
      const hint = termHint(previous);
      return pullAll(s, picked, {
        registers: true,
        hint,
        hintRunning: hintIsRunning(previous),
        // Trimester students: the term with the latest trimester's courses is the current one.
        // Ranking also asks about the shown year's other semesters, so a semester student's
        // syncs never pay for it; a first sync asks about every term anyway.
        rank: !hint || previous?.program ? programRanker(programWait) : undefined,
        // A failed course's credits (the ERP prints 0): asked only when the grade list has an F.
        credits: creditsReader(programWait),
        registersBy: deadline - 500,
        ...(opts.manual || opts.patient || opts.reuseSession ? { registersGraceMs: REGISTERS_GRACE_MS } : {}),
      });
    };

    const pullOnce = async () => {
      try {
        return await withDeadline(pulled(session), deadline);
      } catch (e) {
        if (!isSessionExpiredError(e) || Date.now() > deadline) throw e;
        // The saved session had gone stale on the ERP: log in once and retry.
        await clearErpSession(universityId);
        session = await withDeadline(login(), deadline);
        return withDeadline(pulled(session), deadline);
      }
    };

    let data;
    let program;
    for (;;) {
      data = await pullOnce();
      if (nothingUsable(data.failed)) throw coded(MESSAGES.erp_unreachable, 'erp_unreachable');
      // Which trimester programme the term's courses are in (null: not a trimester student).
      const sameTerm = sameTermIds(previous?.term, data.term);
      const courses = data.attendance.length > 0 || !sameTerm ? data.attendance : (previous?.attendance ?? []);
      const found = await programOf(
        courses.map((c) => c.code),
        { waitMs: Math.max(0, Math.min(programWait.waitMs, deadline - Date.now() - 1_000)) },
      );
      program = sameTerm ? betterProgram(found, previous?.program) : found;
      const now = await accountNow(user.googleId, universityId);
      // Unlinked while the ERP was answering: unlinking deleted everything, so nothing is saved back.
      if (!now) throw new Unlinked();
      if (samePick(now.term, pick)) break;
      // Another semester was picked while the ERP was answering (on the phone, during the backend
      // job): saving this one now would put the old semester back as the newest copy, over the pick.
      // Pull the picked one instead. A pick made after this check is newer than the copy saved
      // below, which is all the next sync needs to follow it (choiceChanged).
      pick = now.term ?? null;
    }
    const saved = await saveFullSnapshot({
      universityId,
      googleId: user.googleId,
      data,
      previous,
      termOptions: session.termOptions,
      program,
    });
    // Unlinked between the check and the save: take the save back.
    if (!(await accountNow(user.googleId, universityId))) {
      await deleteSnapshots(user.googleId, universityId);
      throw new Unlinked();
    }
    await saveErpSession(universityId, session).catch(() => undefined);
    // Writing the outcome also seals a password an earlier build left in plain text.
    await recordSync(user.googleId, universityId, { ok: true });
    return saved;
  };

  /** Force sync: run again after an answer that says the ERP never got the request, while time is left. */
  const patiently = async (): Promise<SnapshotDoc> => {
    for (;;) {
      try {
        return await run();
      } catch (e) {
        if (e instanceof Unlinked) throw e;
        const code = classify(e);
        if (!opts.patient || !PATIENT_RETRY.has(code) || deadline - Date.now() < PATIENT_RETRY_MIN_MS) throw e;
        console.warn(`[sync] …${universityId.slice(-3)} force sync: ${code}, starting over`);
        if (code === 'failed') await clearErpSession(universityId);
        await new Promise((r) => setTimeout(r, 3_000));
      }
    }
  };

  try {
    let held = await withErpDeadline(deadline, () => withLock(lockKey, lockMs, patiently));
    if (!held.acquired && opts.patient) {
      // Another sync of this account (another device, the app's own refresh, the backend job)
      // is talking to the ERP: wait for it instead of starting a second one.
      await waitForLock(lockKey, deadline - 20_000);
      const latest = await getLatestSnapshot(user.googleId, universityId);
      if (latest && new Date(latest.syncedAt).getTime() >= started) {
        return { ok: true, code: 'synced', snapshot: toClientSnapshot(latest) };
      }
      previous = latest ?? previous;
      prevView = previous ? toClientSnapshot(previous) : prevView;
      held = await withErpDeadline(deadline, () => withLock(lockKey, lockMs, patiently));
    }
    if (!held.acquired) return { ok: false, code: 'busy', message: MESSAGES.busy, snapshot: prevView };
    return { ok: true, code: 'synced', snapshot: toClientSnapshot(held.value) };
  } catch (e) {
    if (e instanceof Unlinked) return { ok: false, code: 'no_account', message: MESSAGES.no_account, snapshot: null };
    const code = classify(e);
    const message = code === 'erp_slow' ? slowMessage(opts) : MESSAGES[code];
    console.error(`[sync] …${universityId.slice(-3)} ${code} after ${Math.round((Date.now() - started) / 1000)}s:`, e instanceof Error ? e.message : e);
    if (code === 'bad_credentials') {
      // Refused, but another password was entered while this ran (the backend job read the account
      // minutes ago): the new one hasn't been tried, so nothing is paused and the next sync uses it.
      if (!(await passwordStillSaved(user.googleId, universityId, creds.password).catch(() => true))) {
        return { ok: false, code: 'failed', message: 'Your ERP password changed while this sync ran. The next sync uses the new one.', snapshot: prevView };
      }
      // A rejected password also invalidates the session we were reusing.
      await clearErpSession(universityId);
    }
    await recordSync(user.googleId, universityId, {
      ok: false,
      code,
      message,
      needsPassword: code === 'bad_credentials',
    }).catch(() => undefined);
    return { ok: false, code, message, snapshot: prevView };
  }
}
