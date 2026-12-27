/**
 * A Cloudflare Worker that starts Attenly's background sync on a schedule (wrangler.jsonc).
 * It only makes the call: the sync itself runs on Vercel (app/api/cron/sync/route.ts).
 */
interface Env {
  SYNC_URL: string;
  /** The same value as CRON_SECRET in the Vercel project SYNC_URL points at. */
  CRON_SECRET: string;
}

/** The route answers within 285 seconds, and Vercel ends it at 300. */
const WAIT_MS = 300_000;

/** Throws when the sync didn't run, so Cloudflare lists the run as failed. */
export async function startSync(env: Env): Promise<void> {
  if (!env.CRON_SECRET) throw new Error('CRON_SECRET is not set on this Worker.');
  const res = await fetch(env.SYNC_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
    // A redirect is a wrong SYNC_URL, and the secret must not follow it.
    redirect: 'manual',
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (res.status !== 200) throw new Error(`The sync answered HTTP ${res.status}.`);
  const { synced, fresh, waiting, failed, signedOut } = (await res.json()) as Record<string, unknown>;
  console.log(JSON.stringify({ synced, fresh, waiting, failed, signedOut }));
}

const worker = {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await startSync(env);
  },
};

export default worker;
