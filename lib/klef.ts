/**
 * Reads the trimester programme structures (lib/program.ts) from KL's batch sites and
 * keeps them: in memory for this server instance, and in MongoDB (`skipwise.programs`)
 * for every instance, refreshed once a day. A site that is down or changed leaves the last
 * good copy in use; with none, the course codes alone still say "trimester student".
 *
 * The sites are public pages (no login, nothing about any student is sent): only the
 * batch's own address is requested, e.g. https://y25btech.klef.in/.
 */
import { getDb } from './db/mongo';
import { findCourseCredits, saveCourseCredits } from './db/course-credits';
import { courseBatch, detectProgram, parseProgramPage, pblBatch, structureCredits, termRank, type ProgramInfo, type ProgramMap } from './program';

/** PBL (trimester) batches began with Y25; each has a site at y<batch>btech.klef.in. */
const FIRST_PBL_BATCH = 25;
/** A copy younger than this is used as it is. */
export const PROGRAM_TTL_MS = 24 * 3600_000;
/** After a failed read, the next try waits this long (the last copy stays in use). */
const RETRY_MS = 3600_000;
const FETCH_TIMEOUT_MS = 25_000;
/** The pages are about 10–15 MB of inline curriculum; anything far larger is not one of them. */
const MAX_BYTES = 60 * 1024 * 1024;

/**
 * The programme-structure page of a batch ("25"), or null for a batch that has none.
 * PROGRAM_SITE_URL (with "{batch}" in it) points every batch elsewhere: the local stack
 * and the tests serve a small copy.
 */
export function programUrl(batch: string): string | null {
  if (!/^\d{2}$/.test(batch)) return null;
  const override = process.env.PROGRAM_SITE_URL;
  if (override) return override.replace('{batch}', batch);
  return Number(batch) >= FIRST_PBL_BATCH ? `https://y${batch}btech.klef.in/` : null;
}

interface ProgramDoc {
  _id: string;
  map: ProgramMap | null;
  fetchedAt: Date;
}

const memory = new Map<string, { map: ProgramMap | null; at: number }>();
const inflight = new Map<string, Promise<ProgramMap | null>>();

async function collection() {
  return (await getDb()).collection<ProgramDoc>('programs');
}

async function fromDb(batch: string): Promise<ProgramDoc | null> {
  try {
    return await (await collection()).findOne({ _id: batch });
  } catch {
    return null;
  }
}

async function toDb(batch: string, map: ProgramMap): Promise<void> {
  try {
    await (await collection()).updateOne({ _id: batch }, { $set: { map, fetchedAt: new Date(map.fetchedAt) } }, { upsert: true });
  } catch {
    // The copy in memory still serves this instance.
  }
}

async function download(batch: string, url: string): Promise<ProgramMap | null> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { Accept: 'text/html', 'User-Agent': 'Attenly (KL University attendance companion)' },
    cache: 'no-store',
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const size = Number(res.headers.get('content-length') ?? 0);
  if (size > MAX_BYTES) throw new Error(`page of ${size} bytes`);
  const html = await res.text();
  if (html.length > MAX_BYTES) throw new Error('page too large');
  return parseProgramPage(html, batch, url);
}

function refresh(batch: string, url: string, stale: ProgramMap | null): Promise<ProgramMap | null> {
  const running = inflight.get(batch);
  if (running) return running;
  const p = download(batch, url)
    .then(async (map) => {
      if (!map) throw new Error('no programme data on the page');
      memory.set(batch, { map, at: Date.now() });
      // Credits go into their own collection too, where a sync's lookup never expires (lib/db/course-credits.ts).
      await Promise.all([toDb(batch, map), saveCourseCredits(batch, url, map.credits ?? {}, new Date(map.fetchedAt))]);
      return map;
    })
    .catch((e: unknown) => {
      console.warn(`[klef] y${batch}btech: ${e instanceof Error ? e.message : e}; keeping ${stale ? 'the last copy' : 'none'}`);
      memory.set(batch, { map: stale, at: Date.now() - PROGRAM_TTL_MS + RETRY_MS });
      return stale;
    })
    .finally(() => inflight.delete(batch));
  inflight.set(batch, p);
  return p;
}

/** A copy stored before credits were read is read again once, whatever its age, so they get saved. */
const withCredits = (map: ProgramMap) => map.credits !== undefined;

/**
 * One batch's structure. `waitMs` caps how long a read of the site may hold the caller:
 * past it the last copy (or null) comes back while the read carries on. Without it the
 * caller waits for the read. Never throws.
 */
export async function programMap(batch: string, opts: { waitMs?: number } = {}): Promise<ProgramMap | null> {
  const url = programUrl(batch);
  if (!url) return null;
  const now = Date.now();
  const mem = memory.get(batch);
  // Memory holds a fresh read (credits and all) or, after a failed one, the copy to use until the retry.
  if (mem && now - mem.at < PROGRAM_TTL_MS) return mem.map;
  let stale = mem?.map ?? null;
  const doc = await fromDb(batch);
  if (doc?.map) {
    const at = new Date(doc.fetchedAt).getTime();
    if (now - at < PROGRAM_TTL_MS && withCredits(doc.map)) {
      memory.set(batch, { map: doc.map, at });
      return doc.map;
    }
    stale = doc.map;
  }
  const read = refresh(batch, url, stale);
  if (opts.waitMs == null) return read;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<ProgramMap | null>((resolve) => {
    timer = setTimeout(() => resolve(stale), Math.max(0, opts.waitMs!));
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A term's programme from its course codes (null: not a trimester student). Never throws. */
export async function programOf(codes: readonly string[], opts: { waitMs?: number } = {}): Promise<ProgramInfo | null> {
  const batch = pblBatch(codes);
  if (!batch) return null;
  const map = await programMap(batch, opts);
  return detectProgram(codes, { [batch]: map });
}

/** For full-sync's term choice: how far along the programme a term's codes are. */
export function programRanker(opts: { waitMs?: number } = {}): (codes: string[]) => Promise<number | null> {
  return async (codes) => {
    const p = await programOf(codes, opts);
    return p?.term ? termRank(p.term) : null;
  };
}

/**
 * For full-sync's CGPA: the credits the batch sites give these course codes (a failed
 * course's, which the ERP's grade list prints as 0). First from the saved credits
 * (lib/db/course-credits.ts: one query, nothing to download); only a code never saved is
 * looked for in its batch's structure (memory, the stored copy, then the site, within
 * `waitMs`). Codes no site lists are left out. Never throws.
 */
export function creditsReader(opts: { waitMs?: number } = {}): (codes: string[]) => Promise<Record<string, number>> {
  return async (codes) => {
    const wanted = [...new Set(codes.map((c) => c.trim().toUpperCase()).filter((c) => courseBatch(c) != null))];
    if (wanted.length === 0) return {};
    const saved = await findCourseCredits(wanted);
    const missing = wanted.filter((c) => !(c in saved));
    const batches = [...new Set(missing.map(courseBatch).filter((b): b is string => b != null && programUrl(b) != null))];
    if (batches.length === 0) return saved;
    const maps = Object.fromEntries(await Promise.all(batches.map(async (b) => [b, await programMap(b, opts)] as const)));
    return { ...structureCredits(missing, maps), ...saved };
  };
}

/** Forgets every copy this instance holds (tests). */
export function forgetPrograms(): void {
  memory.clear();
  inflight.clear();
}
