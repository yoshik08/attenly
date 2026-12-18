'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { signOut as nextAuthSignOut } from 'next-auth/react';
import { api, HOME } from '@/lib/api';
import {
  DEFAULT_TCBR,
  DEFAULT_TARGET,
  DEFAULT_WEIGHTS,
  cleanTarget,
  type CourseTargets,
  type PctDecimals,
  type Target,
  type TcbrSettings,
  type Weights,
} from '@/lib/math';
import type { ClientSnapshot } from '@/lib/db/snapshots';
import type { AccountView } from '@/lib/db/users';
import type { Dataset } from '@/lib/erp/full-sync';
import { countsOf, type SeenCounts } from '@/lib/insights';
import { keepFailed, olderSnapshot } from '@/lib/local-snapshot';
import { serialSaves, type SaveAnswer } from '@/lib/serial-saves';
import { hintIsRunning } from '@/lib/program';
import { cleanHolidays, cleanRoomChanges, type Holiday, type RoomChange } from '@/lib/prefs';
import { isLocalSignIn, LOCAL_KEY, localAccountView, localPost, patchLocalAccount, patchLocalAccountOf, readLocalAccount, writeLocalAccount, type LocalAccount } from './local';
import { cleanLabel } from '@/lib/label';
import { applyTimings, cleanTimings, timingsFor, type PeriodTime, type Timings } from '@/lib/timings';
import type { TimetableDay } from '@/lib/erp/parsers';

/**
 * A freshly linked account, from the link form. `local` is set when the person signed
 * in without Google: their sealed login and ERP session, and the datasets that failed.
 */
export interface Linked {
  universityId: string;
  snapshot: ClientSnapshot;
  local?: { key: string; erp: string | null; failed: Dataset[] };
}

export interface Settings {
  /** The app-wide target attendance (a whole percent, TARGET_MIN–TARGET_MAX). */
  target: Target;
  /** Courses with a target of their own (course code → percent); everything else aims at `target`. */
  courseTargets: CourseTargets;
  weights: Weights;
  tcbr: TcbrSettings;
  /** Settings → Up next: the Up next bar on Attendance is removed. */
  hideUpNext: boolean;
  /**
   * Settings → Exact percentages: figures to one or two decimals (cut, never rounded) instead of the
   * ERP's rounded-up whole number, and bands, budgets and verdicts go by the exact figure. Off by default.
   * Always `pctDecimals > 0`; kept as its own flag for the code that only asks "exact or not".
   */
  exactPct: boolean;
  /** How many decimals Exact percentages prints: 0 (off), 1 or 2. */
  pctDecimals: PctDecimals;
}

/** 'auto' is the app's own refresh, 'force' the Sync now button, 'patient' Force sync. */
export type SyncMode = 'auto' | 'force' | 'patient';

export interface SyncState {
  running: boolean;
  mode: SyncMode | null;
  /** Result code of the last attempt ('synced', 'fresh', 'bad_captcha', …). */
  code: string | null;
  message: string | null;
  at: number | null;
}

type Phase = 'boot' | 'signed-out' | 'ready' | 'error';

/**
 * Force sync: one sync that waits for a slow ERP (30–45 seconds a page when it is busy)
 * for as long as the server may run, without asking it for anything twice.
 */
export interface PersistState {
  /** When the wait began (epoch ms), for the timer on screen. */
  startedAt: number;
  /** Stop was pressed: Attenly stopped waiting (the server still saves whatever comes back). */
  stopping: boolean;
  /** Set once it is over: how it ended and how long it took. */
  done: { code: string | null; stopped: boolean; at: number; tookMs: number } | null;
}

interface StoreState {
  phase: Phase;
  /**
   * Signed in without Google: the account and its data live in this browser only
   * (components/local.ts), and it re-syncs quietly every three minutes while a tab is open.
   */
  local: boolean;
  googleConfigured: boolean;
  user: { name: string | null; email: string | null; image: string | null } | null;
  accounts: AccountView[];
  active: string | null;
  snapshot: ClientSnapshot | null;
  freshMs: number;
  /** serverNow − Date.now(), so staleness doesn't depend on the phone's clock. */
  skew: number;
  loadError: string | null;
  sync: SyncState;
  /** The last day attendance is taken (YYYY-MM-DD), or null for month end. */
  lastInstructionDay: string | null;
  /** Days without classes (the Holidays tab). */
  holidays: Holiday[];
  /** Courses moved to another room for a while (Settings → Room changes). */
  roomChanges: RoomChange[];
  /** Force sync, while it runs and after it ends (until the next sync). */
  persist: PersistState | null;
}

