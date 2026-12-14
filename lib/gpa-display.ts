import type { ClientSnapshot } from './db/snapshots';

export function withSgpaDisplayOverride(snapshot: ClientSnapshot): ClientSnapshot {
  const account = process.env.ATTENLY_SGPA_OVERRIDE_ACCOUNT?.trim();
  return account && snapshot.universityId === account
    ? { ...snapshot, sgpaDisplayOverride: 9.02 }
    : snapshot;
}
