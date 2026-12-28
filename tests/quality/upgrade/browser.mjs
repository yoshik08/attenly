/**
 * Upgrade and rollback in the browser: what a signed-in person has (session cookie, this
 * browser's storage, their documents) carried from one build to another, both ways.
 *
 *   node tests/quality/upgrade/browser.mjs --base CHECKOUT --head CHECKOUT [--json out.json]
 *
 * Both checkouts need a production build for the local stack's address:
 *   NEXTAUTH_URL=http://localhost:3200/attenly/api/auth npm run build
 *
 * One disposable MongoDB (mongodb-memory-server), the mock ERP on localhost behind a counting
 * proxy, one set of synthetic secrets shared by both builds (as two deployments of one app
 * share them). Steps:
 *
 *   1. base: two Google users and one person signed in without Google make their state through
 *      the UI (links, a nickname, a semester pick, a holiday, settings, theme, Forecast marks).
 *   2. head (upgrade): the same browsers and database. Nobody is signed out; every account,
 *      pick, preference and setting is still there; this browser's storage is unchanged by
 *      loading; loading writes nothing to the database; a sync runs with the stored login.
 *      A sync with every dataset failing, and one with CGPA and fees failing, keep stored data.
 *   3. base again (rollback): the same checks against what head left behind.
 *
 * ERP requests made by the same scripted sync are recorded on each build and compared.
 * Nothing leaves localhost; no real credential is used.
 */
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, BSON } from 'mongodb';
import { chromium } from 'playwright';
import { encode } from 'next-auth/jwt';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const BASE = resolve(opt('base', ROOT));
const HEAD = resolve(opt('head', ROOT));
const APP_PORT = 3200;
const MOCK_PORT = 4230;
const PROXY_PORT = 4231;
const APP = `http://localhost:${APP_PORT}/attenly`;

const busy = await fetch(`http://localhost:${APP_PORT}/`).then(
  () => true,
  () => false,
);
if (busy) throw new Error(`port ${APP_PORT} is in use`);

process.env.MONGOMS_VERSION ??= '7.0.24';
const mongo = await MongoMemoryServer.create();
const mongoUri = mongo.getUri();
const client = await MongoClient.connect(mongoUri);
const db = client.db('skipwise');

const mock = spawn(process.execPath, [join(ROOT, 'tests/mock-erp/server.mjs'), String(MOCK_PORT)], { stdio: 'ignore' });
/** Every request the app makes to the ERP, in order: `METHOD r=route`. */
let erpLog = [];
const proxy = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  erpLog.push(`${req.method} ${u.searchParams.get('r') ?? u.pathname}`);
  const up = httpRequest({ host: '127.0.0.1', port: MOCK_PORT, path: req.url, method: req.method, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => res.writeHead(502).end());
  req.pipe(up);
});
await new Promise((ok) => proxy.listen(PROXY_PORT, '127.0.0.1', ok));
for (let i = 0; i < 50; i++) {
  if (
    await fetch(`http://localhost:${MOCK_PORT}/__mock/state`).then(
      () => true,
      () => false,
    )
  )
    break;
  await new Promise((r) => setTimeout(r, 100));
}
const control = (knobs) => fetch(`http://localhost:${MOCK_PORT}/__mock/control`, { method: 'POST', body: JSON.stringify({ knobs }) }).then((r) => r.json());

const secrets = { NEXTAUTH_SECRET: randomBytes(32).toString('hex'), SESSION_SECRET: randomBytes(32).toString('hex') };
const env = {
  ...process.env,
  ...secrets,
  MONGODB_URI: mongoUri,
  ERP_BASE: `http://localhost:${PROXY_PORT}`,
  PROGRAM_SITE_URL: `http://localhost:${PROXY_PORT}/__program/y{batch}btech/`,
  STAFF_PHOTOS_URL: `http://localhost:${PROXY_PORT}/__staff/`,
  NEXTAUTH_URL: `${APP}/api/auth`,
  GOOGLE_CLIENT_ID: 'local-test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'local-test-secret',
  CRON_SECRET: randomBytes(16).toString('hex'),
  NEXT_TELEMETRY_DISABLED: '1',
};