/** The preferences that travel with the Google user (lib/prefs.ts), or stay in this browser without Google. */
export interface Prefs {
  lastInstructionDay: string | null;
  holidays: Holiday[];
  roomChanges: RoomChange[];
}

interface StoreValue extends StoreState {
  settings: Settings;
  activeAccount: AccountView | null;
  /** The shown account's class timings in force (lib/timings.ts): saved, its programme's, or none. */
  timings: Timings;
  /**
   * The shown term's timetable with those timings applied: every screen that shows or goes
   * by a class's time reads this one, never `snapshot.timetable`. A period no one gave a
   * time keeps none.
   */
  timetable: TimetableDay[];
  /** The cached counts the person last looked at, for change badges. */
  seen: SeenCounts | null;
  stale: boolean;
  refresh: () => Promise<void>;
  forceSync: () => Promise<void>;
  /** Force sync: one sync of the shown account that waits for a slow ERP instead of giving up. */
  persistSync: () => Promise<void>;
  /** Stop waiting for Force sync. */
  stopPersist: () => void;
  /** Give an account a nickname, or clear it with null. */
  renameAccount: (universityId: string, label: string | null) => Promise<{ ok: boolean; error?: string }>;
  switchAccount: (universityId: string) => Promise<void>;
  onLinked: (linked: Linked) => Promise<void>;
  removeAccount: (universityId: string) => Promise<{ ok: boolean; error?: string }>;
  makePrimary: (universityId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Sync a specific year and semester (ERP ids) for the shown account, or null for automatic. */
  /**
   * Save the semester pick and sync it. `ok`: the pick was saved. `synced`: that semester's
   * data came in too; when it didn't, `error` says why (the sync's own message), and the pick
   * stays saved for the next sync.
   */
  setTerm: (term: { academicyear: string; semesterid: string } | null) => Promise<{ ok: boolean; synced?: boolean; error?: string }>;
  updateSettings: (patch: Partial<Settings>) => void;
  /** Save the Forecast window's end date (null = forecast to month end). */
  setLastInstructionDay: (day: string | null) => Promise<{ ok: boolean; error?: string }>;
  /** Save the whole holidays list. */
  setHolidays: (list: Holiday[]) => Promise<{ ok: boolean; error?: string }>;
  /** Save the whole room changes list. */
  setRoomChanges: (list: RoomChange[]) => Promise<{ ok: boolean; error?: string }>;
  /** Save when each period starts and ends for the shown account, or null to go back to the ERP's or the programme's. */
  setTimings: (list: PeriodTime[] | null) => Promise<{ ok: boolean; error?: string }>;
  markSeen: (code?: string) => void;
  clearDevice: () => void;
  signOut: () => Promise<void>;
}

const SETTINGS_KEY = 'attenly:settings:v2';
const LEGACY_KEY = 'skipwise:v1';
const ACTIVE_KEY = 'attenly-active-account';
const CACHE_KEY = 'attenly:cache:v2';
const SEEN_KEY = 'attenly:seen:v1';
/** Set by /api/data (lib/owner.ts): a hash naming the Google user this browser is signed in as. */
const OWNER_COOKIE = 'attenly-owner';

function ownerCookie(): string | null {
  try {
    const m = new RegExp(`(?:^|;\\s*)${OWNER_COOKIE}=([0-9a-f]+)`).exec(document.cookie);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}
const AUTO_RETRY_MS = 3 * 60 * 1000;
/** Signed in without Google, an open tab (shown or hidden) re-syncs when its data is this old. */
export const LOCAL_AUTO_MS = 3 * 60 * 1000;
/** When a tab of this browser last started a quiet sync, so two open tabs don't both pull. */
const LOCAL_AUTO_CLAIM = 'attenly:local:auto';

const DEFAULT_SETTINGS: Settings = { target: DEFAULT_TARGET, courseTargets: {}, weights: DEFAULT_WEIGHTS, tcbr: DEFAULT_TCBR, hideUpNext: false, exactPct: false, pctDecimals: 0 };

/** Settings → Exact percentages as both fields: the decimals and whether any are shown. */
function decimalsSetting(d: PctDecimals): Pick<Settings, 'exactPct' | 'pctDecimals'> {
  return { exactPct: d > 0, pctDecimals: d };
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
/** The active account id is a raw string (as the previous version stored it), not JSON. */
function readActive(): string | null {
  try {
    const v = localStorage.getItem(ACTIVE_KEY);
    return v && /^[A-Za-z0-9]+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  } catch {
    /* storage full or blocked: the app still works, it just won't remember */
  }
}

/**
 * The term the shown account syncs ('""' for automatic): the browser's own copy without
 * Google, the account's pick otherwise. Two syncs for the same term need not both run.
 */
function termOf(s: Pick<StoreState, 'local' | 'accounts' | 'active'>): string {
  // The account is part of it: two accounts both on automatic are still two different syncs.
  if (s.local) return JSON.stringify([s.active, readLocalAccount()?.term ?? '']);
  return JSON.stringify([s.active, s.accounts.find((a) => a.universityId === s.active)?.term ?? '']);
}

/** On-demand ERP sets this device keeps (components/records.tsx): dropped with the rest of the device's data. */
const ACCOUNT_COPIES = ['attenly:rec:', 'attenly:forecast:', 'attenly:feedback:v1:', 'attenly:estimate:v1:', 'attenly:estimate-term:v1:'];

function clearRecordCopies() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      // Also what this device kept per account: Forecast's saved marks (app/forecast/page.tsx),
      // the last Feedback run (app/feedback/page.tsx) and Estimate CGPA's bars, credits and
      // picked term (components/estimate-cgpa.tsx).
      if (k && ACCOUNT_COPIES.some((prefix) => k.startsWith(prefix))) localStorage.removeItem(k);
    }
  } catch {
    /* storage blocked: nothing was kept */
  }
}

