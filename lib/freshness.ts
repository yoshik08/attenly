/**
 * When synced data counts as fresh. Shared by the server's sync (lib/sync.ts), which skips
 * the ERP for fresh data, and the app (components/store.tsx), which syncs again once it isn't.
 * Pure: no database, no React.
 */

/** Cloud data younger than this is served as-is; older data triggers a sync (3 min). */
export const FRESH_MS = 180_000;

/**
 * When a snapshot's data was last all read: its sync, or for a sync that couldn't read the
 * attendance, the last sync that did (a partial sync doesn't make stale attendance fresh).
 * A snapshot stored before attendanceSyncedAt existed counts from its sync; null means the
 * attendance was never read for its term.
 */
export function freshAt(snap: { syncedAt: Date | string; attendanceSyncedAt?: Date | string | null }): number {
  const synced = new Date(snap.syncedAt).getTime();
  if (snap.attendanceSyncedAt === undefined) return synced;
  return Math.min(synced, snap.attendanceSyncedAt ? new Date(snap.attendanceSyncedAt).getTime() : 0);
}
