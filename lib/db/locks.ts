import { randomUUID } from 'crypto';
import { MongoServerError } from 'mongodb';
import { getDb } from './mongo';

interface LockDoc {
  _id: string;
  until: Date;
  owner: string;
}

/**
 * Run `fn` while holding a short-lived lock. Another live holder means
 * `{ acquired: false }`; an expired lock (a crashed run) is taken over. Only
 * the owner releases, so a run that outlived its lock can't free a newer one.
 */
export async function withLock<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  const col = (await getDb()).collection<LockDoc>('locks');
  const owner = randomUUID();
  const now = new Date();
  try {
    await col.updateOne(
      { _id: key, until: { $lt: now } },
      { $set: { until: new Date(now.getTime() + ttlMs), owner } },
      { upsert: true },
    );
  } catch (e) {
    // The upsert collided with a live lock's _id.
    if (e instanceof MongoServerError && e.code === 11000) return { acquired: false };
    throw e;
  }
  try {
    return { acquired: true, value: await fn() };
  } finally {
    await col.deleteOne({ _id: key, owner }).catch(() => undefined);
  }
}

/**
 * Wait until nobody holds `key` (released, or expired after a crash), or until `until`
 * (epoch ms) passes. Answers whether it came free. Polls; locks here are held for seconds
 * to minutes, so a check every two seconds costs nothing.
 */
export async function waitForLock(key: string, until: number, everyMs = 2_000): Promise<boolean> {
  const col = (await getDb()).collection<LockDoc>('locks');
  for (;;) {
    const held = await col.findOne({ _id: key, until: { $gte: new Date() } });
    if (!held) return true;
    if (Date.now() + everyMs > until) return false;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