function loadSettings(): Settings {
  // v2 stored a safeAt / condonationFrom pair; carry it over as the one target.
  const s =
    read<Partial<Settings> & { thresholds?: { safeAt?: number } }>(SETTINGS_KEY) ??
    read<{ settings?: Partial<Settings> & { thresholds?: { safeAt?: number } } }>(LEGACY_KEY)?.settings ??
    null;
  if (!s) return DEFAULT_SETTINGS;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const stored = s.target ?? (typeof s.thresholds?.safeAt === 'number' && s.thresholds.safeAt < 80 ? 75 : undefined);
  const courseTargets: CourseTargets = {};
  if (s.courseTargets && typeof s.courseTargets === 'object') {
    for (const [code, v] of Object.entries(s.courseTargets)) {
      const t = cleanTarget(v);
      if (t != null) courseTargets[code] = t;
    }
  }
  return {
    target: cleanTarget(stored) ?? DEFAULT_TARGET,
    courseTargets,
    weights: {
      L: num(s.weights?.L, DEFAULT_WEIGHTS.L),
      T: num(s.weights?.T, DEFAULT_WEIGHTS.T),
      P: num(s.weights?.P, DEFAULT_WEIGHTS.P),
      S: num(s.weights?.S, DEFAULT_WEIGHTS.S),
    },
    tcbr: {
      enabled: Boolean(s.tcbr?.enabled),
      perCourse: s.tcbr?.perCourse && typeof s.tcbr.perCourse === 'object' ? s.tcbr.perCourse : {},
    },
    hideUpNext: s.hideUpNext === true,
    // Before 1 and 2 decimals, Exact percentages was one switch that meant two.
    ...decimalsSetting(s.pctDecimals === 1 || s.pctDecimals === 2 || s.pctDecimals === 0 ? s.pctDecimals : s.exactPct === true ? 2 : 0),
  };
}

