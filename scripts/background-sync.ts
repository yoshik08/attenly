/**
 * The background sync as a plain Node job, so it uses none of Vercel's CPU allowance:
 *
 *   npx tsx scripts/background-sync.ts [--check-keys]
 *
 * Run by .github/workflows/erp-sync.yml. Needs MONGODB_URI and SESSION_SECRET, with the same
 * values as on Vercel. --check-keys first asks both deployments for their password key's
 * fingerprint, and stops before touching anything if this job's key is not theirs.
 *
 * The log is public (the repository is), so only counts are printed: everything the sync code
 * logs is dropped, and an error is named without its message, which can hold a host or an ID.
 */
import { MongoClient } from 'mongodb';
import { backgroundSync } from '../lib/background-sync';
import { passwordKeyFingerprint } from '../lib/db/password-seal';

const MINUTE = 60_000;
const SITES = (process.env.HEALTH_URLS ?? 'https://yoshik.xyz/attenly/api/health,https://attenly-kl.vercel.app/api/health').split(',');

const say = console.log.bind(console);
console.log = console.info = console.warn = console.error = () => undefined;

/** A deployment's key fingerprint, or null when it doesn't answer (paused, or down). */
async function keyOf(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    const { passwordKey } = (await res.json()) as { passwordKey?: unknown };
    return typeof passwordKey === 'string' ? passwordKey : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  for (const name of ['MONGODB_URI', 'SESSION_SECRET']) {
    if (!process.env[name]?.trim()) {
      say(`::error::${name} is not set. Add it to the repository's Actions secrets, with the value Vercel has.`);
      process.exitCode = 1;
      return;
    }
  }

  const own = passwordKeyFingerprint();
  if (process.argv.includes('--check-keys')) {
    for (const url of SITES) {
      const theirs = await keyOf(url);
      say(`Password key of ${new URL(url).host}: ${theirs === null ? 'no answer' : theirs === own ? 'the same' : 'different'}`);
      if (theirs !== null && theirs !== own) {
        say(`::error::SESSION_SECRET here differs from ${new URL(url).host}'s. Nothing was synced. Give all of them one value.`);
        process.exitCode = 1;
        return;
      }
    }
  }

  const { results, ...counts } = await backgroundSync({ budgetMs: 15 * MINUTE, hardStopMs: 20 * MINUTE });
  const codes: Record<string, number> = {};
  for (const { code } of results) codes[code] = (codes[code] ?? 0) + 1;
  say(JSON.stringify({ ...counts, codes }));
  if (counts.failed > 0 && counts.synced + counts.fresh === 0) {
    say('::error::No account could be synced.');
    process.exitCode = 1;
  }
}

main()
  .catch((e: unknown) => {
    say(`::error::The background sync stopped: ${e instanceof Error ? e.name : 'unknown error'}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    const shared = globalThis as { __attenlyMongo?: Promise<MongoClient> };
    await shared.__attenlyMongo?.then((client) => client.close()).catch(() => undefined);
    // Timers of the sync code would otherwise keep the job open.
    process.exit();
  });
