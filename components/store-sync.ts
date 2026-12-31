'use client';

/**
 * Sync orchestration for the store: one sync of the shown account at a time, the one sync
 * when the app is opened, Sync now, and Force sync's long wait.
 *
 * The rules this keeps (each is relied on elsewhere):
 * - At most one sync runs per tab. Sync now while the opening sync runs shows that one and
 *   pulls again afterwards only if it was for a different term; it never asks twice.
 * - Opening the app syncs once at most, and only when the data is older than `freshMs` (the
 *   server re-checks freshness); without Google, tabs of one browser share a claim so only one
 *   of them pulls. An open tab syncs again on a timer only where OPEN_TAB_SYNC is on (lib/schedule.ts).
 * - A result that arrives after the account was switched is not shown for the new one.
 */
import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { api } from '@/lib/api';
import type { ClientSnapshot } from '@/lib/db/snapshots';
import { keepFailed, olderSnapshot } from '@/lib/local-snapshot';
import { hintIsRunning } from '@/lib/program';
import { OPEN_TAB_SYNC, resyncDue } from '@/lib/schedule';
import { isLocalSignIn, LOCAL_KEY, localAccountView, localPost, patchLocalAccountOf, readLocalAccount } from './local';
import { cacheSnapshot, freshAt } from './store-persistence';
import type { StoreState, SyncMode, SyncState } from './store-types';

/** When a tab of this browser last started a sync of its own, so two open tabs don't both pull. */
const LOCAL_AUTO_CLAIM = 'attenly:local:auto';

export const IDLE_SYNC: SyncState = { running: false, mode: null, code: null, message: null, at: null };

/** How long Force sync waits for the ERP at most (the server's PATIENT_BUDGET_MS, for the words on screen). */
export const PATIENT_WAIT_MS = 280_000;

/**
 * The term the shown account syncs ('""' for automatic): the browser's own copy without
 * Google, the account's pick otherwise. Two syncs for the same term need not both run.
 */
export function termOf(s: Pick<StoreState, 'local' | 'accounts' | 'active'>): string {
  // The account is part of it: two accounts both on automatic are still two different syncs.
  if (s.local) return JSON.stringify([s.active, readLocalAccount()?.term ?? '']);
  return JSON.stringify([s.active, s.accounts.find((a) => a.universityId === s.active)?.term ?? '']);
}

interface Deps {
  state: StoreState;
  stateRef: MutableRefObject<StoreState>;
  setState: Dispatch<SetStateAction<StoreState>>;
  /** Loads the store from the server (or this browser): called when another tab signed out. */
  load: (account?: string | null) => Promise<void>;
}

