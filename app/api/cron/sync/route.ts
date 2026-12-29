import { createHash, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { assumeSignedIn, isSignedIn } from '@/lib/db/sign-ins';
import { accountsOf, sealPlaintextPasswords, usersWithAccounts } from '@/lib/db/users';
import { syncAccount, type SyncCode } from '@/lib/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST /api/cron/sync — the backend sync, started by the Cloudflare Worker in
 * workers/cron, with GitHub Actions as a fallback.
 * Syncs the linked ERP accounts of everyone signed in whose data is older than three minutes,
 * skipping accounts that are waiting for a new password. A few accounts sync at
 * once, so one stuck behind a slow ERP doesn't hold back everyone after it, and a
 * login under half an hour old is reused (an older one is renewed, which is what
 * notices a password changed on the ERP).
 *
 * Auth: a GitHub Actions OIDC token (audience "attenly-cron", repository
 * yoshik08/attenly), or CRON_SECRET (the Worker, and manual runs). Calls with
 * CRON_SECRET sync nothing unless HOURLY_SYNC is "on"; GitHub's runs always do.
 *
 * The response is printed in a public Actions log, so account ids are masked.
 */
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const OIDC_AUDIENCE = 'attenly-cron';
const OIDC_REPO = 'yoshik08/attenly';
const JWKS = createRemoteJWKSet(new URL(`${OIDC_ISSUER}/.well-known/jwks`));

/** Stop starting new syncs after this, so the function finishes inside maxDuration. */
const BUDGET_MS = 230_000;
/** Every sync stops waiting on the ERP by this long after the job started. */
const HARD_STOP_MS = 285_000;
/** Accounts synced at once. The ERP client caps requests in flight on its own (lib/erp/client.ts). */
const PARALLEL = 3;

/** Who is calling: the holder of CRON_SECRET (the hourly Worker), GitHub Actions, or nobody known. */
async function caller(req: Request): Promise<'secret' | 'github' | null> {
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;
  const secret = process.env.CRON_SECRET;
  // Compared by digest in constant time, so the answer's timing says nothing about the secret.
  const digest = (v: string) => createHash('sha256').update(v).digest();
  if (secret && timingSafeEqual(digest(token), digest(secret))) return 'secret';
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer: OIDC_ISSUER, audience: OIDC_AUDIENCE });
    return payload.repository === OIDC_REPO ? 'github' : null;
  } catch {
    return null;
  }
}

const mask = (id: string) => `…${id.slice(-3)}`;

export async function POST(req: Request) {
  const from = await caller(req);
  if (!from) {
    return Response.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  // The hourly sync is off until HOURLY_SYNC is "on". Answered as a run with nothing to do, before
  // the database is touched, so the Worker's calls cost next to nothing and don't count as failed.
  if (from === 'secret' && process.env.HOURLY_SYNC !== 'on') {
    return Response.json({ ok: true, paused: true, synced: 0, fresh: 0, waiting: 0, failed: 0, signedOut: 0, results: [] });
  }
  const started = Date.now();

  // Passwords an earlier build stored in plain text are sealed first, paused accounts included.
  const sealed = await sealPlaintextPasswords().catch((e: unknown) => {
    console.error('[api/cron/sync] seal', e instanceof Error ? e.message : e);
    return 0;
  });

  let users;
  try {
    await assumeSignedIn();
    users = await usersWithAccounts();
  } catch (e) {
    console.error('[api/cron/sync] users', e instanceof Error ? e.message : e);
    return Response.json({ ok: false, error: 'Database unavailable.' }, { status: 503 });
  }

  // The longest-waiting accounts first: a run that runs out of time leaves the freshest ones
  // for the next run, so no account sits at the back of the queue run after run.
  const signedIn = users.filter((user) => isSignedIn(user));
  const jobs = signedIn
    .flatMap((user) => accountsOf(user).map((account) => ({ user, universityId: account.universityId, last: account.lastSyncAt ? new Date(account.lastSyncAt).getTime() : 0 })))
    .sort((a, b) => a.last - b.last);
  const results: { account: string; code: SyncCode | 'skipped_budget' }[] = new Array(jobs.length);
  let rateLimited = false;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        const { user, universityId } = jobs[i];
        if (rateLimited || Date.now() - started > BUDGET_MS) {
          results[i] = { account: mask(universityId), code: 'skipped_budget' };
          continue;
        }
        const r = await syncAccount({ user, universityId, force: false, reuseSession: true, until: started + HARD_STOP_MS });
        results[i] = { account: mask(universityId), code: r.code };
        if (r.code === 'rate_limited') rateLimited = true; // back off: the rest wait for the next run
      }
    }),
  );

  const count = (codes: string[]) => results.filter((r) => codes.includes(r.code)).length;
  return Response.json({
    ok: true,
    ...(sealed > 0 ? { sealedPasswords: sealed } : {}),
    synced: count(['synced']),
    fresh: count(['fresh']),
    waiting: count(['needs_password', 'skipped_budget', 'busy']),
    failed: results.length - count(['synced', 'fresh', 'needs_password', 'skipped_budget', 'busy']),
    /** People left out because they signed out or their sign-in ended. */
    signedOut: users.length - signedIn.length,
    results,
  });
}
