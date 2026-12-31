/**
 * A Cloudflare Worker that starts Attenly's background sync on a schedule (wrangler.jsonc).
 * It only makes the call: the sync itself runs on Render (app/api/cron/sync/route.ts).
 */
interface Env {
  SYNC_URL: string;
  /** The same value as CRON_SECRET on the deployment SYNC_URL points at. */
  CRON_SECRET: string;
}

/** The route answers within 285 seconds; a sleeping free Render service takes about a minute to wake first. */
const WAIT_MS = 400_000;
/** How long a service that was still waking gets before the second and last try. */
const RETRY_MS = 75_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Counts = Record<string, unknown>;

/** One call: the run's counts, or why there are none and whether the service may only have been waking. */
async function callSync(env: Env): Promise<{ counts: Counts } | { error: string; waking: boolean }> {
  const res = await fetch(env.SYNC_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
    // A redirect is a wrong SYNC_URL, and the secret must not follow it.
    redirect: 'manual',
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (res.status !== 200) return { error: `The sync answered HTTP ${res.status}.`, waking: res.status >= 502 && res.status <= 504 };
  const counts = (await res.json().catch(() => null)) as Counts | null;
  // A page instead of the counts: Render's own "waking up" screen.
  if (counts?.ok !== true) return { error: 'The sync did not answer with its counts.', waking: true };
  return { counts };
}

/** Throws when the sync didn't run, so Cloudflare lists the run as failed. */
export async function startSync(env: Env, wait: (ms: number) => Promise<void> = sleep): Promise<void> {
  if (!env.CRON_SECRET) throw new Error('CRON_SECRET is not set on this Worker.');
  let run = await callSync(env);
  if ('error' in run && run.waking) {
    await wait(RETRY_MS);
    run = await callSync(env);
  }
  if ('error' in run) throw new Error(run.error);
  const { synced, fresh, waiting, failed, signedOut } = run.counts;
  console.log(JSON.stringify({ synced, fresh, waiting, failed, signedOut }));
}

const worker = {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await startSync(env);
  },
};

export default worker;
