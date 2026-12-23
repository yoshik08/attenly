'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { signOut as nextAuthSignOut } from 'next-auth/react';
import { api, HOME } from '@/lib/api';
import type { ClientSnapshot } from '@/lib/db/snapshots';
import type { AccountView } from '@/lib/db/users';
import { countsOf, type SeenCounts } from '@/lib/insights';
import { FRESH_MS } from '@/lib/freshness';
import { keepFailed, olderSnapshot } from '@/lib/local-snapshot';
import { saveWatch, serialSaves, type SaveAnswer } from '@/lib/serial-saves';
import { cleanHolidays, cleanRoomChanges, type Holiday, type RoomChange } from '@/lib/prefs';
import { localAccountView, patchLocalAccount, readLocalAccount, writeLocalAccount, type LocalAccount } from './local';
import { cleanLabel } from '@/lib/label';
import { applyTimings, cleanTimings, timingsFor, type PeriodTime } from '@/lib/timings';
import {
  ACTIVE_KEY,
  CACHE_KEY,
  DEFAULT_SETTINGS,
  DEVICE_KEYS,
  SEEN_KEY,
  SETTINGS_KEY,
  cacheAccounts,
  cacheSnapshot,
  clearRecordCopies,
  freshAt,
  loadSettings,
  ownerCookie,
  patchSettings,
  read,
  readActive,
  readCache,
  takeEarlyData,
  write,
  type CacheShape,
  type Loaded,
} from './store-persistence';
import { IDLE_SYNC, useSyncEngine } from './store-sync';
import type { Linked, Prefs, Settings, StoreData, StoreState, StoreValue, SyncState, SyncStatus } from './store-types';

export type { Linked, Settings, SyncMode, SyncState, PersistState, Prefs, StoreData, StoreValue, SyncStatus } from './store-types';
export { LOCAL_AUTO_MS, PATIENT_WAIT_MS } from './store-sync';

/** Everything, for the screens that show the sync status as well as the data. */
const StoreContext = createContext<StoreValue | null>(null);
/** The data and actions without the sync status: unchanged while a sync starts, waits or fails. */
const DataContext = createContext<StoreData | null>(null);
/** The sync status alone. */
const SyncContext = createContext<SyncStatus | null>(null);