interface CacheShape {
  /** The Google user the copy belongs to (lib/owner.ts); the cache paints only for that user. */
  owner?: string;
  user: StoreState['user'];
  accounts: AccountView[];
  snapshots: Record<string, ClientSnapshot>;
  lastInstructionDay?: string | null;
  holidays?: Holiday[];
  roomChanges?: RoomChange[];
}

/** What /api/data answered: the body is the route's JSON, read field by field below. */
type Loaded = { ok: boolean; d: Awaited<ReturnType<Response['json']>> };

declare global {
  interface Window {
    /** Set by the inline script in app/layout.tsx: /api/data, requested before hydration. */
    __attenlyEarly?: { account: string | null; at: number; res: Promise<Loaded> };
  }
}

/**
 * The /api/data response the page started fetching while it parsed, if it is for this
 * account and recent. Taken once: every later load goes to the network.
 */
function takeEarlyData(account: string | null): Promise<Loaded> | null {
  if (typeof window === 'undefined') return null;
  const early = window.__attenlyEarly;
  window.__attenlyEarly = undefined;
  if (!early || early.account !== account || Date.now() - early.at > 15_000) return null;
  return early.res;
}

/** When a snapshot's data was last all read: its sync, or the older read of attendance a partial sync kept. */
function freshAt(snap: ClientSnapshot): number {
  const synced = new Date(snap.syncedAt).getTime();
  if (snap.attendanceSyncedAt === undefined) return synced;
  const att = snap.attendanceSyncedAt ? new Date(snap.attendanceSyncedAt).getTime() : 0;
  return Math.min(synced, att);
}

const IDLE_SYNC: SyncState = { running: false, mode: null, code: null, message: null, at: null };

/** How long Force sync waits for the ERP at most (the server's PATIENT_BUDGET_MS, for the words on screen). */
export const PATIENT_WAIT_MS = 280_000;

const StoreContext = createContext<StoreValue | null>(null);