export function useSyncEngine({ state, stateRef, setState, load }: Deps) {
  const syncing = useRef(false);
  /** The running sync, and whether the person can see it (false for a quiet one on opening). */
  const inflight = useRef<{ done: Promise<string | null>; term: string } | null>(null);
  /** The Force sync in progress: `abort` stops waiting for it. */
  const persisting = useRef<{ stop: boolean; abort: AbortController; wake: () => void } | null>(null);
  const shown = useRef(false);
  /** What the last sync said when it ended, readable as soon as it ends (state renders later). */
  const lastSyncMessage = useRef<string | null>(null);
  /** A sync's end, as the state shows it; its message is kept for setTerm's answer too. */
  const ended = useCallback((mode: SyncMode, code: string, message: string | null): SyncState => {
    lastSyncMessage.current = message;
    return { running: false, mode, code, message, at: Date.now() };
  }, []);

  /**
   * A sync for the account signed in without Google: the server opens the sealed login,
   * pulls from the ERP and keeps nothing; this browser keeps the result, carrying over
   * whatever failed this time from its own last copy.
   */
  const runLocalSync = useCallback(
    async (mode: SyncMode, quiet: () => boolean, signal?: AbortSignal): Promise<string | null> => {
      const loc = readLocalAccount();
      if (!loc) {
        // The browser didn't keep the login (storage blocked or cleared): only signing in again helps.
        const message = 'This browser didn’t keep your login. Sign out and sign in again.';
        const end = ended(mode, 'needs_password', message);
        setState((p) => ({ ...p, sync: end }));
        return 'needs_password';
      }
      const prev = loc.snapshot;
      try {
        const res = await localPost(
          '/api/local/sync',
          {
            term: loc.term,
            reuse:
              prev && prev.attendance.length > 0
                ? { academicyear: prev.term.academicyear, semesterid: prev.term.semesterid, ...(prev.term.yearLabel ? { yearLabel: prev.term.yearLabel } : {}) }
                : null,
            running: !!prev && prev.attendance.length > 0 && hintIsRunning(prev),
            trimester: Boolean(prev?.program),
            patient: mode === 'patient',
            manual: mode === 'force',
          },
          signal,
        );
        const d = await res.json().catch(() => ({}));
        const code: string = d.code ?? (res.ok ? 'synced' : 'failed');
        // Signed out meanwhile, or signed in again (another account, or this one with a newer
        // login): this answer belongs to a sign-in that is gone and changes nothing.
        if (stateRef.current.active !== loc.universityId || !isLocalSignIn(loc.key)) {
          // Signed in again with the same ID (another tab): the new sign-in's data shows, and
          // this tab's "Syncing…" ends instead of waiting for its next sync.
          if (stateRef.current.active === loc.universityId) setState((p) => (p.sync.running ? { ...p, sync: { ...p.sync, running: false } } : p));
          return null;
        }
        if (d.ok && d.snapshot) {
          // Kept over the copy stored now (another tab may have synced meanwhile), not the one read
          // before asking; and never over a newer one.
          const stored = readLocalAccount()?.snapshot ?? prev;
          const snapshot =
            olderSnapshot(d.snapshot, stored) && stored ? stored : keepFailed(stored, d.snapshot as ClientSnapshot, Array.isArray(d.failed) ? d.failed : []);
          const next = patchLocalAccountOf(loc.key, { snapshot, needsPassword: false, lastError: null });
          const end = ended(mode, code, null);
          setState((p) => ({
            ...p,
            snapshot,
            accounts: next ? [localAccountView(next)] : p.accounts,
            sync: end,
          }));
          return code;
        }
        const message: string = d.error ?? 'The sync didn’t finish. Try again.';
        const lastError = { code, message, at: new Date().toISOString() };
        const rejected = code === 'needs_password' || code === 'bad_credentials';
        // A quiet sync that hit a passing problem (captcha, slow ERP) stays quiet and
        // tries again later; only a rejected password is worth interrupting for.
        if (!rejected && quiet()) return code;
        const next = patchLocalAccountOf(loc.key, rejected ? { needsPassword: true, lastError } : { lastError });
        const end = ended(mode, code, message);
        setState((p) => ({
          ...p,
          accounts: next ? [localAccountView(next)] : p.accounts,
          sync: end,
        }));
        return code;
      } catch {
        if (signal?.aborted) {
          const end = ended(mode, 'stopped', null);
          setState((p) => ({ ...p, sync: end }));
          return 'stopped';
        }
        if (quiet()) return 'offline';
        const end = ended(mode, 'offline', 'You look offline. Try again when you’re back online.');
        setState((p) => ({ ...p, sync: end }));
        return 'offline';
      }
    },
    [stateRef, setState, ended],
  );

  /** One sync of the shown account. Answers how it ended ('synced', 'erp_slow', …), or null when none ran. */
  const runSync = useCallback(
    async (mode: SyncMode, signal?: AbortSignal): Promise<string | null> => {
      let s = stateRef.current;
      const id = s.active;
      if (!id) return null;
      if (syncing.current) {
        // Sync now (or a new term) while the opening sync runs: show that one, and pull
        // again after it only if it was for a different term.
        const run = inflight.current;
        if (mode === 'auto' || !run) return null;
        if (s.local && !shown.current) {
          shown.current = true;
          setState((p) => ({ ...p, sync: { ...p.sync, running: true, mode } }));
        }
        const code = await run.done;
        if (termOf(stateRef.current) === run.term || syncing.current) return code;
        s = stateRef.current;
        // Another account was picked while this waited: a sync of the old one would only leave the
        // new one's status on "Syncing…".
        if (s.active !== id) return code;
      }
      syncing.current = true;
      const quiet = s.local && mode === 'auto';
      shown.current = !quiet;
      if (!quiet) setState((p) => ({ ...p, sync: { ...p.sync, running: true, mode } }));
      if (s.local) {
        const done = runLocalSync(mode, () => !shown.current, signal);
        inflight.current = { done, term: termOf(s) };
        try {
          return await done;
        } finally {
          syncing.current = false;
          inflight.current = null;
        }
      }
      let finish!: (code: string | null) => void;
      let result: string | null = null;
      inflight.current = { done: new Promise<string | null>((resolve) => (finish = resolve)), term: termOf(s) };
      try {
        const res = await fetch(api('/api/erp/hard-sync'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ universityId: id, mode }),
          signal,
        });
        const d = await res.json().catch(() => ({}));
        const code: string = d.code ?? (res.ok ? 'synced' : 'failed');
        result = code;
        if (stateRef.current.active !== id) return code; // switched accounts meanwhile
        // Never back to an older copy of the same term than the one shown (a load answered meanwhile).
        const landed: ClientSnapshot | null = d.snapshot && !olderSnapshot(d.snapshot, stateRef.current.snapshot) ? d.snapshot : null;
        if (landed) cacheSnapshot(id, landed);
        const end = ended(mode, code, d.ok ? null : (d.error ?? 'The sync didn’t finish. Try again.'));
        setState((p) => ({
          ...p,
          snapshot: landed ?? p.snapshot,
          sync: end,
          accounts:
            code === 'needs_password' || code === 'bad_credentials'
              ? p.accounts.map((a) =>
                  a.universityId === id ? { ...a, needsPassword: true, lastError: { code, message: d.error ?? '', at: new Date().toISOString() } } : a,
                )
              : d.ok
                ? p.accounts.map((a) =>
                    a.universityId === id ? { ...a, needsPassword: false, lastError: null, lastSyncAt: d.snapshot?.syncedAt ?? a.lastSyncAt } : a,
                  )
                : p.accounts,
        }));
        return code;
      } catch {
        if (signal?.aborted) {
          // Stopped waiting: the server still saves whatever the ERP sends, and the next load shows it.
          result = 'stopped';
          const end = ended(mode, 'stopped', null);
          setState((p) => ({ ...p, sync: end }));
          return result;
        }
        result = 'offline';
        const end = ended(mode, 'offline', 'You look offline. Try again when you’re back online.');
        setState((p) => ({ ...p, sync: end }));
        return result;
      } finally {
        syncing.current = false;
        inflight.current = null;
        finish(result);
      }
    },
    [stateRef, setState, runLocalSync, ended],
  );

  /** How old the data is: a sync that couldn't read attendance leaves it as old as the last one that did. */
  const ageOf = useCallback((snap: ClientSnapshot | null) => (snap ? Date.now() + stateRef.current.skew - freshAt(snap) : Infinity), [stateRef]);

  /** This opening of the app has had its one automatic sync, or didn't need it. */
  const opened = useRef(false);
  /** When this tab last started a sync of its own, per account. */
  const lastAuto = useRef<Record<string, number>>({});

  // Opening the app syncs the shown account once, when its data is older than three minutes
  // (the server re-checks freshness for a cloud account). A tab opened in the background, or
  // offline, waits until it is seen. After that nothing syncs on its own, however long the tab
  // stays open: only Sync now, Force sync, a picked semester or a newly linked account do.
  // Where OPEN_TAB_SYNC is on, the tab also syncs again whenever its data is three minutes old:
  // while it is visible, or, signed in without Google, hidden too.
  useEffect(() => {
    if (state.phase !== 'ready' || !state.active || (opened.current && !OPEN_TAB_SYNC)) return;
    const open = () => {
      const s = stateRef.current;
      const again = opened.current;
      if ((again && !OPEN_TAB_SYNC) || !s.active || !navigator.onLine) return;
      if (document.visibilityState !== 'visible' && !(again && s.local)) return;
      const loc = s.local ? readLocalAccount() : null;
      const acc = s.local ? (loc?.universityId === s.active ? loc : null) : s.accounts.find((a) => a.universityId === s.active);
      if (!acc || acc.needsPassword) return;
      opened.current = true;
      if (syncing.current || persisting.current) return;
      const ageMs = ageOf(loc ? loc.snapshot : s.snapshot);
      const sinceTryMs = again ? Date.now() - (lastAuto.current[s.active] ?? 0) : Infinity;
      if (!resyncDue({ ageMs, sinceTryMs, freshMs: s.freshMs })) return;
      if (s.local) {
        // Another tab of this browser may have just started the same sync; its copy shows here too.
        try {
          if (Date.now() - (Number(localStorage.getItem(LOCAL_AUTO_CLAIM)) || 0) < s.freshMs) return;
          localStorage.setItem(LOCAL_AUTO_CLAIM, String(Date.now()));
        } catch {}
      }
      lastAuto.current[s.active] = Date.now();
      void runSync('auto');
    };
    open();
    const iv = OPEN_TAB_SYNC ? window.setInterval(open, 30_000) : undefined;
    document.addEventListener('visibilitychange', open);
    window.addEventListener('online', open);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', open);
      window.removeEventListener('online', open);
    };
  }, [state.phase, state.active, state.local, state.accounts, ageOf, runSync, stateRef]);

  // Signed in without Google: tabs of one browser share the stored copy, so this one shows what
  // another tab synced, and follows it when it signs out. Reads this browser only, never the server.
  useEffect(() => {
    if (state.phase !== 'ready' || !state.active || !state.local) return;
    const tick = () => {
      const s = stateRef.current;
      const loc = readLocalAccount();
      if (!loc || loc.universityId !== s.active) {
        // Signed out (or someone else signed in) in another tab: this one follows, and shows nothing of the old account meanwhile.
        setState((p) => ({
          ...p,
          phase: 'signed-out',
          local: false,
          user: null,
          accounts: [],
          active: null,
          snapshot: null,
          lastInstructionDay: null,
          holidays: [],
          roomChanges: [],
          sync: IDLE_SYNC,
        }));
        void load(null);
        return;
      }
      if (syncing.current || persisting.current || loc.needsPassword) return;
      const stored = loc.snapshot ? new Date(loc.snapshot.syncedAt).getTime() : 0;
      if (stored > (s.snapshot ? new Date(s.snapshot.syncedAt).getTime() : 0)) {
        setState((p) => ({ ...p, snapshot: loc.snapshot, accounts: [localAccountView(loc)] }));
      }
    };
    tick();
    const iv = window.setInterval(tick, 15_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCAL_KEY || e.key === null) tick();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', tick);
    window.addEventListener('storage', onStorage);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', tick);
      window.removeEventListener('storage', onStorage);
    };
  }, [state.phase, state.active, state.local, load, stateRef, setState]);

  const forceSync = useCallback(async () => {
    await runSync('force');
  }, [runSync]);

  /**
   * Force sync: one sync that waits for a slow ERP as long as the server may run, instead
   * of giving up after a few seconds and asking again. A sync of this account already
   * running is waited for first; only if it didn't get through does Force sync ask itself.
   */
  const persistSync = useCallback(async () => {
    const id = stateRef.current.active;
    if (!id || persisting.current) return;
    let wake: () => void = () => undefined;
    const stopped = new Promise<'stopped'>((resolve) => (wake = () => resolve('stopped')));
    const run = { stop: false, abort: new AbortController(), wake: () => wake() };
    persisting.current = run;
    const startedAt = Date.now();
    setState((p) => ({ ...p, persist: { startedAt, stopping: false, done: null } }));
    let code: string | null = null;
    try {
      const running = inflight.current;
      if (running) {
        setState((p) => ({ ...p, sync: { ...p.sync, running: true, mode: 'patient' } }));
        code = await Promise.race([running.done, stopped]);
        if (code === 'stopped') {
          setState((p) => ({ ...p, sync: { ...p.sync, running: false } }));
        } else if (running.term !== termOf(stateRef.current)) {
          // That one was for the semester shown before another was picked: it doesn't count.
          code = null;
        }
      }
      if (!run.stop && stateRef.current.active === id && code !== 'synced' && code !== 'fresh') {
        code = await runSync('patient', run.abort.signal);
      }
    } finally {
      persisting.current = null;
      const done = { code, stopped: run.stop, at: Date.now(), tookMs: Date.now() - startedAt };
      setState((p) => ({ ...p, persist: p.active === id ? { startedAt, stopping: false, done } : null }));
    }
  }, [runSync, stateRef, setState]);

  const stopPersist = useCallback(() => {
    const run = persisting.current;
    if (!run) return;
    run.stop = true;
    run.wake();
    run.abort.abort();
    setState((p) => (p.persist ? { ...p, persist: { ...p.persist, stopping: true } } : p));
  }, [setState]);

  /** Another account picked: a Force sync of the old one stops waiting (the caller clears its state). */
  const cancelPersist = useCallback(() => {
    if (persisting.current) {
      persisting.current.stop = true;
      persisting.current.wake();
      persisting.current.abort.abort();
    }
  }, []);

  return { runSync, forceSync, persistSync, stopPersist, cancelPersist, lastSyncMessage };
}
