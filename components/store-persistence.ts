/**
 * What the store keeps in this browser: settings, the cached copy that paints before the
 * network answers, the change-badge baseline, the shown account, and the on-demand records
 * other screens keep. Key names and shapes are what earlier versions wrote: never rename
 * them, or every device loses its copy (and its settings) on the next visit.
 */
import { DEFAULT_TARGET, DEFAULT_TCBR, DEFAULT_WEIGHTS, cleanTarget, type CourseTargets, type PctDecimals } from '@/lib/math';
import type { ClientSnapshot } from '@/lib/db/snapshots';
import type { AccountView } from '@/lib/db/users';
import type { Holiday, RoomChange } from '@/lib/prefs';
import type { Settings, StoreState } from './store-types';

export const SETTINGS_KEY = 'attenly:settings:v2';
export const LEGACY_KEY = 'skipwise:v1';
export const ACTIVE_KEY = 'attenly-active-account';
export const CACHE_KEY = 'attenly:cache:v2';
export const SEEN_KEY = 'attenly:seen:v1';
/** Set by /api/data (lib/owner.ts): a hash naming the Google user this browser is signed in as. */
const OWNER_COOKIE = 'attenly-owner';
/**
 * Other screens' own keys, dropped by Settings → Clear this device. Settings go with it, the
 * Feedback answer picked here among them; the theme and any sign-in stay.
 */
export const DEVICE_KEYS = [CACHE_KEY, SEEN_KEY, SETTINGS_KEY, LEGACY_KEY, ACTIVE_KEY, 'attenly:calc-drafts', 'attenly:painted', 'attenly:feedback-answer'];

export function ownerCookie(): string | null {
  try {
    const m = new RegExp(`(?:^|;\\s*)${OWNER_COOKIE}=([0-9a-f]+)`).exec(document.cookie);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export const DEFAULT_SETTINGS: Settings = {
  target: DEFAULT_TARGET,
  courseTargets: {},
  weights: DEFAULT_WEIGHTS,
  tcbr: DEFAULT_TCBR,
  hideUpNext: false,
  haptics: true,
  exactPct: false,
  pctDecimals: 0,
};

/** Settings → Exact percentages as both fields: the decimals and whether any are shown. */
export function decimalsSetting(d: PctDecimals): Pick<Settings, 'exactPct' | 'pctDecimals'> {
  return { exactPct: d > 0, pctDecimals: d };
}

export function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
/** The active account id is a raw string (as the previous version stored it), not JSON. */
export function readActive(): string | null {
  try {
    const v = localStorage.getItem(ACTIVE_KEY);
    return v && /^[A-Za-z0-9]+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
export function write(key: string, value: unknown) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  } catch {
    /* storage full or blocked: the app still works, it just won't remember */
  }
}

/** On-demand ERP sets this device keeps (components/records.tsx): dropped with the rest of the device's data. */
export const ACCOUNT_COPIES = ['attenly:rec:', 'attenly:forecast:', 'attenly:feedback:v1:', 'attenly:estimate:v1:', 'attenly:estimate-term:v1:'];

/** Drops every account's copies, or with `universityId` only that account's (it was removed). */
export function clearRecordCopies(universityId?: string) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      // Also what this device kept per account: Forecast's saved marks (lib/forecast.ts),
      // the last Feedback run (app/feedback/page.tsx) and Estimate CGPA's bars, credits and
      // picked term (components/estimate-cgpa.tsx).
      const prefix = k ? ACCOUNT_COPIES.find((p) => k.startsWith(p)) : undefined;
      if (!k || !prefix) continue;
      // The account follows the prefix (and the shape's version, "v1:", where the prefix leaves it out).
      const [owner] = k.slice(prefix.length).replace(/^v\d+:/, '').split(':');
      if (universityId === undefined || owner === universityId) localStorage.removeItem(k);
    }
  } catch {
    /* storage blocked: nothing was kept */
  }
}

export function loadSettings(): Settings {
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
    haptics: s.haptics !== false,
    // Before 1 and 2 decimals, Exact percentages was one switch that meant two.
    ...decimalsSetting(s.pctDecimals === 1 || s.pctDecimals === 2 || s.pctDecimals === 0 ? s.pctDecimals : s.exactPct === true ? 2 : 0),
  };
}

/** The settings after `patch`, as Settings applies it (the decimals decide the switch: the two never disagree). */
export function patchSettings(s: Settings, patch: Partial<Settings>): Settings {
  const next = { ...s, ...patch };
  if (patch.pctDecimals !== undefined) Object.assign(next, decimalsSetting(patch.pctDecimals));
  else if (patch.exactPct !== undefined) Object.assign(next, decimalsSetting(patch.exactPct ? s.pctDecimals || 2 : 0));
  return next;
}

export interface CacheShape {
  /** The Google user the copy belongs to (lib/owner.ts); the cache paints only for that user. */
  owner?: string;
  user: StoreState['user'];
  accounts: AccountView[];
  snapshots: Record<string, ClientSnapshot>;
  lastInstructionDay?: string | null;
  holidays?: Holiday[];
  roomChanges?: RoomChange[];
}

export function readCache(): CacheShape | null {
  return read<CacheShape>(CACHE_KEY);
}

/** Puts an account's snapshot into the cached copy, or takes it out with null. */
export function cacheSnapshot(universityId: string, snapshot: ClientSnapshot | null) {
  const cache = readCache() ?? { user: null, accounts: [], snapshots: {} };
  if (snapshot) cache.snapshots[universityId] = snapshot;
  else delete cache.snapshots[universityId];
  write(CACHE_KEY, cache);
}

/** The server's new list of accounts, into the cached copy (if there is one). */
export function cacheAccounts(accounts: AccountView[]) {
  const cache = readCache();
  if (cache) {
    cache.accounts = accounts;
    write(CACHE_KEY, cache);
  }
}

/** What /api/data answered: the body is the route's JSON, read field by field by the store. */
export type Loaded = { ok: boolean; d: Awaited<ReturnType<Response['json']>> };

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
export function takeEarlyData(account: string | null): Promise<Loaded> | null {
  if (typeof window === 'undefined') return null;
  const early = window.__attenlyEarly;
  window.__attenlyEarly = undefined;
  if (!early || early.account !== account || Date.now() - early.at > 15_000) return null;
  return early.res;
}

/** When a snapshot's data was last all read: one rule with the server's sync (lib/freshness.ts). */
export { freshAt } from '@/lib/freshness';