async function startApp(cwd) {
  const app = spawn(process.execPath, [join(cwd, 'node_modules/next/dist/bin/next'), 'start', '-p', String(APP_PORT)], {
    cwd,
    env,
    stdio: 'ignore',
    detached: true,
  });
  for (let i = 0; i < 240; i++) {
    if (
      await fetch(`${APP}/privacy`).then(
        (r) => r.ok,
        () => false,
      )
    ) {
      return (signal = 'SIGTERM') => {
        try {
          process.kill(-app.pid, signal);
        } catch {}
      };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  process.kill(-app.pid, 'SIGTERM');
  throw new Error(`next start in ${cwd} did not answer`);
}
async function stopApp(stop) {
  stop();
  for (let i = 0; i < 160; i++) {
    if (
      !(await fetch(`${APP}/privacy`, { signal: AbortSignal.timeout(1000) }).then(
        () => true,
        () => false,
      ))
    )
      return;
    if (i === 80) stop('SIGKILL');
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('app did not stop');
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
const users = {
  g1: { sub: 'google-upgrade-1', name: 'Upgrade One', email: 'one@example.com' },
  g2: { sub: 'google-upgrade-2', name: 'Upgrade Two', email: 'two@example.com' },
};
for (const u of Object.values(users))
  u.cookie = await encode({ token: { sub: u.sub, name: u.name, email: u.email, picture: null }, secret: secrets.NEXTAUTH_SECRET });

const errors = [];
const results = { steps: [], erp: {} };
const step = (name) => {
  results.steps.push(name);
  console.log(`ok - ${name}`);
};

async function open(state, user) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ...(state ? { storageState: state } : {}), timezoneId: 'Asia/Kolkata' });
  if (user && !state)
    await ctx.addCookies([{ name: 'next-auth.session-token', value: users[user].cookie, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${user ?? 'local'}: ${e.message}`));
  return { ctx, page };
}
/** Waits for a course card; on a timeout, says what the page showed instead. */
async function course(page, name, timeout = 30_000) {
  try {
    await page.getByRole('article', { name }).waitFor({ timeout });
  } catch (e) {
    const shown = await page
      .locator('main')
      .innerText()
      .catch(() => '(no main)');
    const snaps = await db
      .collection('snapshots')
      .find({}, { projection: { googleId: 1, universityId: 1, term: 1, syncedAt: 1, attendanceSyncedAt: 1 } })
      .toArray();
    const us = await db
      .collection('users')
      .find({}, { projection: { googleId: 1, accounts: 1 } })
      .toArray();
    console.error('snapshots', JSON.stringify(snaps), '\nusers', JSON.stringify(us), '\nerp', JSON.stringify(erpLog.slice(-30)));
    throw new Error(`no "${name}" on ${page.url()}; the page showed:\n${shown.slice(0, 1500)}`, { cause: e });
  }
}
async function fillLogin(page, id, password) {
  await page.waitForFunction(() => {
    const el = document.querySelector('input[id^="cap-"]');
    return el && el.value.length > 0;
  });
  if (id) await page.getByLabel('University ID', { exact: true }).fill(id);
  await page.getByLabel('ERP password', { exact: true }).fill(password);
}
const storageOf = (page) =>
  page.evaluate(() => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      out[k] = localStorage.getItem(k);
    }
    return out;
  });
/** The database as extended JSON, one string per document, keyed by collection and _id. */
async function dump() {
  const out = {};
  for (const { name } of await db.listCollections().toArray()) {
    for (const d of await db.collection(name).find().toArray()) out[`${name}/${String(d._id)}`] = BSON.EJSON.stringify(d, { relaxed: false });
  }
  return out;
}
function diffDump(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => a[k] !== b[k]).sort();
}
const ofUser = (key, docs, sub) => {
  const d = docs[key];
  return d ? d.includes(`"${sub}"`) : false;
};

/* ------------------------------------------------------------------ */
/* 1. State made by the base build                                      */
/* ------------------------------------------------------------------ */
let stop = await startApp(BASE);
const states = {};
{
  // g1: two ERP accounts (one named), a semester picked, a holiday, device settings, Forecast marks.
  const { ctx, page } = await open(null, 'g1');
  await page.goto(APP);
  await page.getByRole('heading', { name: 'Link your ERP account' }).waitFor();
  await fillLogin(page, '9900000001', 'kl-test-pass');
  await page.getByRole('button', { name: 'Link and sync' }).click();
  await course(page, 'Operating Systems', 60_000);
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('button', { name: 'Link another ERP account' }).click();
  const sheet = page.getByRole('dialog', { name: 'Link another ERP account' });
  await fillLogin(page, '9900000002', 'other-pass-2');
  await sheet.getByLabel('Name for this account').fill('Sibling');
  await sheet.getByRole('button', { name: 'Link and sync' }).click();
  await course(page, 'Electrical Machines', 60_000);
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('button', { name: /^9900000001/ }).click();
  await course(page, 'Operating Systems');
  // A semester picked for the first account.
  await page.getByRole('button', { name: 'Change' }).first().click();
  const panel = page.getByRole('group', { name: 'Change semester' });
  await panel.getByLabel('Academic year').selectOption({ label: '2025-2026' });
  await panel.getByLabel('Semester', { exact: true }).selectOption({ label: 'Odd Sem' });
  await panel.getByRole('button', { name: 'Show Odd Sem 2025-2026' }).click();
  await course(page, 'Computer Organization', 60_000);
  // A holiday, saved to the account.
  await page.goto(`${APP}/holidays`);
  await page.getByLabel('Name').fill('Upgrade break');
  await page.getByLabel('First day').fill('2027-01-05');
  await page.getByLabel('Last day').fill('2027-01-06');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/prefs') && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: /^Add / }).click();
  assert.equal((await saved).status(), 200);
  // Device settings: a target preset, one decimal, light theme.
  await page.goto(`${APP}/settings`);
  await page.getByRole('tablist', { name: 'Target attendance' }).getByRole('tab', { name: /^75%/ }).click();
  await page.locator('#exact').getByRole('tab', { name: '1 decimal' }).click();
  await page.locator('#theme').getByRole('tab', { name: 'Light' }).click();
  // Forecast: days marked absent, kept on this device.
  await page.goto(`${APP}/forecast`);
  await page.getByRole('heading', { name: 'Forecast' }).waitFor();
  await page.getByRole('button', { name: 'Mark absent' }).click();
  await page.waitForTimeout(500);
  await page.goto(APP);
  await course(page, 'Computer Organization');
  states.g1 = await ctx.storageState();
  await ctx.close();
}
{
  // g2: the same ERP account as g1's first, under another Google user.
  const { ctx, page } = await open(null, 'g2');
  await page.goto(APP);
  await page.getByRole('heading', { name: 'Link your ERP account' }).waitFor();
  await fillLogin(page, '9900000001', 'kl-test-pass');
  await page.getByRole('button', { name: 'Link and sync' }).click();
  await course(page, 'Operating Systems', 60_000);
  states.g2 = await ctx.storageState();
  await ctx.close();
}
{
  // Signed in without Google: everything in this browser.
  const { ctx, page } = await open(null, null);
  await page.goto(APP);
  await page.getByRole('button', { name: 'Sign in without Google' }).click();
  const sheet = page.getByRole('dialog', { name: 'Sign in without Google' });
  await fillLogin(page, '9900000002', 'other-pass-2');
  await sheet.getByRole('button', { name: 'Sign in', exact: true }).click();
  await course(page, 'Electrical Machines', 60_000);
  await page.waitForTimeout(1500);
  states.local = await ctx.storageState();
  await ctx.close();
}
step('base: state made through the UI (2 Google users, 3 links, 1 local sign-in)');

/**
 * What every build must show for the state above, and that loading changes neither this
 * browser's storage nor the database. Returns the storage states after the checks.
 */
/**
 * Moves each account's snapshots in time so its newest was synced `ageMs` ago. Every copy of one
 * account moves by the same amount, so which one is newest never changes (equal times would
 * leave "the latest snapshot" to chance).
 */
async function shiftSnapshots(filter, ageMs) {
  const docs = await db
    .collection('snapshots')
    .find(filter, { projection: { googleId: 1, universityId: 1, syncedAt: 1, attendanceSyncedAt: 1 } })
    .toArray();
  const groups = new Map();
  for (const d of docs) {
    const k = `${d.googleId}|${d.universityId}`;
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  for (const group of groups.values()) {
    const delta = Date.now() - ageMs - Math.max(...group.map((d) => new Date(d.syncedAt).getTime()));
    for (const d of group) {
      const set = { syncedAt: new Date(new Date(d.syncedAt).getTime() + delta) };
      if (d.attendanceSyncedAt instanceof Date) set.attendanceSyncedAt = new Date(d.attendanceSyncedAt.getTime() + delta);
      await db.collection('snapshots').updateOne({ _id: d._id }, { $set: set });
    }
  }
}

/**
 * Makes every copy count as just synced (database and this browser's local sign-in), so the
 * three-minute quiet re-sync can't run in the middle of a check.
 */
async function freshen() {
  await shiftSnapshots({}, 0);
  const now = Date.now();
  for (const o of states.local.origins) {
    for (const e of o.localStorage) {
      if (e.name === 'attenly:local:auto') e.value = String(now);
      if (e.name !== 'attenly:local:v1') continue;
      const a = JSON.parse(e.value);
      if (a.snapshot) {
        const delta = now - Date.parse(a.snapshot.syncedAt);
        a.snapshot.syncedAt = new Date(now).toISOString();
        if (a.snapshot.attendanceSyncedAt) a.snapshot.attendanceSyncedAt = new Date(Date.parse(a.snapshot.attendanceSyncedAt) + delta).toISOString();
      }
      e.value = JSON.stringify(a);
    }
  }
}

async function checkAll(label) {
  await freshen();
  const before = await dump();
  const out = {};
  // g1
  {
    const { ctx, page } = await open(states.g1, 'g1');
    const stored = Object.fromEntries(states.g1.origins.flatMap((o) => o.localStorage.map((e) => [e.name, e.value])));
    const calls = [];
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname;
      if (p.startsWith('/attenly/api/')) calls.push(p);
    });
    await page.goto(APP);
    await course(page, 'Computer Organization', 30_000);
    assert.equal(await page.getByRole('heading', { name: 'Your KL attendance, without the ERP.' }).count(), 0, `${label}: g1 still signed in`);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light', `${label}: theme kept`);
    const now = await storageOf(page);
    for (const k of ['attenly:settings:v2', 'attenly:theme', 'attenly-active-account']) assert.equal(now[k], stored[k], `${label}: ${k} unchanged by loading`);
    for (const k of Object.keys(stored).filter((k) => k.startsWith('attenly:forecast:'))) assert.equal(now[k], stored[k], `${label}: ${k} unchanged`);
    assert.ok(
      Object.keys(stored).some((k) => k.startsWith('attenly:forecast:')),
      'forecast marks were saved by base',
    );
    const settings = JSON.parse(now['attenly:settings:v2']);
    assert.equal(settings.target, 75, `${label}: target kept`);
    assert.equal(settings.pctDecimals, 1, `${label}: one decimal kept`);
    assert.ok(
      calls.every((c) => !c.includes('/hard-sync')),
      `${label}: no sync on a fresh load (${calls.join(', ')})`,
    );
    // Both linked accounts, the nickname, switching.
    await page.getByRole('button', { name: /^Account/ }).click();
    await page.getByRole('button', { name: /Sibling/ }).click();
    await course(page, 'Electrical Machines');
    await page.getByRole('button', { name: /^Account/ }).click();
    await page.getByRole('button', { name: /^9900000001/ }).click();
    await course(page, 'Computer Organization');
    await page.goto(`${APP}/holidays`);
    await page.getByRole('button', { name: /Remove Upgrade break/ }).waitFor();
    await page.goto(`${APP}/forecast`);
    await page.getByRole('heading', { name: 'Forecast' }).waitFor();
    out.g1 = await ctx.storageState();
    await ctx.close();
  }
  // g2
  {
    const { ctx, page } = await open(states.g2, 'g2');
    await page.goto(APP);
    await course(page, 'Operating Systems', 30_000);
    assert.equal(await page.getByRole('article', { name: 'Computer Organization' }).count(), 0, `${label}: g1's semester pick is not g2's`);
    out.g2 = await ctx.storageState();
    await ctx.close();
  }
  // local
  {
    const { ctx, page } = await open(states.local, null);
    const stored = Object.fromEntries(states.local.origins.flatMap((o) => o.localStorage.map((e) => [e.name, e.value])));
    await page.goto(APP);
    await course(page, 'Electrical Machines', 30_000);
    const now = await storageOf(page);
    assert.equal(now['attenly:local:v1'], stored['attenly:local:v1'], `${label}: the local sign-in is read as stored`);
    out.local = await ctx.storageState();
    await ctx.close();
  }
  const after = await dump();
  assert.deepEqual(diffDump(before, after), [], `${label}: loading wrote nothing to the database`);
  step(
    `${label}: signed in, accounts, nickname, picked semester, holiday, settings, theme, Forecast marks, local sign-in all read; storage and database unchanged by loading`,
  );
  return out;
}

/** A Sync now on g1's first account and on the local sign-in: works with the stored logins; only that account's documents change. */
async function syncs(label) {
  await freshen();
  const { ctx, page } = await open(states.g1, 'g1');
  await page.goto(APP);
  await course(page, 'Computer Organization', 30_000);
  // Old on the server only now, so this Sync now (not a quiet one on load) reaches the ERP.
  await shiftSnapshots({ googleId: users.g1.sub }, 10 * 60_000);
  const before = await dump();
  erpLog = [];
  await page.getByRole('button', { name: /Synced|Not synced/ }).click();
  const status = page.getByRole('dialog', { name: 'Sync status' });
  const synced = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'));
  await status.getByRole('button', { name: 'Sync now' }).click();
  const code = (await (await synced).json()).code;
  assert.ok(code === 'synced' || code === 'fresh', `${label}: g1 sync answered ${code}`);
  results.erp[`${label}: g1 Sync now (${code})`] = [...erpLog];
  await page.keyboard.press('Escape');
  states.g1 = await ctx.storageState();
  await ctx.close();
  const after = await dump();
  const changed = diffDump(before, after);
  for (const k of changed)
    assert.ok(
      ofUser(k, after, users.g1.sub) || ofUser(k, before, users.g1.sub) || k.startsWith('locks/') || k.startsWith('erpSessions/'),
      `${label}: only g1's documents change (${k})`,
    );
  for (const k of Object.keys(before).filter((k) => ofUser(k, before, users.g2.sub))) assert.equal(after[k], before[k], `${label}: g2's ${k} byte-identical`);

  // Without Google: a Sync now opens the sealed login made by the other build.
  const l = await open(states.local, null);
  await l.page.goto(APP);
  await course(l.page, 'Electrical Machines', 30_000);
  erpLog = [];
  await l.page.getByRole('button', { name: /Synced|Not synced/ }).click();
  const ls = l.page.waitForResponse((r) => r.url().endsWith('/api/local/sync'));
  await l.page.getByRole('dialog', { name: 'Sync status' }).getByRole('button', { name: 'Sync now' }).click();
  const lcode = (await (await ls).json()).code;
  assert.equal(lcode, 'synced', `${label}: local sync with the stored sealed login`);
  results.erp[`${label}: local Sync now`] = [...erpLog];
  await l.page.keyboard.press('Escape');
  states.local = await l.ctx.storageState();
  await l.ctx.close();
  step(`${label}: Sync now with stored logins (Google ${code}, local ${lcode}); only g1's documents changed, g2's byte-identical`);
}

/** Failed reads keep what is stored: every dataset failing, then CGPA and fees failing. */
async function failures(label) {
  const snapsOf = async () => db.collection('snapshots').find({ googleId: users.g1.sub, universityId: '9900000001' }).sort({ _id: 1 }).toArray();
  const doSync = async () => {
    await freshen();
    const { ctx, page } = await open(states.g1, 'g1');
    await page.goto(APP);
    await course(page, 'Computer Organization', 30_000);
    // Stale on the server, so Sync now pulls instead of answering "fresh".
    await shiftSnapshots({ googleId: users.g1.sub }, 10 * 60_000);
    await page.getByRole('button', { name: /Synced|Not synced/ }).click();
    const synced = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'), { timeout: 120_000 });
    await page
      .getByRole('dialog', { name: 'Sync status' })
      .getByRole('button', { name: /Sync now|Try again/ })
      .click();
    const d = await (await synced).json();
    await page.keyboard.press('Escape');
    // Still shows the stored numbers.
    await course(page, 'Computer Organization');
    await ctx.close();
    return d;
  };
  const all = ['attendance', 'timetable', 'internals', 'results', 'cgpa', 'fees', 'registers'];
  const before = await snapsOf();
  await control({ failDatasets: all });
  const d1 = await doSync();
  const after1 = await snapsOf();
  for (const [i, s] of before.entries()) {
    for (const f of ['attendance', 'timetable', 'cgpaRows', 'feeOrders', 'classes'])
      assert.deepEqual(after1[i][f], s[f], `${label}: every dataset failing keeps ${f} (${d1.code})`);
  }
  await control({ failDatasets: ['cgpa', 'fees'] });
  const d2 = await doSync();
  const after2 = await snapsOf();
  const latest = after2.reduce((a, b) => (new Date(a.syncedAt) > new Date(b.syncedAt) ? a : b));
  const prevLatest = before.reduce((a, b) => (new Date(a.syncedAt) > new Date(b.syncedAt) ? a : b));
  assert.ok(latest.cgpaRows.length > 0 && latest.cgpaRows.length === prevLatest.cgpaRows.length, `${label}: CGPA kept when its read fails (${d2.code})`);
  assert.deepEqual(latest.feeOrders, prevLatest.feeOrders, `${label}: fee orders kept when their read fails`);
  assert.ok(latest.attendance.length > 0, `${label}: attendance read`);
  await control({ failDatasets: [] });
  step(`${label}: all datasets failing (${d1.code}) and CGPA+fees failing (${d2.code}) keep the stored data`);
}

/**
 * Moments the stored state must survive: an account switch while a slow sync is out, going
 * offline and back, quick reloads, and a session cookie that no longer verifies. Returns what
 * each showed, so the two builds can be compared.
 */
async function scenarios(label) {
  await freshen();
  const seen = {};
  const docsBefore = await dump();
  // Switch accounts while a slow sync of the first is out: the answer must not land on the second.
  {
    const { ctx, page } = await open(states.g1, 'g1');
    await page.goto(APP);
    await course(page, 'Computer Organization');
    await shiftSnapshots({ googleId: users.g1.sub }, 10 * 60_000);
    await control({ registerDelayMs: 4000 });
    await page.getByRole('button', { name: /Synced|Not synced/ }).click();
    const answered = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'), { timeout: 120_000 });
    await page.getByRole('dialog', { name: 'Sync status' }).getByRole('button', { name: 'Sync now' }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Account/ }).click();
    await page.getByRole('button', { name: /Sibling/ }).click();
    await course(page, 'Electrical Machines');
    const code = (await (await answered).json()).code;
    await page.waitForTimeout(1000);
    assert.equal(
      await page.getByRole('article', { name: 'Computer Organization' }).count(),
      0,
      `${label}: the first account's late answer is not shown for the second`,
    );
    await course(page, 'Electrical Machines');
    await page.getByRole('button', { name: /^Account/ }).click();
    await page.getByRole('button', { name: /^9900000001/ }).click();
    await course(page, 'Computer Organization');
    await control({ registerDelayMs: 0 });
    seen.switchDuringSync = `answer ${code}; second account kept its own data`;
    // Offline: Sync now says so and keeps the numbers; back online it syncs.
    await ctx.setOffline(true);
    await page.getByRole('button', { name: /Synced|Not synced|Try again/ }).click();
    const status = page.getByRole('dialog', { name: 'Sync status' });
    await status.getByRole('button', { name: /Sync now|Try again/ }).click();
    await status.getByText(/You look offline/).waitFor();
    await course(page, 'Computer Organization');
    await ctx.setOffline(false);
    await shiftSnapshots({ googleId: users.g1.sub }, 10 * 60_000);
    const back = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'), { timeout: 120_000 });
    await status.getByRole('button', { name: /Sync now|Try again/ }).click();
    seen.offline = `offline message shown, data kept; back online: ${(await (await back).json()).code}`;
    await page.keyboard.press('Escape');
    // Quick reloads.
    for (let i = 0; i < 3; i++) await page.reload({ waitUntil: 'domcontentloaded' });
    await course(page, 'Computer Organization');
    seen.reloads = 'three quick reloads: data shown';
    states.g1 = await ctx.storageState();
    await ctx.close();
  }
  // A session cookie that no longer verifies (expired or from another secret): signed out, nothing of g1 shown.
  {
    const bad = JSON.parse(JSON.stringify(states.g1));
    for (const c of bad.cookies) if (c.name === 'next-auth.session-token') c.value = `${c.value.slice(0, -8)}AAAAAAAA`;
    const { ctx, page } = await open(bad, 'g1');
    await page.goto(APP);
    await page.getByRole('heading', { name: 'Your KL attendance, without the ERP.' }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1000);
    const leaked = await page.getByRole('article').count();
    assert.equal(leaked, 0, `${label}: a session that doesn't verify shows no course data`);
    seen.badSession = `gate shown, ${leaked} course cards`;
    await ctx.close();
  }
  const docsAfter = await dump();
  for (const k of Object.keys(docsBefore).filter((k) => ofUser(k, docsBefore, users.g2.sub)))
    assert.equal(docsAfter[k], docsBefore[k], `${label}: g2's ${k} byte-identical`);
  results.scenarios = { ...(results.scenarios ?? {}), [label]: seen };
  step(`${label}: switch during a slow sync, offline and back, quick reloads, a session that no longer verifies`);
}

try {
  await stopApp(stop);
  // 2. Upgrade.
  stop = await startApp(HEAD);
  const up = await checkAll('upgrade (head reads base)');
  Object.assign(states, up);
  await syncs('head');
  await failures('head');
  await scenarios('head');
  await stopApp(stop);
  // 3. Rollback.
  stop = await startApp(BASE);
  const down = await checkAll('rollback (base reads head)');
  Object.assign(states, down);
  await syncs('base');
  await scenarios('base');
  await stopApp(stop);
  stop = null;
  // Same scripted sync, same ERP requests.
  const seq = (k) => Object.entries(results.erp).find(([n]) => n.startsWith(k))?.[1];
  assert.deepEqual(results.scenarios.head, results.scenarios.base, 'both builds behave the same in every scenario');
  results.erpSame = {
    google: JSON.stringify(seq('head: g1')) === JSON.stringify(seq('base: g1')),
    local: JSON.stringify(seq('head: local')) === JSON.stringify(seq('base: local')),
  };
  assert.deepEqual(errors, [], 'no page errors');
  console.log(
    `ERP requests per Sync now: google head ${seq('head: g1')?.length} / base ${seq('base: g1')?.length} (same sequence: ${results.erpSame.google}); local head ${seq('head: local')?.length} / base ${seq('base: local')?.length} (same: ${results.erpSame.local})`,
  );
  console.log('browser upgrade and rollback: compatible');
} finally {
  if (stop) stop();
  if (opt('json')) writeFileSync(opt('json'), JSON.stringify(results, null, 2));
  await browser.close();
  await client.close();
  proxy.close();
  mock.kill();
  await mongo.stop();
}