const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** PATCH /api/erp/accounts: a change to one linked account (nickname, term, timings, primary). */
async function patchAccount(body: Record<string, unknown>): Promise<{ ok: boolean; d: { error?: string; accounts?: AccountView[] } }> {
  const res = await fetch(api('/api/erp/accounts'), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, d: await res.json().catch(() => ({})) };
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StoreState>({
    phase: 'boot',
    local: false,
    googleConfigured: true,
    user: null,
    accounts: [],
    active: null,
    snapshot: null,
    freshMs: FRESH_MS,
    skew: 0,
    loadError: null,
    sync: IDLE_SYNC,
    lastInstructionDay: null,
    holidays: [],
    roomChanges: [],
    persist: null,
  });
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [seenAll, setSeenAll] = useState<Record<string, SeenCounts>>({});
  const [clockNow, setClockNow] = useState(0);
  useEffect(() => {
    const tick = () => setClockNow(Date.now());
    const iv = window.setInterval(tick, 30_000);
    const first = window.setTimeout(tick, 0);
    return () => {
      window.clearInterval(iv);
      window.clearTimeout(first);
    };
  }, []);
  const stateRef = useRef(state);
  /** Each load's turn: an answer that arrives after a newer load started (another account picked) is dropped. */
  const loadSeq = useRef(0);
  /** Every save of something /api/data answers (preferences, accounts), so a load never undoes one (lib/serial-saves.ts). */
  const saves = useRef(saveWatch());
  useEffect(() => {
    stateRef.current = state;
  });

  /** The first counts shown for an account become the baseline for change badges. */
  const ensureSeen = useCallback((universityId: string | null, snapshot: ClientSnapshot | null) => {
    if (!universityId || !snapshot) return;
    setSeenAll((all) => {
      if (all[universityId]) return all;
      const next = { ...all, [universityId]: countsOf(snapshot.attendance) };
      write(SEEN_KEY, next);
      return next;
    });
  }, []);

  /** Shows the account this browser signed in without Google; never asks the server. */
  const enterLocal = useCallback(
    (a: LocalAccount, sync?: SyncState) => {
      ensureSeen(a.universityId, a.snapshot);
      setState((s) => ({
        ...s,
        phase: 'ready',
        local: true,
        user: { name: null, email: null, image: null },
        accounts: [localAccountView(a)],
        active: a.universityId,
        snapshot: a.snapshot,
        lastInstructionDay: a.lastInstructionDay,
        holidays: a.holidays,
        roomChanges: a.roomChanges,
        loadError: null,
        sync: sync ?? s.sync,
      }));
    },
    [ensureSeen],
  );

  const load = useCallback(
    async (account?: string | null) => {
      // Signed in without Google: this browser holds everything, so there is nothing to fetch.
      const loc = readLocalAccount();
      if (loc) {
        enterLocal(loc);
        return;
      }
      const wanted = account ?? readActive() ?? null;
      const mine = ++loadSeq.current;
      const current = () => mine === loadSeq.current;
      try {
        const { ok, d } = await saves.current.read(
          async (): Promise<Loaded> => {
            // The response started before hydration if it is there; a failed early request is
            // simply made again.
            const early = takeEarlyData(wanted);
            const got = early ? await early.catch(() => null) : null;
            if (got) return got;
            const r = await fetch(api(`/api/data${wanted ? `?account=${encodeURIComponent(wanted)}` : ''}`), { cache: 'no-store' });
            return { ok: r.ok, d: await r.json() };
          },
          () => !current(),
        );
        if (!current()) return;
        if (!d.signedIn) {
          write(CACHE_KEY, null);
          setState((s) => ({ ...s, phase: 'signed-out', local: false, googleConfigured: d.googleConfigured !== false, user: null, accounts: [], active: null, snapshot: null, loadError: null }));
          return;
        }
        if (!ok) {
          setState((s) => ({ ...s, phase: s.snapshot ? 'ready' : 'error', loadError: d.error ?? 'Attenly can’t load your data right now.' }));
          return;
        }
        const active: string | null = d.active ?? null;
        if (active) write(ACTIVE_KEY, active);
        const stored = readCache();
        // Another Google user's copy is dropped, not merged into.
        const cache: CacheShape = stored && stored.owner === d.owner ? stored : { user: null, accounts: [], snapshots: {} };
        cache.owner = typeof d.owner === 'string' ? d.owner : undefined;
        cache.user = d.user;
        cache.accounts = d.accounts;
        cache.lastInstructionDay = d.lastInstructionDay ?? null;
        cache.holidays = cleanHolidays(d.holidays);
        cache.roomChanges = cleanRoomChanges(d.roomChanges);
        // An answer that left before a sync landed a newer copy of the same term doesn't replace it.
        const shownNow = stateRef.current.active === active ? stateRef.current.snapshot : null;
        const incoming: ClientSnapshot | null = d.snapshot && olderSnapshot(d.snapshot, shownNow) ? shownNow : (d.snapshot ?? null);
        if (active && incoming) cache.snapshots[active] = incoming;
        write(CACHE_KEY, cache);
        ensureSeen(active, incoming ?? (active ? (cache.snapshots[active] ?? null) : null));
        setState((s) => ({
          ...s,
          phase: 'ready',
          local: false,
          user: d.user,
          accounts: d.accounts ?? [],
          active,
          snapshot: incoming ?? (active ? (cache.snapshots[active] ?? null) : null),
          lastInstructionDay: d.lastInstructionDay ?? null,
          holidays: cache.holidays ?? [],
          roomChanges: cache.roomChanges ?? [],
          freshMs: typeof d.freshMs === 'number' ? d.freshMs : s.freshMs,
          skew: typeof d.serverNow === 'number' ? d.serverNow - Date.now() : 0,
          loadError: null,
        }));
      } catch {
        if (!current()) return;
        setState((s) => ({ ...s, phase: s.snapshot ? 'ready' : 'error', loadError: 'You look offline. Showing what this device last saw.' }));
      }
    },
    [ensureSeen, enterLocal],
  );

  // Boot: settings, cached data for an instant first paint, then the network. A layout
  // effect, so the cached screen replaces the skeleton before the browser paints again.
  useIso(() => {
    // localStorage only exists after hydration; reading it during render would
    // make the first client render differ from the server HTML.
    setSettings(loadSettings());
    const seenStored = read<Record<string, SeenCounts>>(SEEN_KEY) ?? {};
    setSeenAll(seenStored);
    const loc = readLocalAccount();
    if (loc) {
      enterLocal(loc);
      return;
    }
    const stored = readCache();
    // Only a copy that belongs to the Google user signed in now paints before the network answers.
    const owner = ownerCookie();
    const cache = stored?.owner && owner === stored.owner ? stored : null;
    const active = readActive();
    const cachedId = active && cache?.snapshots[active] ? active : (cache?.accounts[0]?.universityId ?? null);
    if (cache?.user && cachedId) {
      ensureSeen(cachedId, cache.snapshots[cachedId] ?? null);
      setState((s) => ({
        ...s,
        phase: 'ready',
        user: cache.user,
        accounts: cache.accounts,
        active: cachedId,
        snapshot: cache.snapshots[cachedId] ?? null,
        lastInstructionDay: cache.lastInstructionDay ?? null,
        holidays: cleanHolidays(cache.holidays),
        roomChanges: cleanRoomChanges(cache.roomChanges),
      }));
    }
    void load(active);
  }, [load, ensureSeen, enterLocal]);

  const { runSync, forceSync, persistSync, stopPersist, cancelPersist, lastSyncMessage } = useSyncEngine({ state, stateRef, setState, load });

  const activeAccount = useMemo(
    () => state.accounts.find((a) => a.universityId === state.active) ?? null,
    [state.accounts, state.active],
  );
  const timings = useMemo(() => timingsFor(activeAccount?.timings, state.snapshot?.program), [activeAccount, state.snapshot]);
  const timetable = useMemo(() => applyTimings(state.snapshot?.timetable ?? [], timings), [state.snapshot, timings]);

  const switchAccount = useCallback(
    async (universityId: string) => {
      if (stateRef.current.local) return; // one account per device without Google
      cancelPersist();
      write(ACTIVE_KEY, universityId);
      const cache = readCache();
      setState((s) => ({ ...s, active: universityId, snapshot: cache?.snapshots[universityId] ?? null, sync: IDLE_SYNC, persist: null }));
      await load(universityId);
    },
    [load, cancelPersist],
  );

  const onLinked = useCallback(
    async ({ universityId, snapshot, local }: Linked) => {
      const synced: SyncState = { ...IDLE_SYNC, code: 'synced', at: Date.now() };
      if (local) {
        // Signed in without Google. Re-entering the password keeps this device's
        // semester pick and forecast date; someone else signing in here starts fresh.
        const prev = readLocalAccount();
        const same = prev?.universityId === universityId ? prev : null;
        if (prev && !same) clearRecordCopies();
        const account: LocalAccount = {
          universityId,
          key: local.key,
          erp: local.erp,
          term: same?.term ?? null,
          snapshot: keepFailed(same?.snapshot ?? null, snapshot, local.failed),
          lastInstructionDay: same?.lastInstructionDay ?? null,
          holidays: same?.holidays ?? [],
          roomChanges: same?.roomChanges ?? [],
          needsPassword: false,
          lastError: null,
          label: same?.label ?? null,
          timings: same?.timings ?? [],
        };
        writeLocalAccount(account);
        enterLocal(account, synced);
        return;
      }
      write(ACTIVE_KEY, universityId);
      cacheSnapshot(universityId, snapshot);
      ensureSeen(universityId, snapshot);
      setState((s) => ({ ...s, active: universityId, snapshot, sync: synced }));
      await load(universityId);
    },
    [load, ensureSeen, enterLocal],
  );

  /** Signing out without Google forgets everything this device kept for the account. */
  const signOutLocal = useCallback(async () => {
    writeLocalAccount(null);
    clearRecordCopies();
    setState((s) => ({ ...s, phase: 'signed-out', local: false, user: null, accounts: [], active: null, snapshot: null, lastInstructionDay: null, holidays: [], roomChanges: [], sync: IDLE_SYNC }));
    // Still signed in with Google in this browser? Then that account shows instead.
    await load(null);
  }, [load]);

  const removeAccount = useCallback(
    async (universityId: string) => {
      if (stateRef.current.local) {
        await signOutLocal();
        return { ok: true };
      }
      try {
        const { ok, d } = await saves.current.save(async () => {
          const res = await fetch(api(`/api/erp/accounts?universityId=${encodeURIComponent(universityId)}`), { method: 'DELETE' });
          return { ok: res.ok, d: await res.json().catch(() => ({})) };
        });
        if (!ok) return { ok: false, error: d.error ?? 'Could not remove that account.' };
        cacheSnapshot(universityId, null);
        // Its other copies on this device go with it: profile, marks, fees, Forecast's marks…
        clearRecordCopies(universityId);
        const seen = read<Record<string, SeenCounts>>(SEEN_KEY) ?? {};
        delete seen[universityId];
        write(SEEN_KEY, seen);
        setSeenAll(seen);
        if (readActive() === universityId) write(ACTIVE_KEY, null);
        await load(null);
        return { ok: true };
      } catch {
        return { ok: false, error: 'You look offline. Try again.' };
      }
    },
    [load, signOutLocal],
  );

  const makePrimary = useCallback(
    async (universityId: string) => {
      if (stateRef.current.local) return { ok: true }; // the only account is the primary one
      try {
        const { ok, d } = await saves.current.save(() => patchAccount({ universityId, primary: true }));
        if (!ok) return { ok: false, error: d.error ?? 'Could not change the primary account.' };
        await load(stateRef.current.active);
        return { ok: true };
      } catch {
        return { ok: false, error: 'You look offline. Try again.' };
      }
    },
    [load],
  );

  const renameAccount = useCallback(async (universityId: string, label: string | null) => {
    const clean = label == null ? '' : cleanLabel(label);
    if (stateRef.current.local) {
      const next = patchLocalAccount({ label: clean || null });
      if (!next) return { ok: false, error: 'This device couldn’t save that.' };
      setState((p) => ({ ...p, accounts: [localAccountView(next)] }));
      return { ok: true };
    }
    try {
      const { ok, d } = await saves.current.save(() => patchAccount({ universityId, label: clean || null }));
      if (!ok) return { ok: false, error: d.error ?? 'Could not save the nickname.' };
      if (Array.isArray(d.accounts)) {
        const accounts = d.accounts;
        setState((p) => ({ ...p, accounts }));
        cacheAccounts(accounts);
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'You look offline. Try again.' };
    }
  }, []);

  /** A saved semester pick, and whether its sync brought that semester in (the sync's words when it didn't). */
  const pickSynced = useCallback(
    (code: string | null): { ok: true; synced: boolean; error?: string } => {
      if (code === 'synced' || code === 'fresh') return { ok: true, synced: true };
      // Stopped on purpose, or no sync ran at all (null): nothing of this pick's to report.
      const message = code == null || code === 'stopped' ? null : lastSyncMessage.current;
      return { ok: true, synced: false, ...(message ? { error: message } : {}) };
    },
    [lastSyncMessage],
  );

  const setTerm = useCallback(
    async (term: { academicyear: string; semesterid: string } | null) => {
      const id = stateRef.current.active;
      if (!id) return { ok: false, error: 'No ERP account is linked yet.' };
      if (stateRef.current.local) {
        const next = patchLocalAccount({ term });
        if (!next) return { ok: false, error: 'This device couldn’t save that.' };
        setState((p) => ({ ...p, accounts: [localAccountView(next)] }));
        // Another semester is a whole new pull: wait for a slow ERP instead of the button's few seconds.
        return pickSynced(await runSync('patient'));
      }
      try {
        const { ok, d } = await saves.current.save(() => patchAccount({ universityId: id, term }));
        if (!ok) return { ok: false, error: d.error ?? 'Could not change the semester.' };
        if (Array.isArray(d.accounts)) {
          const accounts = d.accounts;
          // The sync below reads the term from the ref before React renders the new accounts.
          stateRef.current = { ...stateRef.current, accounts };
          setState((p) => ({ ...p, accounts }));
          cacheAccounts(accounts);
        }
        // Another semester is a whole new pull: wait for a slow ERP instead of the button's few seconds.
        return pickSynced(await runSync('patient'));
      } catch {
        return { ok: false, error: 'You look offline. Try again.' };
      }
    },
    [runSync, pickSynced],
  );

  const setTimings = useCallback(async (list: PeriodTime[] | null) => {
    const id = stateRef.current.active;
    if (!id) return { ok: false, error: 'No ERP account is linked yet.' };
    const clean = list ? cleanTimings(list) : [];
    if (stateRef.current.local) {
      const next = patchLocalAccount({ timings: clean });
      if (!next) return { ok: false, error: 'This device couldn’t save that.' };
      setState((p) => ({ ...p, accounts: [localAccountView(next)] }));
      return { ok: true };
    }
    try {
      const { ok, d } = await saves.current.save(() => patchAccount({ universityId: id, timings: clean.length > 0 ? clean : null }));
      if (!ok) return { ok: false, error: d.error ?? 'Could not save the timings.' };
      if (Array.isArray(d.accounts)) {
        const accounts = d.accounts;
        setState((p) => ({ ...p, accounts }));
        cacheAccounts(accounts);
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'You look offline. Try again.' };
    }
  }, []);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => {
      const next = patchSettings(s, patch);
      write(SETTINGS_KEY, next);
      return next;
    });
  }, []);

  /**
   * A preference (the Forecast window's end date, holidays, room changes). Shown at once,
   * then written through to the user's document so it survives reloads, sign-outs and
   * other devices; put back if the save fails. The local copy is only the cached value
   * for the first paint. Without Google it lives on this device only.
   */
  /** One queue per preference: saves go out in order, and only the newest decides what shows (lib/serial-saves.ts). */
  const prefSaves = useRef(serialSaves<Prefs[keyof Prefs]>());
  const savePref = useCallback(async <K extends keyof Prefs>(key: K, value: Prefs[K]) => {
    const put = (v: Prefs[K]) => {
      stateRef.current = { ...stateRef.current, [key]: v };
      setState((s) => ({ ...s, [key]: v }));
    };
    if (stateRef.current.local) {
      const prev = stateRef.current[key];
      put(value);
      if (patchLocalAccount({ [key]: value } as Partial<LocalAccount>)) return { ok: true };
      put(prev);
      return { ok: false, error: 'This device couldn’t save that.' };
    }
    const answer = await saves.current.save(() => prefSaves.current(key, value, {
      current: () => stateRef.current[key],
      show: (v) => put(v as Prefs[K]),
      send: async (v): Promise<SaveAnswer<Prefs[keyof Prefs]>> => {
        try {
          const res = await fetch(api('/api/prefs'), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [key]: v }),
          });
          const d = (await res.json().catch(() => ({}))) as { error?: string } & Partial<Prefs>;
          if (!res.ok) return { ok: false, error: d.error ?? 'Could not save that.' };
          // The server cleans lists (dates, lengths); keep what it actually stored.
          const saved = (d[key] !== undefined ? d[key] : v) as Prefs[K];
          const cache = readCache();
          if (cache) {
            cache[key] = saved as never;
            write(CACHE_KEY, cache);
          }
          return { ok: true, saved };
        } catch {
          return { ok: false, error: 'You look offline. Try again.' };
        }
      },
    }));
    return answer.ok ? { ok: true } : { ok: false, error: answer.error };
  }, []);

  const setLastInstructionDay = useCallback(async (day: string | null) => {
    const r = await savePref('lastInstructionDay', day);
    return r.ok ? r : { ok: false, error: r.error === 'Could not save that.' ? 'Could not save that date.' : r.error };
  }, [savePref]);
  const setHolidays = useCallback((list: Holiday[]) => savePref('holidays', cleanHolidays(list)), [savePref]);
  const setRoomChanges = useCallback((list: RoomChange[]) => savePref('roomChanges', cleanRoomChanges(list)), [savePref]);

  const seen = state.active ? (seenAll[state.active] ?? null) : null;

  const markSeen = useCallback(
    (code?: string) => {
      const s = stateRef.current;
      if (!s.active || !s.snapshot) return;
      setSeenAll((all) => {
        const current = countsOf(s.snapshot!.attendance);
        const prev = all[s.active!] ?? {};
        const merged = code ? { ...prev, [code]: current[code] ?? {} } : current;
        const next = { ...all, [s.active!]: merged };
        write(SEEN_KEY, next);
        return next;
      });
    },
    [],
  );

  const clearDevice = useCallback(() => {
    for (const k of DEVICE_KEYS) write(k, null);
    clearRecordCopies();
    setSettings(DEFAULT_SETTINGS);
    setSeenAll({});
  }, []);

  const signOut = useCallback(async () => {
    if (stateRef.current.local) return signOutLocal();
    write(CACHE_KEY, null);
    write(ACTIVE_KEY, null);
    clearRecordCopies();
    await nextAuthSignOut({ callbackUrl: HOME });
  }, [signOutLocal]);

  const refresh = useCallback(() => load(stateRef.current.active), [load]);
  const stale = state.snapshot ? clockNow + state.skew - freshAt(state.snapshot) >= state.freshMs : true;

  // One object per real change. The 30-second clock only matters when it flips `stale`,
  // so its ticks no longer re-render every screen that reads the store. The data leaves the
  // sync status out (it has a context of its own), so a sync starting, waiting or failing
  // without new data re-renders only what shows the status.
  const { phase, local, googleConfigured, user, accounts, active, snapshot, freshMs, skew, loadError, lastInstructionDay, holidays, roomChanges } = state;
  const data = useMemo<StoreData>(
    () => ({
      phase,
      local,
      googleConfigured,
      user,
      accounts,
      active,
      snapshot,
      freshMs,
      skew,
      loadError,
      lastInstructionDay,
      holidays,
      roomChanges,
      settings,
      activeAccount,
      timings,
      timetable,
      seen,
      stale,
      refresh,
      forceSync,
      persistSync,
      stopPersist,
      renameAccount,
      switchAccount,
      onLinked,
      removeAccount,
      makePrimary,
      setTerm,
      updateSettings,
      setLastInstructionDay,
      setHolidays,
      setRoomChanges,
      setTimings,
      markSeen,
      clearDevice,
      signOut,
    }),
    [phase, local, googleConfigured, user, accounts, active, snapshot, freshMs, skew, loadError, lastInstructionDay, holidays, roomChanges, settings, activeAccount, timings, timetable, seen, stale, refresh, forceSync, persistSync, stopPersist, renameAccount, switchAccount, onLinked, removeAccount, makePrimary, setTerm, updateSettings, setLastInstructionDay, setHolidays, setRoomChanges, setTimings, markSeen, clearDevice, signOut],
  );
  const status = useMemo<SyncStatus>(() => ({ sync: state.sync, persist: state.persist }), [state.sync, state.persist]);
  const value = useMemo<StoreValue>(() => ({ ...data, ...status }), [data, status]);

  return (
    <StoreContext.Provider value={value}>
      <DataContext.Provider value={data}>
        <SyncContext.Provider value={status}>{children}</SyncContext.Provider>
      </DataContext.Provider>
    </StoreContext.Provider>
  );
}

/** The whole store: re-renders on any change, the sync status included. */
export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}

/** The store without the sync status: for screens that don't show whether a sync is running. */
export function useStoreData(): StoreData {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error('useStoreData must be used inside StoreProvider');
  return ctx;
}

/** Whether a sync is running and how the last one ended, and Force sync's wait. */
export function useSyncStatus(): SyncStatus {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error('useSyncStatus must be used inside StoreProvider');
  return ctx;
}
