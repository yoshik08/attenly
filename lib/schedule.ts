/**
 * Which syncs run on their own on this deployment, fixed when it is built (next.config.ts reads
 * OPEN_TAB_SYNC and HOURLY_SYNC). Off unless they are "on", so they can be turned off again if they
 * use too much of Vercel's free CPU allowance.
 */

/** Coming back to an open tab syncs again when its data is five minutes old (FRESH_MS). Off: only once, on opening the site. */
export const OPEN_TAB_SYNC: boolean = process.env.ATTENLY_OPEN_TAB_SYNC === 'on';

/** Everyone signed in is synced once a day, by the Worker in workers/cron (hourly at first, hence the setting's name). */
export const DAILY_SYNC: boolean = process.env.ATTENLY_HOURLY_SYNC === 'on';

/** Whether a tab someone came back to syncs again now: its data is old, and the last try (which may have failed) isn't recent. */
export function resyncDue(p: { ageMs: number; sinceTryMs: number; freshMs: number }): boolean {
  return p.ageMs >= p.freshMs && p.sinceTryMs >= p.freshMs;
}
