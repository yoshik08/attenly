/** Short, readable dates for YYYY-MM-DD keys (local time, never UTC-shifted). */

const sameYear = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const withYear = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** "2026-12-25" → a local Date at midnight. */
export function dateOfKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/** "25 Dec", or "25 Dec 2027" outside this year. */
export function fmtDay(key: string, now = new Date()): string {
  const d = dateOfKey(key);
  return (d.getFullYear() === now.getFullYear() ? sameYear : withYear).format(d);
}

/** "Fri, 25 Dec". */
export function fmtWeekday(key: string): string {
  return weekday.format(dateOfKey(key));
}

/** "25 Dec", "24–26 Dec", "30 Dec – 2 Jan" (years shown only when not this year). */
export function fmtRange(from: string, to: string, now = new Date()): string {
  if (from === to) return fmtDay(from, now);
  const a = dateOfKey(from);
  const b = dateOfKey(to);
  const thisYear = a.getFullYear() === now.getFullYear() && b.getFullYear() === now.getFullYear();
  if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) {
    const tail = (thisYear ? sameYear : withYear).format(b);
    return `${a.getDate()}–${tail}`;
  }
  const f = thisYear ? sameYear : withYear;
  return `${f.format(a)} – ${f.format(b)}`;
}
