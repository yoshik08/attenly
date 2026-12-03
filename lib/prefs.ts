/**
 * Per-user preferences that are not tied to one ERP account and travel with the Google
 * user (MongoDB `skipwise.users`), or with this browser when signed in without Google:
 *
 *   holidays     days without classes (a festival, a declared holiday, exam leave). Forecast,
 *                Up next, Plan the day, History and the timetable all leave them out.
 *   roomChanges  a course moved to another room for a while. The timetable, Up next, Plan
 *                the day and a course's "Next class" show the new room on those dates.
 *
 * Pure and dependency-free: the browser and the server validate with the same code.
 */
import type { ComponentKey } from './math';

export interface Holiday {
  id: string;
  /** First day off, YYYY-MM-DD. */
  from: string;
  /** Last day off (inclusive), YYYY-MM-DD; the same as `from` for a single day. */
  to: string;
  /** "Diwali", "Sankranti"; may be empty. */
  name: string;
}

export interface RoomChange {
  id: string;
  /** Course code, e.g. 25CS2205E. */
  code: string;
  /** Only this class type moves; null moves every class of the course. */
  type: ComponentKey | null;
  /** The room it moved to. */
  room: string;
  from: string;
  /** Inclusive. */
  to: string;
}

export const MAX_HOLIDAYS = 120;
export const MAX_ROOM_CHANGES = 60;
/** The longest single entry: a semester break, not a whole year. */
export const MAX_SPAN_DAYS = 120;
export const NAME_MAX = 40;
export const ROOM_MAX = 24;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[A-Za-z0-9-]{2,24}$/;
const ID = /^[A-Za-z0-9_-]{1,24}$/;
const TYPES = new Set<ComponentKey>(['L', 'T', 'P', 'S']);

/** A real calendar day ("2026-02-30" is not). */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Whole days from `a` to `b` (both YYYY-MM-DD); negative when b is earlier. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** A local date as YYYY-MM-DD. */
export function dayOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Collapses whitespace and strips control and markup characters a name or room never needs. */
function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** A short random id for a new entry. */
export function newId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function cleanRange(from: unknown, to: unknown): { from: string; to: string } | null {
  if (!isDay(from)) return null;
  const end = to == null || to === '' ? from : to;
  if (!isDay(end)) return null;
  const span = daysBetween(from, end);
  if (span < 0 || span > MAX_SPAN_DAYS) return null;
  return { from, to: end };
}

/**
 * Holidays as stored: valid entries only, oldest first, duplicates (same dates and name)
 * dropped, at most MAX_HOLIDAYS. Anything unreadable is left out, never thrown.
 */
export function cleanHolidays(input: unknown): Holiday[] {
  if (!Array.isArray(input)) return [];
  const out: Holiday[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const h = raw as Record<string, unknown>;
    const range = cleanRange(h.from, h.to);
    if (!range) continue;
    const name = cleanText(h.name, NAME_MAX);
    const dupe = `${range.from}|${range.to}|${name.toLowerCase()}`;
    if (seen.has(dupe)) continue;
    seen.add(dupe);
    const id = typeof h.id === 'string' && ID.test(h.id) ? h.id : newId();
    out.push({ id, ...range, name });
  }
  out.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return out.slice(-MAX_HOLIDAYS);
}

/** Room changes as stored: valid entries only, by start date, at most MAX_ROOM_CHANGES. */
export function cleanRoomChanges(input: unknown): RoomChange[] {
  if (!Array.isArray(input)) return [];
  const out: RoomChange[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const range = cleanRange(r.from, r.to);
    if (!range) continue;
    if (typeof r.code !== 'string' || !CODE.test(r.code.trim())) continue;
    const room = cleanText(r.room, ROOM_MAX);
    if (!room) continue;
    const type = typeof r.type === 'string' && TYPES.has(r.type as ComponentKey) ? (r.type as ComponentKey) : null;
    const id = typeof r.id === 'string' && ID.test(r.id) ? r.id : newId();
    out.push({ id, code: r.code.trim().toUpperCase(), type, room, ...range });
  }
  out.sort((a, b) => a.from.localeCompare(b.from) || a.code.localeCompare(b.code));
  return out.slice(-MAX_ROOM_CHANGES);
}

/** The holiday covering `day` (YYYY-MM-DD), if any. */
export function holidayOn(holidays: readonly Holiday[] | null | undefined, day: string): Holiday | null {
  if (!holidays) return null;
  for (const h of holidays) if (h.from <= day && day <= h.to) return h;
  return null;
}

/** How many days a holiday covers, both ends included. */
export function holidayDays(h: Holiday): number {
  return daysBetween(h.from, h.to) + 1;
}

/**
 * The room a class meets in on `day`: the newest room change for its course (and type)
 * that covers the day, else the timetable's own room. `moved` says a change applied.
 */
export function roomOn(
  changes: readonly RoomChange[] | null | undefined,
  day: string,
  code: string,
  type: ComponentKey | null,
  room: string,
): { room: string; moved: boolean } {
  let hit: RoomChange | null = null;
  for (const c of changes ?? []) {
    if (c.code !== code.toUpperCase() || c.from > day || day > c.to) continue;
    if (c.type && c.type !== type) continue;
    // The narrower one wins (a type over the whole course), then the newer start.
    if (!hit || (c.type && !hit.type) || ((!!c.type === !!hit.type) && c.from >= hit.from)) hit = c;
  }
  return hit ? { room: hit.room, moved: true } : { room, moved: false };
}

/** Entries that still matter: ending today or later. */
export function current<T extends { to: string }>(list: readonly T[], today: string): T[] {
  return list.filter((x) => x.to >= today);
}
