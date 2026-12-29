import { createHash, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { backgroundSync } from '@/lib/background-sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST /api/cron/sync — the background sync (lib/background-sync.ts), run on Vercel.
 * The hourly one runs in GitHub Actions instead (scripts/background-sync.ts), to stay
 * inside Vercel's CPU allowance; this is what the Cloudflare Worker in workers/cron calls.
 *
 * Auth: a GitHub Actions OIDC token (audience "attenly-cron", repository
 * yoshik08/attenly), or CRON_SECRET (the Worker, and manual runs). Calls with
 * CRON_SECRET sync nothing unless HOURLY_SYNC is "on".
 *
 * The response can be printed in a public Actions log, so account ids are masked.
 */
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const OIDC_AUDIENCE = 'attenly-cron';
const OIDC_REPO = 'yoshik08/attenly';
const JWKS = createRemoteJWKSet(new URL(`${OIDC_ISSUER}/.well-known/jwks`));

/** Stop starting new syncs after this, so the function finishes inside maxDuration. */
const BUDGET_MS = 230_000;
/** Every sync stops waiting on the ERP by this long after the job started. */
const HARD_STOP_MS = 285_000;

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

export async function POST(req: Request) {
  const from = await caller(req);
  if (!from) {
    return Response.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  // The hourly sync on Vercel is off until HOURLY_SYNC is "on". Answered as a run with nothing to do, before
  // the database is touched, so the Worker's calls cost next to nothing and don't count as failed.
  if (from === 'secret' && process.env.HOURLY_SYNC !== 'on') {
    return Response.json({ ok: true, paused: true, synced: 0, fresh: 0, waiting: 0, failed: 0, signedOut: 0, results: [] });
  }

  try {
    return Response.json({ ok: true, ...(await backgroundSync({ budgetMs: BUDGET_MS, hardStopMs: HARD_STOP_MS })) });
  } catch (e) {
    console.error('[api/cron/sync]', e instanceof Error ? e.message : e);
    return Response.json({ ok: false, error: 'Database unavailable.' }, { status: 503 });
  }
}
