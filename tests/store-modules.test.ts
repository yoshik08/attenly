/**
 * The pieces taken out of components/store.tsx and components/shell.tsx: what this browser
 * keeps (key names, the settings migrations, the cached copy) and the sync status's words.
 * localStorage and document.cookie are stood in for; nothing here renders.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_KEY,
  CACHE_KEY,
  DEFAULT_SETTINGS,
  DEVICE_KEYS,
  LEGACY_KEY,
  SEEN_KEY,
  SETTINGS_KEY,
  cacheAccounts,
  cacheSnapshot,
  clearRecordCopies,
  freshAt,
  loadSettings,
  ownerCookie,
  patchSettings,
  readActive,
  readCache,
  takeEarlyData,
  write,
} from '../components/store-persistence';
import { termOf } from '../components/store-sync';
import { persistOutcome, syncMeaning } from '../components/sync-words';
import type { ClientSnapshot } from '../lib/db/snapshots';
import type { AccountView } from '../lib/db/users';

class MemoryStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}
const storage = new MemoryStorage();
const g = globalThis as unknown as { localStorage: MemoryStorage; document: { cookie: string }; window?: unknown };
g.localStorage = storage;
g.document = { cookie: '' };
beforeEach(() => {
  storage.clear();
  g.document.cookie = '';
});

const snap = (over: Partial<ClientSnapshot> = {}) => ({ syncedAt: '2026-12-01T10:00:00.000Z', attendance: [], ...over }) as unknown as ClientSnapshot;

test('the keys this browser already holds keep their names', () => {
  assert.equal(SETTINGS_KEY, 'attenly:settings:v2');
  assert.equal(LEGACY_KEY, 'skipwise:v1');
  assert.equal(ACTIVE_KEY, 'attenly-active-account');
  assert.equal(CACHE_KEY, 'attenly:cache:v2');
  assert.equal(SEEN_KEY, 'attenly:seen:v1');
  // P0-25 (integration): Clear this device also drops the Feedback answer picked here.
  assert.deepEqual(DEVICE_KEYS, [
    CACHE_KEY,
    SEEN_KEY,
    SETTINGS_KEY,
    LEGACY_KEY,
    ACTIVE_KEY,
    'attenly:calc-drafts',
    'attenly:painted',
    'attenly:feedback-answer',
  ]);
});

test('settings: nothing saved is the defaults; saved values are read back and cleaned', () => {
  assert.deepEqual(loadSettings(), DEFAULT_SETTINGS);
  write(SETTINGS_KEY, { target: 80, courseTargets: { A: 90, B: 'x', C: 12 }, weights: { L: 100, T: 'no', P: 50, S: 25 }, hideUpNext: true, pctDecimals: 1 });
  const s = loadSettings();
  assert.equal(s.target, 80);
  assert.deepEqual(s.courseTargets, { A: 90, C: 50 }, 'unreadable targets dropped, out-of-range ones clamped');
  assert.deepEqual(s.weights, { L: 100, T: DEFAULT_SETTINGS.weights.T, P: 50, S: 25 });
  assert.equal(s.hideUpNext, true);
  assert.equal(s.haptics, true, 'on for settings saved before it existed');
  assert.deepEqual([s.exactPct, s.pctDecimals], [true, 1]);
});

test('settings: older shapes carry over (the v2 floor, the skipwise key, the one-switch exact percentages)', () => {
  write(SETTINGS_KEY, { thresholds: { safeAt: 75 } });
  assert.equal(loadSettings().target, 75);
  write(SETTINGS_KEY, { thresholds: { safeAt: 85 } });
  assert.equal(loadSettings().target, DEFAULT_SETTINGS.target);
  write(SETTINGS_KEY, { exactPct: true });
  assert.deepEqual([loadSettings().exactPct, loadSettings().pctDecimals], [true, 2]);
  storage.clear();
  write(LEGACY_KEY, { settings: { target: 75 } });
  assert.equal(loadSettings().target, 75);
  storage.setItem(SETTINGS_KEY, '{not json');
  assert.equal(loadSettings().target, 75, 'unreadable settings fall back to the legacy copy');
});

test('settings: the decimals decide the exact-percentages switch', () => {
  const on = patchSettings(DEFAULT_SETTINGS, { exactPct: true });
  assert.deepEqual([on.exactPct, on.pctDecimals], [true, 2]);
  const one = patchSettings(on, { pctDecimals: 1 });
  assert.deepEqual([one.exactPct, one.pctDecimals], [true, 1]);
  const back = patchSettings(patchSettings(one, { exactPct: false }), { exactPct: true });
  assert.deepEqual([back.exactPct, back.pctDecimals], [true, 2], 'off forgets the decimals, as before');
  const keep = patchSettings(one, { exactPct: true });
  assert.equal(keep.pctDecimals, 1, 'switching on while on keeps the decimals');
  assert.deepEqual(patchSettings(one, { pctDecimals: 0 }).exactPct, false);
  assert.equal(patchSettings(DEFAULT_SETTINGS, { target: 75 }).target, 75);
});

test('the active account is a raw id, and only a plain one is believed', () => {
  storage.setItem(ACTIVE_KEY, '2300031234');
  assert.equal(readActive(), '2300031234');
  storage.setItem(ACTIVE_KEY, '"2300031234"');
  assert.equal(readActive(), null);
  write(ACTIVE_KEY, null);
  assert.equal(storage.getItem(ACTIVE_KEY), null);
});

test('the cached copy: snapshots per account, and the account list when there is a copy', () => {
  cacheAccounts([{ universityId: 'A' } as AccountView]);
  assert.equal(readCache(), null, 'no copy, nothing written');
  cacheSnapshot('A', snap());
  assert.deepEqual(Object.keys(readCache()!.snapshots), ['A']);
  assert.deepEqual(readCache()!.accounts, []);
  cacheAccounts([{ universityId: 'A' } as AccountView]);
  assert.equal(readCache()!.accounts[0].universityId, 'A');
  cacheSnapshot('A', null);
  assert.deepEqual(readCache()!.snapshots, {});
});

test('clearing record copies drops only the on-demand sets and Forecast marks', () => {
  for (const k of ['attenly:rec:marks:A', 'attenly:forecast:A', CACHE_KEY, 'attenly:theme']) storage.setItem(k, '1');
  clearRecordCopies();
  assert.deepEqual([...storage.map.keys()].sort(), [CACHE_KEY, 'attenly:theme'].sort());
});

// P0-25 (integration): what this device kept per account goes too; settings, theme and sign-ins stay.
test('clearing record copies also drops Feedback runs and Estimate CGPA copies, nothing else', () => {
  const keep = [CACHE_KEY, SETTINGS_KEY, 'attenly:theme', 'attenly:local:v1', 'attenly:feedback-answer'];
  const drop = ['attenly:feedback:v1:A', 'attenly:estimate:v1:A', 'attenly:estimate-term:v1:A', 'attenly:rec:fees:B', 'attenly:forecast:B'];
  for (const k of [...keep, ...drop]) storage.setItem(k, '1');
  clearRecordCopies();
  assert.deepEqual([...storage.map.keys()].sort(), [...keep].sort());
});

test('removing one account drops that account’s copies and nobody else’s', () => {
  const mine = ['attenly:rec:v1:9900000001:marks', 'attenly:forecast:9900000001:30:2', 'attenly:estimate:v1:9900000001', 'attenly:feedback:v1:9900000001'];
  const theirs = ['attenly:rec:v1:99000000012:marks', 'attenly:estimate:v1:9900000002', 'attenly:theme'];
  for (const k of [...mine, ...theirs]) storage.setItem(k, '1');
  clearRecordCopies('9900000001');
  assert.deepEqual([...storage.map.keys()].sort(), [...theirs].sort());
});

test('freshness: a partial sync is as old as its last read of attendance', () => {
  assert.equal(freshAt(snap()), Date.parse('2026-12-01T10:00:00.000Z'));
  assert.equal(freshAt(snap({ attendanceSyncedAt: '2026-11-30T09:00:00.000Z' })), Date.parse('2026-11-30T09:00:00.000Z'));
  assert.equal(freshAt(snap({ attendanceSyncedAt: null })), 0, 'never read: as old as can be');
});

test('the owner cookie is read as a hex hash, anything else is no owner', () => {
  g.document.cookie = 'a=b; attenly-owner=34178f6ce80542ac; c=d';
  assert.equal(ownerCookie(), '34178f6ce80542ac');
  g.document.cookie = 'attenly-owner=<script>';
  assert.equal(ownerCookie(), null);
});

test('the early /api/data response is used once, only for the same account and while recent', async () => {
  const w = { __attenlyEarly: undefined as unknown } as { __attenlyEarly?: { account: string | null; at: number; res: Promise<{ ok: boolean; d: unknown }> } };
  g.window = w;
  try {
    const res = Promise.resolve({ ok: true, d: {} });
    w.__attenlyEarly = { account: 'A', at: Date.now(), res };
    assert.equal(takeEarlyData('B'), null, 'another account');
    assert.equal(w.__attenlyEarly, undefined, 'taken even when not used');
    w.__attenlyEarly = { account: 'A', at: Date.now() - 16_000, res };
    assert.equal(takeEarlyData('A'), null, 'too old');
    w.__attenlyEarly = { account: 'A', at: Date.now(), res };
    assert.equal(takeEarlyData('A'), res);
    assert.equal(takeEarlyData('A'), null, 'only once');
  } finally {
    delete g.window;
  }
});

test('two syncs are the same only for the same account and term', () => {
  const accounts = [
    { universityId: 'A', term: null },
    { universityId: 'B', term: { academicyear: '30', semesterid: '2' } },
  ] as unknown as AccountView[];
  assert.equal(termOf({ local: false, accounts, active: 'A' }), JSON.stringify(['A', '']));
  assert.equal(termOf({ local: false, accounts, active: 'B' }), JSON.stringify(['B', { academicyear: '30', semesterid: '2' }]));
  assert.notEqual(termOf({ local: false, accounts, active: 'A' }), termOf({ local: false, accounts: [{ universityId: 'A' } as AccountView], active: 'B' }));
});

test('the sync status in words', () => {
  assert.deepEqual(syncMeaning('erp_slow'), { text: 'ERP slow, showing last sync', tone: 'condonation' });
  assert.deepEqual(syncMeaning('rate_limited'), { text: 'ERP busy, showing last sync', tone: 'condonation' });
  assert.deepEqual(syncMeaning('offline'), { text: 'You’re offline', tone: 'condonation' });
  assert.deepEqual(syncMeaning('bad_captcha'), { text: 'ERP captcha unreadable', tone: 'detained' });
  assert.deepEqual(syncMeaning('something new'), { text: 'Sync failed', tone: 'detained' });
  const done = (code: string | null, stopped = false) => ({ code, stopped, at: 0, tookMs: 83_400 });
  assert.deepEqual(persistOutcome(done('synced')), { text: 'Synced. The ERP took 1:23.', tone: 'safe' });
  assert.equal(persistOutcome(done(null, true)).text, 'Stopped waiting after 1:23. If the ERP answers later, it still gets saved.');
  assert.equal(persistOutcome(done('erp_slow')).tone, 'detained');
  assert.equal(persistOutcome(done('needs_password')).text, 'The ERP wants your password again.');
});
