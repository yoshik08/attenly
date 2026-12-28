/**
 * Teachers' photos, from the staff pages KL publishes: the Hyderabad campuses' (klh.edu.in) and
 * the Vaddeswaram departments' lists (kluniversity.in). Read about once a week, kept in memory and
 * in MongoDB (`skipwise.staffPhotos`): names as KL prints them and the photos' addresses on its sites.
 *
 * The ERP writes a teacher's name in full, the pages often with initials ("P Krishnanjaneyulu"),
 * so initials match too. A wrong face is worse than none: every word has to be accounted for, and a
 * name that fits two people has no photo. The sites are asked for their pages only: no name is sent.
 */
import { load } from 'cheerio';
import { getDb } from './db/mongo';

/** Newest first: a person on several pages gets the first one's photo. */
const KLH_PAGES = ['bhp-faculty', 'bhp-cse-faculty', 'bhp-ece-faculty', 'bhp-ee-faculty', 'bhp-csit-faculty', 'faculties', 'facultycse', 'facultyece', 'facultyhs', 'facultymba', 'ai-faculty', 'facultyaz', 'facultycsa'];
const DEPARTMENTS = ['CSE', 'ECE', 'EEE', 'ME', 'CE', 'BT', 'ECS', 'CHEMISTRY', 'MATHEMATICS', 'PHYSICS'];
const PAGES = [...KLH_PAGES.map((p) => `https://klh.edu.in/${p}/`), ...DEPARTMENTS.map((d) => `https://www.kluniversity.in/Show-Faculty-List.aspx?id=${d}`)];
const DAY_MS = 24 * 3600_000;
/** When every page fails, the next try waits this long. */
const RETRY_MS = 3600_000;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_CHARS = 5 * 1024 * 1024;

/** STAFF_PHOTOS_URL is one page read instead of KL's: the local stack and the tests serve their own. */
const pages = () => (process.env.STAFF_PHOTOS_URL ? [process.env.STAFF_PHOTOS_URL] : PAGES);

export interface StaffPhoto {
  /** As KL prints it. */
  name: string;
  photo: string;
}

const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'miss', 'prof', 'er', 'smt', 'sri']);

/** Spellings KL mixes for one name: Venkateshwara / Venkateswara, Sreenivas / Srinivas, Latha / Lata. */
const fold = (w: string) => w.replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/([bdgkpst])h/g, '$1').replace(/w/g, 'v').replace(/(.)\1/g, '$1');

/** A name's words, titles left out; a name typed letter by letter ("G U P T A") is one word. */
function wordsOf(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/\b[a-z](?: [a-z]){3,}\b/g, (m) => m.replace(/ /g, ''))
    .split(/[^a-z]+/)
    .filter((w) => w && !TITLES.has(w))
    .map((w) => (w.length > 2 ? fold(w) : w));
}

const isInitial = (w: string) => w.length <= 2;

/** Pairs off every word of both names. Best case: 2 all words in full, 1 with initials; 0 when a word is left over. */
function pairOff(a: string[], b: string[], full: number): 0 | 1 | 2 {
  if (a.length === 0 || b.length === 0) return a.length === 0 && b.length === 0 && full > 0 ? 2 : 0;
  const [w, ...rest] = a;
  let best: 0 | 1 | 2 = 0;
  const consider = (n: 0 | 1 | 2, whole: boolean) => {
    const got = n && !whole ? 1 : n;
    if (got > best) best = got;
  };
  b.forEach((v, i) => {
    const others = b.filter((_, j) => j !== i);
    if (w === v) consider(pairOff(rest, others, full + (w.length >= 4 ? 1 : 0)), !isInitial(w));
    else if (isInitial(w) !== isInitial(v) && (v.startsWith(w) || w.startsWith(v))) consider(pairOff(rest, others, full), false);
    // "RamaKrishna" for "Rama Krishna", either way round.
    if (i + 1 < b.length && !isInitial(v) && !isInitial(b[i + 1]) && w === fold(v + b[i + 1])) consider(pairOff(rest, b.filter((_, j) => j !== i && j !== i + 1), full + 1), true);
    if (rest.length > 0 && !isInitial(w) && !isInitial(rest[0]) && v === fold(w + rest[0])) consider(pairOff(rest.slice(1), others, full + 1), true);
  });
  return best;
}

