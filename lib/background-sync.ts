import { assumeSignedIn, isSignedIn } from './db/sign-ins';
import { accountsOf, sealPlaintextPasswords, usersWithAccounts } from './db/users';
import { syncAccount, type SyncCode } from './sync';

/** Accounts synced at once. The ERP client caps requests in flight on its own (lib/erp/client.ts). */
const PARALLEL = 3;

const mask = (id: string) => `…${id.slice(-3)}`;

/**
 * The background sync: the linked ERP accounts of everyone signed in whose data is older than
 * three minutes, skipping accounts that are waiting for a new password. A few accounts sync at
 * once, so one stuck behind a slow ERP doesn't hold back everyone after it, and a login under
 * half an hour old is reused (an older one is renewed, which is what notices a password changed
 * on the ERP). Throws only when the database can't be reached.
 *
 * Run every hour on Render by /api/cron/sync, or by hand with scripts/background-sync.ts.
 */
export async function backgroundSync(opts: {
  /** Stop starting new syncs this long after the job started. */
  budgetMs: number;
  /** Every sync stops waiting on the ERP by this long after the job started. */
  hardStopMs: number;
}) {
  const started = Date.now();

  // Passwords an earlier build stored in plain text are sealed first, paused accounts included.
  const sealed = await sealPlaintextPasswords().catch((e: unknown) => {
    console.error('[background-sync] seal', e instanceof Error ? e.message : e);
    return 0;
  });

  await assumeSignedIn();
  const users = await usersWithAccounts();

  // The longest-waiting accounts first: a run that runs out of time leaves the freshest ones
  // for the next run, so no account sits at the back of the queue run after run.
  const signedIn = users.filter((user) => isSignedIn(user));
  const jobs = signedIn
    .flatMap((user) =>
      accountsOf(user).map((account) => ({
        user,
        universityId: account.universityId,
        last: account.lastSyncAt ? new Date(account.lastSyncAt).getTime() : 0,
      })),
    )
    .sort((a, b) => a.last - b.last);
  const results: { account: string; code: SyncCode | 'skipped_budget' }[] = new Array(jobs.length);
  let rateLimited = false;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        const { user, universityId } = jobs[i];
        if (rateLimited || Date.now() - started > opts.budgetMs) {
          results[i] = { account: mask(universityId), code: 'skipped_budget' };
          continue;
        }
        const r = await syncAccount({ user, universityId, force: false, reuseSession: true, until: started + opts.hardStopMs });
        results[i] = { account: mask(universityId), code: r.code };
        if (r.code === 'rate_limited') rateLimited = true; // back off: the rest wait for the next run
      }
    }),
  );

  const count = (codes: string[]) => results.filter((r) => codes.includes(r.code)).length;
  return {
    ...(sealed > 0 ? { sealedPasswords: sealed } : {}),
    synced: count(['synced']),
    fresh: count(['fresh']),
    waiting: count(['needs_password', 'skipped_budget', 'busy']),
    failed: results.length - count(['synced', 'fresh', 'needs_password', 'skipped_budget', 'busy']),
    /** People left out because they signed out or their sign-in ended. */
    signedOut: users.length - signedIn.length,
    results,
  };
}