const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StoreState>({
    phase: 'boot',
    local: false,
    googleConfigured: true,
    user: null,
    accounts: [],
    active: null,
    snapshot: null,
    freshMs: 180_000,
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
  /** What the last sync said when it ended, readable as soon as it ends (state renders later). */
  const lastSyncMessage = useRef<string | null>(null);
  /** A sync's end, as the state shows it; its message is kept for setTerm's answer too. */
  const ended = useCallback((mode: SyncMode, code: string, message: string | null): SyncState => {
    lastSyncMessage.current = message;
    return { running: false, mode, code, message, at: Date.now() };
  }, []);
  const syncing = useRef(false);
  /** The running sync, and whether the person can see it (false for a quiet background one). */
  const inflight = useRef<{ done: Promise<string | null>; term: string } | null>(null);
  /** The Force sync in progress: `abort` stops waiting for it. */
  const persisting = useRef<{ stop: boolean; abort: AbortController; wake: () => void } | null>(null);
  const shown = useRef(false);
  const lastAuto = useRef<Record<string, number>>({});
  /** Each load's turn: an answer that arrives after a newer load started (another account picked) is dropped. */
  const loadSeq = useRef(0);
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

  const persistSnapshot = useCallback((universityId: string, snapshot: ClientSnapshot | null) => {
    const cache = read<CacheShape>(CACHE_KEY) ?? { user: null, accounts: [], snapshots: {} };
    if (snapshot) cache.snapshots[universityId] = snapshot;
    else delete cache.snapshots[universityId];
    write(CACHE_KEY, cache);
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
        // The response started before hydration if it is there; a failed early request is
        // simply made again.
        const early = takeEarlyData(wanted);
        let got: Loaded | null = early ? await early.catch(() => null) : null;
        if (!got) {
          const r = await fetch(api(`/api/data${wanted ? `?account=${encodeURIComponent(wanted)}` : ''}`), { cache: 'no-store' });
          got = { ok: r.ok, d: await r.json() };
        }
        if (!current()) return;
        const { ok, d } = got;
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
        const stored = read<CacheShape>(CACHE_KEY);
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
    const stored = read<CacheShape>(CACHE_KEY);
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

  /**
   * A sync for the account signed in without Google: the server opens the sealed login,
   * pulls from the ERP and keeps nothing; this browser keeps the result, carrying over
   * whatever failed this time from its own last copy.
   */
  const runLocalSync = useCallback(async (mode: SyncMode, quiet: () => boolean, signal?: AbortSignal): Promise<string | null> => {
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
      const res = await localPost('/api/local/sync', {
        term: loc.term,
        reuse:
          prev && prev.attendance.length > 0
            ? { academicyear: prev.term.academicyear, semesterid: prev.term.semesterid, ...(prev.term.yearLabel ? { yearLabel: prev.term.yearLabel } : {}) }
            : null,
        running: !!prev && prev.attendance.length > 0 && hintIsRunning(prev),
        trimester: Boolean(prev?.program),
        patient: mode === 'patient',
        manual: mode === 'force',
      }, signal);
      const d = await res.json().catch(() => ({}));
      const code: string = d.code ?? (res.ok ? 'synced' : 'failed');
      // Signed out meanwhile, or signed in again (another account, or this one with a newer
      // login): this answer belongs to a sign-in that is gone and changes nothing.
      if (stateRef.current.active !== loc.universityId || !isLocalSignIn(loc.key)) return null;
      if (d.ok && d.snapshot) {
        // Kept over the copy stored now (another tab may have synced meanwhile), not the one read
        // before asking; and never over a newer one.
        const stored = readLocalAccount()?.snapshot ?? prev;
        const snapshot = olderSnapshot(d.snapshot, stored) && stored ? stored : keepFailed(stored, d.snapshot as ClientSnapshot, Array.isArray(d.failed) ? d.failed : []);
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
  }, [ended]);

  /** One sync of the shown account. Answers how it ended ('synced', 'erp_slow', …), or null when none ran. */
  const runSync = useCallback(
    async (mode: SyncMode, signal?: AbortSignal): Promise<string | null> => {
      let s = stateRef.current;
      const id = s.active;
      if (!id) return null;
      if (syncing.current) {
        // Sync now (or a new term) while a background sync runs: show that one, and pull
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
        if (landed) persistSnapshot(id, landed);
        const end = ended(mode, code, d.ok ? null : (d.error ?? 'The sync didn’t finish. Try again.'));
        setState((p) => ({
          ...p,
          snapshot: landed ?? p.snapshot,
          sync: end,
          accounts:
            code === 'needs_password' || code === 'bad_credentials'
              ? p.accounts.map((a) => (a.universityId === id ? { ...a, needsPassword: true, lastError: { code, message: d.error ?? '', at: new Date().toISOString() } } : a))
              : d.ok
                ? p.accounts.map((a) => (a.universityId === id ? { ...a, needsPassword: false, lastError: null, lastSyncAt: d.snapshot?.syncedAt ?? a.lastSyncAt } : a))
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
        const end = ended(mode, 'offline', 'You look offline. The sync will retry.');
        setState((p) => ({ ...p, sync: end }));
        return result;
      } finally {
        syncing.current = false;
        inflight.current = null;
        finish(result);
      }
    },
    [persistSnapshot, runLocalSync, ended],
  );

  const activeAccount = useMemo(
    () => state.accounts.find((a) => a.universityId === state.active) ?? null,
    [state.accounts, state.active],
  );
  const timings = useMemo(() => timingsFor(activeAccount?.timings, state.snapshot?.program), [activeAccount, state.snapshot]);
  const timetable = useMemo(() => applyTimings(state.snapshot?.timetable ?? [], timings), [state.snapshot, timings]);

  /** How old the data is: a sync that couldn't read attendance leaves it as old as the last one that did. */
  const ageOf = useCallback(
    (snap: ClientSnapshot | null) => (snap ? Date.now() + stateRef.current.skew - freshAt(snap) : Infinity),
    [],
  );

  // Auto-sync: whenever this tab is visible and the cloud data is older than
  // three minutes, quietly ask the server to re-sync (it re-checks freshness).
  // Signed in without Google there's an effect of its own below.
  useEffect(() => {
    if (state.phase !== 'ready' || !state.active || state.local) return;
    const tick = () => {
      const s = stateRef.current;
      const acc = s.accounts.find((a) => a.universityId === s.active);
      if (!acc || acc.needsPassword || syncing.current || persisting.current || document.visibilityState !== 'visible') return;
      if (ageOf(s.snapshot) < s.freshMs) return;
      const last = lastAuto.current[acc.universityId] ?? 0;
      if (Date.now() - last < AUTO_RETRY_MS) return;
      lastAuto.current[acc.universityId] = Date.now();
      void runSync('auto');
    };
    tick();
    const iv = window.setInterval(tick, 30_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [state.phase, state.active, state.local, state.accounts, ageOf, runSync]);

  // Signed in without Google: while any tab is open, shown or hidden, re-sync quietly
  // once the data in this browser is three minutes old. Hidden tabs have their timers
  // slowed to about once a minute, which this cadence doesn't mind; a phone that froze
  // the tab catches up the moment it's shown again. Tabs of one browser share the
  // stored copy, so only one of them pulls.
  useEffect(() => {
    if (state.phase !== 'ready' || !state.active || !state.local) return;
    const tick = () => {
      const s = stateRef.current;
      const loc = readLocalAccount();
      if (!loc || loc.universityId !== s.active) {
        // Signed out (or someone else signed in) in another tab: this one follows, and shows nothing of the old account meanwhile.
        setState((p) => ({ ...p, phase: 'signed-out', local: false, user: null, accounts: [], active: null, snapshot: null, lastInstructionDay: null, holidays: [], roomChanges: [], sync: IDLE_SYNC }));
        void load(null);
        return;
      }
      if (syncing.current || persisting.current || !navigator.onLine || loc.needsPassword) return;
      // Another tab may have synced meanwhile: show its copy instead of pulling again.
      const stored = loc.snapshot ? new Date(loc.snapshot.syncedAt).getTime() : 0;
      if (stored > (s.snapshot ? new Date(s.snapshot.syncedAt).getTime() : 0)) {
        setState((p) => ({ ...p, snapshot: loc.snapshot, accounts: [localAccountView(loc)] }));
      }
      if (ageOf(loc.snapshot) < LOCAL_AUTO_MS) return;
      let claimed = 0;
      try {
        claimed = Number(localStorage.getItem(LOCAL_AUTO_CLAIM)) || 0;
      } catch {}
      const last = Math.max(lastAuto.current[loc.universityId] ?? 0, claimed);
      if (Date.now() - last < AUTO_RETRY_MS) return;
      lastAuto.current[loc.universityId] = Date.now();
      try {
        localStorage.setItem(LOCAL_AUTO_CLAIM, String(Date.now()));
      } catch {}
      void runSync('auto');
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
    window.addEventListener('online', tick);
    window.addEventListener('pageshow', tick);
    window.addEventListener('storage', onStorage);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', tick);
      window.removeEventListener('pageshow', tick);
      window.removeEventListener('storage', onStorage);
    };
  }, [state.phase, state.active, state.local, ageOf, runSync, load]);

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
  }, [runSync]);

  const stopPersist = useCallback(() => {
    const run = persisting.current;
    if (!run) return;
    run.stop = true;
    run.wake();
    run.abort.abort();
    setState((p) => (p.persist ? { ...p, persist: { ...p.persist, stopping: true } } : p));
  }, []);

  const switchAccount = useCallback(
    async (universityId: string) => {
      if (stateRef.current.local) return; // one account per device without Google
      if (persisting.current) {
        persisting.current.stop = true;
        persisting.current.wake();
        persisting.current.abort.abort();
      }
      write(ACTIVE_KEY, universityId);
      const cache = read<CacheShape>(CACHE_KEY);
      setState((s) => ({ ...s, active: universityId, snapshot: cache?.snapshots[universityId] ?? null, sync: IDLE_SYNC, persist: null }));
      await load(universityId);
    },
    [load],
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
      persistSnapshot(universityId, snapshot);
      ensureSeen(universityId, snapshot);
      setState((s) => ({ ...s, active: universityId, snapshot, sync: synced }));
      await load(universityId);
    },
    [load, persistSnapshot, ensureSeen, enterLocal],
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
        const res = await fetch(api(`/api/erp/accounts?universityId=${encodeURIComponent(universityId)}`), { method: 'DELETE' });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: d.error ?? 'Could not remove that account.' };
        persistSnapshot(universityId, null);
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
    [load, persistSnapshot, signOutLocal],
  );

  const makePrimary = useCallback(
    async (universityId: string) => {
      if (stateRef.current.local) return { ok: true }; // the only account is the primary one
      try {
        const res = await fetch(api('/api/erp/accounts'), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ universityId, primary: true }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: d.error ?? 'Could not change the primary account.' };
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
      const res = await fetch(api('/api/erp/accounts'), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ universityId, label: clean || null }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: d.error ?? 'Could not save the nickname.' };
      if (Array.isArray(d.accounts)) {
        const accounts = d.accounts as AccountView[];
        setState((p) => ({ ...p, accounts }));
        const cache = read<CacheShape>(CACHE_KEY);
        if (cache) {
          cache.accounts = accounts;
          write(CACHE_KEY, cache);
        }
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'You look offline. Try again.' };
    }
  }, []);

  /** A saved semester pick, and whether its sync brought that semester in (the sync's words when it didn't). */
  const pickSynced = useCallback((code: string | null): { ok: true; synced: boolean; error?: string } => {
    if (code === 'synced' || code === 'fresh') return { ok: true, synced: true };
    // Stopped on purpose, or no sync ran at all (null): nothing of this pick's to report.
    const message = code == null || code === 'stopped' ? null : lastSyncMessage.current;
    return { ok: true, synced: false, ...(message ? { error: message } : {}) };
  }, []);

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
        const res = await fetch(api('/api/erp/accounts'), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ universityId: id, term }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: d.error ?? 'Could not change the semester.' };
        if (Array.isArray(d.accounts)) {
          // The sync below reads the term from the ref before React renders the new accounts.
          stateRef.current = { ...stateRef.current, accounts: d.accounts };
          setState((p) => ({ ...p, accounts: d.accounts }));
          const cache = read<CacheShape>(CACHE_KEY);
          if (cache) {
            cache.accounts = d.accounts;
            write(CACHE_KEY, cache);
          }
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
      const res = await fetch(api('/api/erp/accounts'), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ universityId: id, timings: clean.length > 0 ? clean : null }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: d.error ?? 'Could not save the timings.' };
      if (Array.isArray(d.accounts)) {
        const accounts = d.accounts as AccountView[];
        setState((p) => ({ ...p, accounts }));
        const cache = read<CacheShape>(CACHE_KEY);
        if (cache) {
          cache.accounts = accounts;
          write(CACHE_KEY, cache);
        }
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'You look offline. Try again.' };
    }
  }, []);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => {
      const next = { ...s, ...patch };
      // The decimals decide the switch: the two never disagree.
      if (patch.pctDecimals !== undefined) Object.assign(next, decimalsSetting(patch.pctDecimals));
      else if (patch.exactPct !== undefined) Object.assign(next, decimalsSetting(patch.exactPct ? (s.pctDecimals || 2) : 0));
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
    const answer = await prefSaves.current(key, value, {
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
          const cache = read<CacheShape>(CACHE_KEY);
          if (cache) {
            cache[key] = saved as never;
            write(CACHE_KEY, cache);
          }
          return { ok: true, saved };
        } catch {
          return { ok: false, error: 'You look offline. Try again.' };
        }
      },
    });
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
    // Settings go with it, the Feedback answer picked here among them; the theme and any sign-in stay.
    for (const k of [CACHE_KEY, SEEN_KEY, SETTINGS_KEY, LEGACY_KEY, ACTIVE_KEY, 'attenly:calc-drafts', 'attenly:painted', 'attenly:feedback-answer']) write(k, null);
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
  // so its ticks no longer re-render every screen that reads the store.
  const value = useMemo<StoreValue>(
    () => ({
      ...state,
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
    [state, settings, activeAccount, timings, timetable, seen, stale, refresh, forceSync, persistSync, stopPersist, renameAccount, switchAccount, onLinked, removeAccount, makePrimary, setTerm, updateSettings, setLastInstructionDay, setHolidays, setRoomChanges, setTimings, markSeen, clearDevice, signOut],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}
