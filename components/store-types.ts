import type { CourseTargets, PctDecimals, Target, TcbrSettings, Weights } from '@/lib/math';
import type { ClientSnapshot } from '@/lib/db/snapshots';
import type { AccountView } from '@/lib/db/users';
import type { Dataset } from '@/lib/erp/full-sync';
import type { SeenCounts } from '@/lib/insights';
import type { Holiday, RoomChange } from '@/lib/prefs';
import type { PeriodTime, Timings } from '@/lib/timings';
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
  /** Settings → Vibration: a short buzz when a tap changes something (Android). On by default. */
  haptics: boolean;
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

export type Phase = 'boot' | 'signed-out' | 'ready' | 'error';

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

export interface StoreState {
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

/** The sync status alone: what changes when a sync starts, ends or waits, with no new data. */
export interface SyncStatus {
  sync: SyncState;
  /** Force sync, while it runs and after it ends (until the next sync). */
  persist: PersistState | null;
}

/** Everything the store holds except the sync status (useStoreData). */
export interface StoreData extends Omit<StoreState, keyof SyncStatus> {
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

/** The whole store (useStore): its data and the sync status. */
export interface StoreValue extends StoreData, SyncStatus {}
