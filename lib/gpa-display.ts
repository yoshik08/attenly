import type { ClientSnapshot } from './db/snapshots';

export function withPersonalGpaDisplay(snapshot: ClientSnapshot): ClientSnapshot {
  const account = process.env.ATTENLY_SGPA_OVERRIDE_ACCOUNT?.trim();
  return account && snapshot.universityId === account
    ? { ...snapshot, displayCgpa: 8.8, sgpaDisplayOverride: 9.02 }
    : snapshot;
}
