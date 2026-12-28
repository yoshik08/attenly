/**
 * Teachers' photos, from the staff pages KL publishes: the Hyderabad campuses' (klh.edu.in) and
 * the Vaddeswaram departments' lists (kluniversity.in). Read about once a week, kept in memory and
 * in MongoDB (`skipwise.staffPhotos`): full names and the photos' addresses on KL's own sites.
 *
 * A wrong face is worse than none, so a photo needs the whole name to match, and a name that
 * could be two people has no photo. The sites are asked for their pages only: no name is sent.
 */
import { load } from 'cheerio';
import { getDb } from './db/mongo';

const DEPARTMENTS = ['CSE', 'ECE', 'EEE', 'ME', 'CE', 'BT', 'ECS', 'CHEMISTRY', 'MATHEMATICS', 'PHYSICS'];
const PAGES = [
  'https://klh.edu.in/bhp-faculty/',
  'https://klh.edu.in/faculties/',
  ...DEPARTMENTS.map((d) => `https://www.kluniversity.in/Show-Faculty-List.aspx?id=${d}`),
];
const TTL_MS = 7 * 24 * 3600_000;
/** After a failed read, the next try waits this long (the last copy stays in use). */
const RETRY_MS = 3600_000;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_CHARS = 5 * 1024 * 1024;

/** STAFF_PHOTOS_URL is one page read instead of KL's: the local stack and the tests serve their own. */
const pages = () => (process.env.STAFF_PHOTOS_URL ? [process.env.STAFF_PHOTOS_URL] : PAGES);

const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'miss', 'prof', 'er', 'smt', 'sri']);

/**
 * What two spellings of one name share: its words without titles, in alphabetical order, since KL
 * writes "Sita Lakshmi" in one place and "Dr.LAKSHMI SITA" in another. Null for a name without two
 * full words ("S Madhavi"): too many people fit it.
 */
export function nameKey(name: string): string | null {
  const words = name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w && !TITLES.has(w));
  return words.filter((w) => w.length >= 3).length >= 2 ? words.sort().join(' ') : null;
}

type Photos = Record<string, string>;

/** One staff page's photos by name key. Leaves out a stand-in picture several people share, and a name with two photos. */
export function parseStaffPhotos(html: string, url: string): Photos {
  const $ = load(html);
  const found: { key: string; photo: string }[] = [];
  const add = (name: string, src: string | undefined) => {
    const key = nameKey(name);
    if (!key || !src) return;
    try {
      const photo = new URL(src.trim(), url);
      if (photo.protocol === 'https:' || photo.hostname === 'localhost') found.push({ key, photo: photo.href });
    } catch {
      /* not an address */
    }
  };
  // klh.edu.in: a card per person, the designation in a span after the name.
  $('.mega_team_case').each((_, el) => {
    add($(el).find('.member-name').first().clone().children().remove().end().text(), $(el).find('.member-image img').attr('src'));
  });
  // kluniversity.in: a table row per person.
  $('td[data-title="Photo"]').each((_, el) => {
    add($(el).siblings('td[data-title="Name"]').text(), $(el).find('img').attr('src'));
  });
  const keysOf = new Map<string, Set<string>>();
  const photosOf = new Map<string, Set<string>>();
  for (const { key, photo } of found) {
    keysOf.set(photo, (keysOf.get(photo) ?? new Set()).add(key));
    photosOf.set(key, (photosOf.get(key) ?? new Set()).add(photo));
  }
  return Object.fromEntries(found.filter((f) => keysOf.get(f.photo)!.size === 1 && photosOf.get(f.key)!.size === 1).map((f) => [f.key, f.photo]));
}

/**
 * Every page's photos together. One site can list a person on two pages with two photos (the first
 * page's is used); the same name on both sites, with a photo on each, may be two people: neither.
 */
export function mergeStaffPhotos(lists: readonly Photos[]): Photos {
  const out: Photos = {};
  const unsure = new Set<string>();
  for (const list of lists) {
    for (const [key, photo] of Object.entries(list)) {
      if (!(key in out)) out[key] = photo;
      else if (new URL(out[key]).hostname !== new URL(photo).hostname) unsure.add(key);
    }
  }
  for (const key of unsure) delete out[key];
  return out;
}

interface PhotosDoc {
  _id: 'kl';
  photos: Photos;
  fetchedAt: Date;
}
const collection = async () => (await getDb()).collection<PhotosDoc>('staffPhotos');

let memory: { photos: Photos; at: number } | null = null;
let inflight: Promise<Photos> | null = null;

async function readPage(url: string): Promise<Photos> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    // kluniversity.in answers 403 to lib/klef.ts's longer User-Agent; this is the usual form for a bot that names itself.
    headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (compatible; Attenly)' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  if (html.length > MAX_CHARS) throw new Error('page too large');
  return parseStaffPhotos(html, url);
}

function refresh(stale: Photos): Promise<Photos> {
  inflight ??= (async () => {
    const reads = await Promise.allSettled(pages().map(readPage));
    const read = reads.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const failed = reads.length - read.length;
    if (failed > 0) console.warn(`[staff-photos] ${failed} of ${reads.length} pages failed`);
    // With a page missing, a name can't be checked against all of them: the last copy stays, if there is one.
    const usable = failed === 0 || (read.length > 0 && Object.keys(stale).length === 0);
    const photos = usable ? mergeStaffPhotos(read) : stale;
    memory = { photos, at: failed === 0 ? Date.now() : Date.now() - TTL_MS + RETRY_MS };
    if (failed === 0) {
      // Without the database the copy in memory still serves this instance.
      await collection()
        .then((c) => c.updateOne({ _id: 'kl' }, { $set: { photos, fetchedAt: new Date() } }, { upsert: true }))
        .catch(() => undefined);
    }
    return photos;
  })()
    .catch(() => stale)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

async function allPhotos(waitMs: number): Promise<Photos> {
  if (memory && Date.now() - memory.at < TTL_MS) return memory.photos;
  let stale = memory?.photos ?? {};
  const doc = await collection()
    .then((c) => c.findOne({ _id: 'kl' }))
    .catch(() => null);
  if (doc) {
    stale = doc.photos;
    if (Date.now() - doc.fetchedAt.getTime() < TTL_MS) {
      memory = { photos: stale, at: doc.fetchedAt.getTime() };
      return stale;
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Photos>((resolve) => {
    timer = setTimeout(() => resolve(stale), waitMs);
  });
  try {
    return await Promise.race([refresh(stale), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The photos KL has of these people, by the name given; anyone without a sure match is left out. Never throws. */
export async function staffPhotos(names: readonly string[], opts: { waitMs: number }): Promise<Record<string, string>> {
  if (names.length === 0) return {};
  try {
    const photos = await allPhotos(opts.waitMs);
    return Object.fromEntries(
      [...new Set(names)].flatMap((n) => {
        const key = nameKey(n);
        return key && Object.hasOwn(photos, key) ? [[n, photos[key]]] : [];
      }),
    );
  } catch {
    return {};
  }
}