/** How surely two spellings are one name: 2 in full, 1 with initials, 0 not. A name of one word ("Madhavi") fits too many people. */
export function sameName(a: string, b: string): 0 | 1 | 2 {
  const x = wordsOf(a);
  const y = wordsOf(b);
  return x.length < 2 || y.length < 2 ? 0 : pairOff(x, y, 0);
}

/** The people on one staff page with their photos. Leaves out a stand-in picture that different people share. */
export function parseStaffPhotos(html: string, url: string): StaffPhoto[] {
  const $ = load(html);
  const found: StaffPhoto[] = [];
  const add = (raw: string, src: string | undefined) => {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (wordsOf(name).length < 2 || !src) return;
    try {
      const photo = new URL(src.trim(), url);
      if (photo.protocol === 'https:' || photo.hostname === 'localhost') found.push({ name, photo: photo.href });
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
  const byPhoto = new Map<string, string[]>();
  for (const f of found) byPhoto.set(f.photo, [...(byPhoto.get(f.photo) ?? []), f.name]);
  return found.filter((f) => byPhoto.get(f.photo)!.every((n) => sameName(n, f.name) > 0));
}

/**
 * The one person this teacher can be, or null. A name in full beats one with initials. When several
 * entries fit, they have to be one person listed more than once: on one site, under names that fit each other.
 */
export function findStaffPhoto(name: string, staff: readonly StaffPhoto[]): StaffPhoto | null {
  const fits = staff.map((s) => ({ s, sure: sameName(name, s.name) })).filter((f) => f.sure > 0);
  const best = Math.max(0, ...fits.map((f) => f.sure));
  const top = fits.filter((f) => f.sure === best).map((f) => f.s);
  if (top.length === 0) return null;
  const site = new URL(top[0].photo).hostname;
  return top.every((t) => new URL(t.photo).hostname === site && sameName(t.name, top[0].name) > 0) ? top[0] : null;
}

interface Page {
  url: string;
  staff: StaffPhoto[];
}
interface StaffDoc {
  _id: 'pages';
  pages: Page[];
  readAgainAt: Date;
}
const collection = async () => (await getDb()).collection<StaffDoc>('staffPhotos');

let memory: { pages: Page[]; readAgainAt: number } | null = null;
let inflight: Promise<Page[]> | null = null;

async function readPage(url: string): Promise<Page> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    // kluniversity.in answers 403 to lib/klef.ts's longer User-Agent; this is the usual form for a bot that names itself.
    headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (compatible; Attenly)' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  if (html.length > MAX_CHARS) throw new Error('page too large');
  return { url, staff: parseStaffPhotos(html, url) };
}

function refresh(last: Page[]): Promise<Page[]> {
  inflight ??= (async () => {
    const urls = pages();
    const reads = await Promise.allSettled(urls.map(readPage));
    // A page that fails keeps its last copy.
    const now = reads.flatMap((r, i) => (r.status === 'fulfilled' ? [r.value] : last.filter((p) => p.url === urls[i])));
    const failed = reads.filter((r) => r.status === 'rejected').length;
    if (failed > 0) console.warn(`[staff-photos] ${failed} of ${urls.length} pages failed`);
    memory = { pages: now, readAgainAt: Date.now() + (failed === urls.length ? RETRY_MS : failed > 0 ? DAY_MS : 7 * DAY_MS) };
    if (failed < urls.length) {
      const readAgainAt = new Date(memory.readAgainAt);
      // Without the database the copy in memory still serves this instance.
      await collection()
        .then((c) => c.updateOne({ _id: 'pages' }, { $set: { pages: now, readAgainAt } }, { upsert: true }))
        .catch(() => undefined);
    }
    return now;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

async function allPages(): Promise<Page[]> {
  if (memory && Date.now() < memory.readAgainAt) return memory.pages;
  const doc = await collection()
    .then((c) => c.findOne({ _id: 'pages' }))
    .catch(() => null);
  if (doc && Date.now() < doc.readAgainAt.getTime()) {
    memory = { pages: doc.pages, readAgainAt: doc.readAgainAt.getTime() };
    return doc.pages;
  }
  return refresh(doc?.pages ?? memory?.pages ?? []);
}

/** KL's photo of a teacher; null when no one there is surely them; undefined when none of the pages could be read. */
export async function staffPhoto(name: string): Promise<StaffPhoto | null | undefined> {
  const all = await allPages();
  return all.length === 0 ? undefined : findStaffPhoto(name, all.flatMap((p) => p.staff));
}
