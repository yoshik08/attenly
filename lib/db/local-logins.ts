import { getDb } from './mongo';

/**
 * The one thing kept about signing in without Google: the University ID, and
 * the name the ERP's own profile page gives for it once a Profile screen is
 * opened. No password, no synced data — this is what the privacy page's
 * "Signing in without Google" section discloses, and nothing more.
 *
 * `universityId` is the collection's key: one row per account, `lastSeen`
 * bumped on every sign-in, `name` filled in (or updated) whenever it becomes
 * known. Never joined with `users`, `snapshots` or anything else.
 */
interface LocalLoginDoc {
  universityId: string;
  name?: string;
  firstSeen: Date;
  lastSeen: Date;
}

let indexed = false;

async function collection() {
  const col = (await getDb()).collection<LocalLoginDoc>('localLogins');
  if (!indexed) {
    await col.createIndex({ universityId: 1 }, { unique: true }).catch(() => undefined);
    indexed = true;
  }
  return col;
}

/**
 * Upserts a sign-in without Google: bumps `lastSeen`, sets `firstSeen` once.
 * Never throws — a logging hiccup must never fail the person's actual sign-in.
 */
export async function recordLocalLogin(universityId: string): Promise<void> {
  try {
    const now = new Date();
    await (
      await collection()
    ).updateOne(
      { universityId },
      { $set: { lastSeen: now }, $setOnInsert: { universityId, firstSeen: now } },
      { upsert: true },
    );
  } catch (e) {
    console.error('[local-logins] recordLocalLogin failed', e instanceof Error ? e.message : e);
  }
}

/**
 * Fills in (or updates) the name once a Profile fetch happens to reveal it.
 * A no-op for an empty name. Never throws.
 */
export async function recordLocalName(universityId: string, name: string): Promise<void> {
  if (!name) return;
  try {
    const now = new Date();
    await (
      await collection()
    ).updateOne(
      { universityId },
      { $set: { name, lastSeen: now }, $setOnInsert: { universityId, firstSeen: now } },
      { upsert: true },
    );
  } catch (e) {
    console.error('[local-logins] recordLocalName failed', e instanceof Error ? e.message : e);
  }
}
