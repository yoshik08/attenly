/**
 * Which syncs run on their own on this deployment, fixed when it is built (next.config.ts reads
 * OPEN_TAB_SYNC and HOURLY_SYNC). On for Render (render.yaml), off on Vercel, whose free CPU
 * allowance they used up.
 */

/** An open tab syncs again whenever its data is three minutes old. Off: only once, on opening the site. */
export const OPEN_TAB_SYNC: boolean = process.env.ATTENLY_OPEN_TAB_SYNC === 'on';

/** Everyone signed in is synced every hour in the daytime, by the Worker in workers/cron. */
export const HOURLY_SYNC: boolean = process.env.ATTENLY_HOURLY_SYNC === 'on';

/** Whether an open tab syncs again now: its data is old, and the last try (which may have failed) isn't recent. */
export function resyncDue(p: { ageMs: number; sinceTryMs: number; freshMs: number }): boolean {
  return p.ageMs >= p.freshMs && p.sinceTryMs >= p.freshMs;
}
