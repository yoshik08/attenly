/**
 * End-to-end: drives the real UI in headless Chromium against the local stack
 * (in-memory MongoDB, mock ERP serving real captchas, synthetic Google sessions).
 *
 *   npm run test:e2e              starts its own stack (next dev)
 *   E2E_PROD=1 npm run test:e2e   against `next build` output (run the build first)
 *   E2E_REUSE=1 npm run test:e2e  reuses a stack already started with `npm run stack`
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { MongoClient } from 'mongodb';
import { planLtpsData } from './fixtures/plan-ltps.mjs';

let stack;
let st;
let browser;
let mongo;
const consoleErrors = [];

async function control(body) {
  const r = await fetch(`${st.mock}/__mock/control`, { method: 'POST', body: JSON.stringify(body) });
  return r.json();
}
async function resetMock() {
  await control({ knobs: { rateLimitLogins: false, failDatasets: [], loginDelayMs: 0, attendanceDbDown: false } });
}

async function ctxFor(user, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ...opts });
  if (user) {
    await ctx.addCookies([{ name: st.cookieName, value: st.users[user].cookie, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  }
  const page = await ctx.newPage();
  page.on('pageerror', (e) => consoleErrors.push(`${user}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // Expected answers (wrong password 401, wrong captcha 422, paused 409, a
    // rate-limited ERP 429, a sync that ran out of time on a slow ERP 504) surface as
    // "Failed to load resource" in Chrome; they are part of the flows under test.
    const expected = /Failed to load resource: the server responded with a status of (401|409|422|429|504)/.test(m.text()) && /\/api\/erp\//.test(m.location().url ?? '');
    if (!expected) consoleErrors.push(`${user}: ${m.text()} @ ${m.location().url ?? ''}`);
  });
  return { ctx, page };
}

async function linkVia(page, id, password) {
  const captcha = page.getByLabel('Captcha', { exact: true });
  await page.waitForFunction(() => {
    const el = document.querySelector('input[id^="cap-"]');
    return el && el.value.length > 0;
  });
  if (id) await page.getByLabel('University ID', { exact: true }).fill(id);
  await page.getByLabel('ERP password', { exact: true }).fill(password);
  assert.ok((await captcha.inputValue()).length >= 4, 'captcha auto-filled');
}

before(async () => {
  if (!process.env.E2E_REUSE) {
    stack = spawn(process.execPath, ['tests/stack.mjs', ...(process.env.E2E_PROD ? ['--prod'] : [])], {
      env: { ...process.env, APP_PORT: '3200', MOCK_ERP_PORT: '4200' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('stack did not start')), 180_000);
      stack.stdout.on('data', (b) => {
        if (b.toString().includes('READY')) {
          clearTimeout(t);
          resolve();
        }
      });
    });
  }
  st = JSON.parse(readFileSync('tests/.stack.json', 'utf8'));
  mongo = await MongoClient.connect(st.mongoUri);
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  // Warm the dev server so the first assertions don't race compilation.
  for (const p of ['/', '/timetable', '/cgpa', '/marks', '/booklets', '/courses', '/profile', '/circulars', '/calculator', '/settings', '/privacy']) await fetch(st.app + p).catch(() => undefined);
});

after(async () => {
  await browser?.close();
  await mongo?.close();
  stack?.kill();
  assert.deepEqual(consoleErrors, [], 'no console errors or page errors');
});

test('the bare deployment URL redirects into the app', async () => {
  const origin = new URL(st.app).origin;
  const r = await fetch(origin + '/', { redirect: 'manual' });
  assert.equal(r.status, 307);
  assert.equal(r.headers.get('location'), '/attenly');
});

test('health check reports the database and the built-in captcha reader without any data', async () => {
  const r = await fetch(st.app + '/api/health');
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.ok, true);
  assert.equal(d.db, 'ok');
  assert.equal(typeof d.linkedUsers, 'number');
  assert.equal(d.solver, true);
  // Passwords are sealed with a key from SESSION_SECRET; the fingerprint lets both deployments be compared.
  assert.equal(d.passwords, 'encrypted');
  assert.match(d.passwordKey, /^[0-9a-f]+$/);
  // Old keys from SESSION_SECRET_PREVIOUS, by fingerprint (none in the test stack).
  assert.ok(Array.isArray(d.previousPasswordKeys));
  assert.deepEqual(Object.keys(d).sort(), ['db', 'linkedUsers', 'ms', 'ok', 'passwordKey', 'passwords', 'previousPasswordKeys', 'solver']);
});

test('signed out: the gate explains the app and starts Google sign-in', async () => {
  const { ctx, page } = await ctxFor(null);
  await page.goto(st.app);
  await page.getByRole('heading', { name: 'Your KL attendance, without the ERP.' }).waitFor();
  let googleUrl = null;
  await page.route('https://accounts.google.com/**', (route) => {
    googleUrl = route.request().url();
    return route.abort();
  });
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await page.waitForFunction(() => true);
  for (let i = 0; i < 50 && !googleUrl; i++) await page.waitForTimeout(100);
  assert.ok(googleUrl, 'navigated to Google');
  const u = new URL(googleUrl);
  assert.equal(u.searchParams.get('client_id'), 'local-test-client.apps.googleusercontent.com');
  assert.equal(u.searchParams.get('redirect_uri'), `${st.app}/api/auth/callback/google`);
  await ctx.close();
});

test('a failed Google sign-in comes back with a readable message', async () => {
  const { ctx, page } = await ctxFor(null);
  await page.goto(`${st.app}?error=OAuthCallback`);
  await page.getByRole('alert').filter({ hasText: 'Google sign-in didn’t finish. Try again.' }).waitFor();
  assert.ok(!page.url().includes('error='), 'error param removed from the address bar');
  await ctx.close();
});

test('without Google: the ERP login alone signs in; nothing reaches the database; it all stays in this browser', async () => {
  const db = mongo.db('skipwise');
  const countAll = async () =>
    Object.fromEntries(await Promise.all(['users', 'snapshots', 'erpSessions', 'records'].map(async (c) => [c, await db.collection(c).countDocuments()])));
  const before = await countAll();
  const { ctx, page } = await ctxFor(null);
  const calls = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/attenly/api/')) calls.push(u.pathname);
  });
  await page.goto(st.app);
  await page.getByRole('button', { name: 'Sign in without Google' }).click();
  const sheet = page.getByRole('dialog', { name: 'Sign in without Google' });
  // The sign-in log the privacy page discloses is the one thing kept: the form says so too.
  await sheet.getByText('Attenly’s database keeps only a sign-in log').waitFor();
  await sheet.getByText('the server keeps only a sign-in log').waitFor();
  await linkVia(page, '9900000001', 'kl-test-pass');
  // The Attendance tab borrows the ERP's Courses tab for faculty names, read once through the sealed login.
  const facultyRead = page.waitForResponse((r) => r.url().endsWith('/api/local/records'));
  await sheet.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: 'Attendance', exact: true }).waitFor();
  await page.getByRole('article', { name: 'Database Management Systems' }).waitFor();
  assert.equal((await facultyRead).status(), 200);
  await page.getByRole('article', { name: 'Design and Analysis of Algorithms' }).getByText('Sita Lakshmi').waitFor();
  assert.deepEqual(await countAll(), before, 'nothing written to the database');
  const stored = await page.evaluate(() => localStorage.getItem('attenly:local:v1'));
  assert.ok(stored?.includes('"universityId":"9900000001"'), 'the account is kept in this browser');
  assert.ok(!stored.includes('kl-test-pass'), 'the password is sealed, not readable');

  // A reload paints from this browser: no Google data request, and fresh data isn't pulled again.
  calls.length = 0;
  await page.reload();
  await page.getByRole('article', { name: 'Database Management Systems' }).waitFor();
  await page.waitForTimeout(1500);
  // next-auth's own session probe isn't a data request; anything else would be.
  assert.deepEqual(calls.filter((c) => c !== '/attenly/api/auth/session'), [], 'no API calls on reload');

  // Sync now refreshes through the sealed login.
  await page.getByRole('button', { name: /Synced|Not synced/ }).click();
  const status = page.getByRole('dialog', { name: 'Sync status' });
  await status.getByText('Syncs to this browser once when you open Attenly', { exact: false }).waitFor();
  const synced = page.waitForResponse((r) => r.url().endsWith('/api/local/sync'));
  await status.getByRole('button', { name: 'Sync now' }).click();
  assert.equal((await (await synced).json()).code, 'synced');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Synced just now/ }).waitFor();

  // ERP screens read on demand, documents open in a new tab through a form post.
  await page.goto(`${st.app}/marks`);
  await page.getByRole('article', { name: 'Design and Analysis of Algorithms' }).getByText('24.62', { exact: true }).waitFor();
  await page.goto(`${st.app}/circulars`);
  const doc = ctx.waitForEvent('response', (r) => r.url().endsWith('/api/local/circular'));
  await page.getByRole('button', { name: /Mid-term examination schedule/ }).click();
  const docRes = await doc;
  assert.equal(docRes.status(), 200);
  assert.equal(docRes.headers()['content-type'], 'application/pdf');
  assert.ok(!docRes.url().includes('key='), 'the sealed login is not in the address');
  await page.goto(`${st.app}/payments`);
  await page.getByRole('button', { name: 'Receipt' }).first().click();
  await page.getByRole('dialog', { name: 'Online payment receipt' }).getByText('TEST STUDENT').waitFor();
  await page.keyboard.press('Escape');

  // The timetable as a calendar file: made by the server from what this browser posts, kept nowhere.
  await page.goto(`${st.app}/timetable`);
  await page.getByRole('button', { name: 'Add to calendar' }).click();
  const cal = page.getByRole('dialog', { name: 'Add your timetable to a calendar' });
  const until = cal.getByLabel('Repeat every week until');
  await until.fill('2027-01-31');
  const download = page.waitForEvent('download');
  await cal.getByRole('button', { name: 'Download .ics' }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), 'attenly-timetable.ics');
  const ics = readFileSync(await file.path(), 'utf8').replace(/\r\n /g, '');
  assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 22);
  assert.equal(ics.match(/RRULE:FREQ=WEEKLY;UNTIL=20270131T182959Z/g)?.length, 22);
  assert.match(ics, /Faculty: Sita Lakshmi/);
  await page.keyboard.press('Escape');

  // Settings speak for this mode, and pass the accessibility check.
  await page.goto(`${st.app}/settings`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Signed in without Google' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Link another ERP account' }).count(), 0);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  assert.deepEqual(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id), []);
  assert.deepEqual(await countAll(), before, 'still nothing in the database');

  // Opened again with old data, it syncs once, quietly: not while hidden, and never again on its own.
  const age = () =>
    page.evaluate(() => {
      const a = JSON.parse(localStorage.getItem('attenly:local:v1'));
      a.snapshot.syncedAt = new Date(Date.now() - 6 * 60_000).toISOString();
      localStorage.setItem('attenly:local:v1', JSON.stringify(a));
      localStorage.removeItem('attenly:local:auto');
    });
  await age();
  await page.addInitScript(() => {
    window.__hidden = true;
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (window.__hidden ? 'hidden' : 'visible') });
    window.__sawSyncing = false;
    new MutationObserver(() => {
      if (document.body?.textContent?.includes('Syncing with ERP')) window.__sawSyncing = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const syncs = () => calls.filter((c) => c === '/attenly/api/local/sync').length;
  calls.length = 0;
  await page.goto(`${st.app}/settings`);
  await page.getByRole('heading', { name: 'Signed in without Google' }).waitFor();
  await page.waitForTimeout(1500);
  assert.equal(syncs(), 0, 'a hidden tab waits');
  const show = (hidden) =>
    page.evaluate((h) => {
      window.__hidden = h;
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  const quiet = page.waitForResponse((r) => r.url().endsWith('/api/local/sync'));
  await show(false);
  assert.equal((await (await quiet).json()).code, 'synced');
  await page.getByRole('button', { name: /Synced just now/ }).waitFor();
  assert.equal(await page.evaluate(() => window.__sawSyncing), false, 'the sync on opening never showed a spinner');
  await age();
  await show(true);
  await show(false);
  await page.waitForTimeout(17_000); // past the timer that watches the other tabs
  assert.equal(syncs(), 1, 'an open tab never syncs again on its own');

  // Signing out forgets it all on this device.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('heading', { name: 'Your KL attendance, without the ERP.' }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('attenly:local:v1')), null);
  await ctx.close();
});

test('privacy page says how credentials are stored', async () => {
  const { ctx, page } = await ctxFor(null);
  await page.goto(`${st.app}/privacy`);
  await page.getByText(/encrypts the\s+password \(AES-256-GCM\) before sending it to its MongoDB database/).waitFor();
  await ctx.close();
});

test('first link: a wrong password is explained, the right one syncs and shows attendance', async () => {
  const { ctx, page } = await ctxFor('fresh');
  await page.goto(st.app);
  await page.getByRole('heading', { name: 'Link your ERP account' }).waitFor();
  await linkVia(page, '9900000002', 'wrong-password');
  await page.getByRole('button', { name: 'Link and sync' }).click();
  await page.getByRole('alert').filter({ hasText: 'Incorrect username or password.' }).waitFor();
  assert.equal(await page.getByLabel('ERP password').getAttribute('aria-invalid'), 'true');
  await linkVia(page, null, 'other-pass-2');
  await page.getByRole('button', { name: 'Link and sync' }).click();
  await page.getByRole('heading', { name: 'Attendance', exact: true }).waitFor();
  await page.getByRole('article', { name: 'Electrical Machines' }).waitFor();
  await page.getByRole('article', { name: 'Signals and Systems' }).waitFor();
  await ctx.close();
});

test('a typo in the captcha loads a fresh one and says so', async () => {
  const { ctx, page } = await ctxFor('fresh');
  await page.goto(st.app);
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('button', { name: 'Link another ERP account' }).click();
  const sheet = page.getByRole('dialog', { name: 'Link another ERP account' });
  await sheet.waitFor();
  await linkVia(page, '9900000002', 'other-pass-2');
  await sheet.getByLabel('Captcha', { exact: true }).fill('zzzzzz');
  await sheet.getByRole('button', { name: 'Link and sync' }).click();
  await sheet.getByRole('alert').filter({ hasText: 'The captcha didn’t match. Here’s a fresh one.' }).waitFor();
  await page.waitForFunction(() => document.querySelector('dialog input[id^="cap-"]')?.value.length > 0);
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  await ctx.close();
});

test('attendance: course cards, band badges, rings, planner and keyboard', async () => {
  // Make sure the main user has an account (the smoke run may not have happened).
  const u = await mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  if (!u) {
    await linkVia(page, '9900000001', 'kl-test-pass');
    await page.getByRole('button', { name: 'Link and sync' }).click();
  }
  const os = page.getByRole('article', { name: 'Operating Systems' });
  await os.waitFor();
  // Attendance is per course: no cross-course suggestion and no overall total.
  assert.equal(await page.locator('.plate').count(), 0, 'no insight plate');
  assert.equal(await page.getByText('Overall, weighted').count(), 0, 'no overall figure');
  // Each card carries the college band badge and a ring with the course's figure.
  await os.getByText('CONDONATION', { exact: true }).waitFor();
  assert.equal(await os.locator('svg circle').count(), 2, 'ring track and arc');
  // Planner via keyboard, from the card's own Plan control.
  const plan = os.getByRole('button', { name: /^(Plan|Hide plan)$/ });
  await plan.focus();
  await page.keyboard.press('Enter');
  assert.equal(await plan.getAttribute('aria-expanded'), 'true');
  assert.equal(await os.locator('.bub[data-s="need-thin"]').count() > 0, true, 'needed classes drawn');
  const more = os.getByRole('button', { name: 'Attend upcoming lectures: one more' });
  for (let i = 0; i < 20; i++) await more.click();
  await os.getByText('After that plan').waitFor();
  await os.locator('.figure').filter({ hasText: '85%' }).last().waitFor();
  await os.getByRole('button', { name: 'Reset' }).click();
  await os.getByText('Add classes to see where you’d land').waitFor();
  await ctx.close();
});

test('attendance: each class type names its faculty, from the ERP’s Courses tab', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  const daa = page.getByRole('article', { name: 'Design and Analysis of Algorithms' });
  const lecture = daa.getByRole('listitem').filter({ hasText: 'Lecture' });
  await lecture.getByText('Ravi Kumar').waitFor();
  await daa.getByRole('listitem').filter({ hasText: 'Tutorial' }).getByText('Ravi Kumar').waitFor();
  await daa.getByRole('listitem').filter({ hasText: 'Practical' }).getByText('Sita Lakshmi').waitFor();
  await page.getByRole('article', { name: 'Technical Skills for Engineers' }).getByText('Kiran Babu').waitFor();
  // A course the Courses tab doesn't list just has no name.
  assert.equal(await page.getByRole('article', { name: 'Computer Networks' }).getByText(/Kumar|Lakshmi|Varma|Rao|Babu/).count(), 0);
  // A second visit reads this device's copy, not the network.
  const reads = [];
  page.on('request', (r) => r.url().includes('/api/erp/records') && reads.push(r.url()));
  await page.reload();
  await lecture.getByText('Ravi Kumar').waitFor();
  await page.waitForTimeout(800);
  assert.deepEqual(reads, [], 'faculty come from the cached Courses tab');
  await ctx.close();
});

test('attendance: a teacher and a course code open a card on hover, and on a tap', async () => {
  const { ctx, page } = await ctxFor('main', { viewport: { width: 1280, height: 900 } });
  await page.goto(st.app);
  const daa = page.getByRole('article', { name: 'Design and Analysis of Algorithms' });
  await daa.getByRole('button', { name: '24CS2201' }).hover();
  const facts = page.getByRole('group', { name: '24CS2201: section and credits' });
  await facts.getByText('S-12-A').waitFor();
  await facts.getByText('Credits', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await facts.waitFor({ state: 'detached' });
  const teacher = daa.getByRole('button', { name: 'Sita Lakshmi' });
  await teacher.hover();
  const card = page.getByRole('group', { name: 'Sita Lakshmi' });
  const photo = card.getByRole('img', { name: 'Sita Lakshmi, from KL’s staff page' });
  await photo.waitFor();
  assert.ok(await photo.evaluate((el) => el.decode().then(() => el.naturalWidth > 0)), 'the photo loads');
  // KL lists her with an initial.
  await card.getByText('KL staff page: Dr.S LAKSHMI').waitFor();
  assert.equal(await card.getByRole('link').count(), 0, 'the face is shown here, with no link away');
  // The pointer can move onto the card without closing it.
  await photo.hover();
  await page.waitForTimeout(400);
  assert.ok(await photo.isVisible());
  await page.mouse.move(2, 2);
  await card.waitFor({ state: 'detached' });
  // A teacher KL has no photo of: initials.
  await daa.getByRole('button', { name: 'Ravi Kumar' }).first().hover();
  const plain = page.getByRole('group', { name: 'Ravi Kumar' });
  await plain.getByText('RK', { exact: true }).waitFor();
  await plain.getByText('No photo on KL’s staff pages').waitFor();
  assert.equal(await plain.getByRole('img').count(), 0);
  await ctx.close();

  const phone = await ctxFor('main', { hasTouch: true, isMobile: true });
  await phone.page.goto(st.app);
  const tapped = phone.page.getByRole('article', { name: 'Design and Analysis of Algorithms' });
  await tapped.getByRole('button', { name: 'Sita Lakshmi' }).tap();
  await phone.page.getByRole('group', { name: 'Sita Lakshmi' }).waitFor();
  await tapped.getByRole('button', { name: '24CS2201' }).tap();
  await phone.page.getByRole('group', { name: '24CS2201: section and credits' }).waitFor();
  assert.equal(await tapped.getByRole('button', { name: 'Plan' }).getAttribute('aria-expanded'), 'false', 'the course card stays shut');
  await phone.ctx.close();
});

test('attendance: timetable-only lectures have 0/0 rows and working Attend / Skip steppers', async () => {
  const { ctx, page } = await ctxFor(null, { timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' });
  try {
    const now = new Date('2026-11-15T10:30:00+05:30').getTime();
    // The reported 1 practical / 3 skilling spare budgets use the 75% target.
    await page.addInitScript(() => localStorage.setItem('attenly:settings:v2', JSON.stringify({ target: 75 })));
    await page.clock.install({ time: now });
    await page.route('**/api/data**', (route) => route.fulfill({ json: planLtpsData(now) }));
    await page.goto(st.app);
    const aoop = page.getByRole('article', { name: 'Advanced Object Oriented Programming', exact: true });
    const cn = page.getByRole('article', { name: 'Computer Networks and Network Programming', exact: true });
    const gl = page.getByRole('article', { name: 'Global Logic', exact: true });
    const rows = (card) => card.getByRole('list', { name: /classes by type$/ }).locator('li');
    const rowText = async (card) => (await rows(card).allTextContents()).map((s) => s.replace(/\s+/g, ''));
    const projection = (card) => card.locator('.t-acc-panel .figure').last().locator('> [aria-hidden="true"]');

    await aoop.waitFor();
    assert.deepEqual(await rowText(aoop), ['Lecture0/0—', 'Practical2/21tospare', 'Skilling6/63tospare']);
    assert.deepEqual(await rowText(cn), ['Lecture0/0—', 'Skilling6/8nonespare']);
    assert.deepEqual(await rowText(gl), ['Skilling11/113tospare']);
    await aoop.getByRole('link', { name: 'Next class tomorrow at 8:10 am · H102' }).waitFor();
    await cn.getByRole('link', { name: 'Next class tomorrow at 10:00 am · H102' }).waitFor();

    for (const card of [aoop, cn, gl]) await card.getByRole('button', { name: 'Plan', exact: true }).click();
    for (const card of [aoop, cn]) {
      await card.getByRole('group', { name: 'Attend upcoming lectures', exact: true }).waitFor();
      await card.getByRole('group', { name: 'Skip upcoming lectures', exact: true }).waitFor();
      assert.equal(await card.getByRole('button', { name: 'Attend upcoming lectures: one fewer' }).isDisabled(), true);
    }
    assert.equal(await gl.getByRole('group', { name: /upcoming lectures/ }).count(), 0);
    assert.equal(await gl.getByRole('group', { name: /upcoming skilling sessions/ }).count(), 2);

    await cn.getByRole('button', { name: 'Attend upcoming lectures: one more' }).click();
    assert.equal(await projection(cn).innerText(), '84%', 'the first lecture attend raises 75% to 84%');
    assert.deepEqual(await rowText(cn), ['Lecture0/0—', 'Skilling6/8nonespare'], 'planning preserves recorded counts and budgets');

    await aoop.getByRole('button', { name: 'Attend upcoming lectures: one more' }).click();
    assert.equal(await projection(aoop).innerText(), '100%', 'an all-attended course stays at 100%');
    await aoop.getByRole('button', { name: 'Skip upcoming lectures: one more' }).click();
    assert.equal(await projection(aoop).innerText(), '78%');
    await aoop.getByRole('button', { name: 'Attend upcoming lectures: one more' }).click();
    assert.equal(await projection(aoop).innerText(), '82%', 'attending another lecture improves the mixed plan');
    await aoop.getByRole('button', { name: 'Reset' }).click();
    assert.equal(await projection(aoop).innerText(), '100%');
    assert.deepEqual(await rowText(aoop), ['Lecture0/0—', 'Practical2/21tospare', 'Skilling6/63tospare']);

    const ai = page.getByRole('article', { name: 'Generative AI', exact: true });
    const sdg = page.getByRole('article', { name: 'Insights to Sustainable Development Goals', exact: true });
    assert.deepEqual((await rowText(ai)).map((s) => s.split(/attend/)[0]), ['Lecture4/4', 'Skilling6/16']);
    assert.equal((await rowText(sdg))[0].startsWith('Lecture2/4'), true);
  } finally {
    await ctx.close();
  }
});

/** The LTPS fixture as a student nobody knows the class times of: no programme, today's P1 and P2 marked. */
function untimedData(now) {
  const d = planLtpsData(now);
  const day = new Date(now + 330 * 60_000).toISOString().slice(0, 10);
  d.snapshot.program = null;
  d.snapshot.classes = [
    { date: day, code: 'AOOP', period: '1', component: 'L', present: true },
    { date: day, code: 'AOOP', period: '2', component: 'L', present: false },
  ];
  return d;
}

test('no class times known: Up next hides times, moves on as attendance is marked, and asks to add timings', async () => {
  const { ctx, page } = await ctxFor(null, { timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' });
  try {
    // Monday 16 Nov 2026, 10:30: P1 and P2 are marked, so the next class is P3 whatever the clock says.
    const now = new Date('2026-11-16T10:30:00+05:30').getTime();
    await page.clock.install({ time: now });
    await page.route('**/api/data**', (route) => route.fulfill({ json: untimedData(now) }));
    await page.goto(st.app);
    const card = page.getByRole('region', { name: 'Up next' });
    await card.waitFor();
    await card.getByText('Today, after period 2').waitFor();
    await card.getByText('Period 3').first().waitFor();
    await card.getByRole('heading', { name: 'Computer Networks and Network Programming' }).waitFor();
    assert.doesNotMatch(await card.innerText(), /\d{1,2}:\d{2}\s?(am|pm)/i, 'no time is shown anywhere on the card');
    assert.match(await card.getByTestId('untimed-note').innerText(), /Class times aren’t known for your section yet/);
    // A course's next class says the period, not a guessed time.
    const cn = page.getByRole('article', { name: 'Computer Networks and Network Programming', exact: true });
    await cn.getByRole('link', { name: /Next class today, period 3/ }).waitFor();
    await card.getByRole('link', { name: 'Add timings' }).click();
    await page.waitForURL(/\/settings#timings$/);
    const form = page.getByRole('form', { name: 'Class timings' });
    await form.waitFor();
    assert.match(await page.getByTestId('timings-status').innerText(), /Not set/);
    // As many rows as the ERP timetable has periods (P1–P5), all blank.
    assert.equal(await form.getByLabel(/^P\d+ starts$/).count(), 5);
    assert.equal(await form.getByLabel('P3 starts').inputValue(), '');
  } finally {
    await ctx.close();
  }
});

test('a Y25 B.Tech PBL student gets the batch’s bell times; a trimester’s last instruction day is estimated', async () => {
  const { ctx, page } = await ctxFor(null, { timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' });
  try {
    const now = new Date('2026-11-16T10:30:00+05:30').getTime();
    await page.clock.install({ time: now });
    const data = planLtpsData(now);
    // Classes in the weeks of 2, 9 and 16 Nov: three of twelve teaching weeks.
    data.snapshot.classes = ['2026-11-02', '2026-11-09', '2026-11-16'].map((date) => ({ date, code: 'AOOP', period: '1', component: 'L', present: true }));
    await page.route('**/api/data**', (route) => route.fulfill({ json: data }));
    await page.goto(`${st.app}/settings#timings`);
    assert.match(await page.getByTestId('timings-status').innerText(), /Using the Y25 B\.Tech PBL bell schedule/);
    const form = page.getByRole('form', { name: 'Class timings' });
    assert.equal(await form.getByLabel('P1 starts').inputValue(), '08:10');
    assert.equal(await form.getByLabel('P5 ends').inputValue(), '12:40');
    assert.match(await page.getByTestId('programme').innerText(), /Y25 B\.Tech PBL · CSE · Year 2 · Trimester 2 \(T05\)/);
    await page.goto(`${st.app}/forecast`);
    const trigger = page.getByRole('button', { name: /Last instruction day/ });
    // Nine weeks to go after this one; the timetable's last day is Friday: Fri 22 Jan 2027.
    assert.match(await trigger.innerText(), /~22 Jan 2027/);
    assert.match(await page.getByTestId('instruction-estimate').innerText(), /trimester teaches for 12 weeks, and 3 have had classes so far/);
    assert.equal(await page.getByText('Add your last instruction day').count(), 0, 'nothing to ask for');
  } finally {
    await ctx.close();
  }
});

test('force sync from the status pill finishes fast, reusing the ERP session', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  await page.getByRole('article', { name: 'Database Management Systems' }).waitFor();
  await control({ bump: { id: '9900000001', code: '24CS2202', k: 'L', attended: 1, conducted: 1 } });
  const before = await control({});
  await page.getByRole('button', { name: /Synced|Not synced|Sync failed/ }).click();
  const status = page.getByRole('dialog', { name: 'Sync status' });
  const done = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'));
  const started = Date.now();
  await status.getByRole('button', { name: 'Sync now' }).click();
  const res = await done;
  const took = Date.now() - started;
  assert.equal((await res.json()).code, 'synced');
  assert.ok(took < 5_000, `the manual sync answered in ${took}ms`);
  // The saved ERP session is reused: no second captcha solve or login.
  const after = await control({});
  assert.equal(after.counters.logins, before.counters.logins, 'no new ERP login');
  assert.equal(after.counters.captchas, before.counters.captchas, 'no new captcha read');
  await page.keyboard.press('Escape');
  const db = page.getByRole('article', { name: 'Database Management Systems' });
  await db.getByText('+1 lecture attended since you last looked').waitFor();
  await db.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2200);
  await page.reload();
  await page.getByRole('article', { name: 'Database Management Systems' }).waitFor();
  assert.equal(await page.getByText('+1 lecture attended since you last looked').count(), 0, 'badge cleared after being seen');
  await ctx.close();
});

test('opening the site syncs old data once; an open tab never syncs again on its own', async () => {
  await mongo.db('skipwise').collection('snapshots').updateMany({ googleId: st.users.main.sub }, { $set: { syncedAt: new Date(Date.now() - 10 * 60_000) } });
  const { ctx, page } = await ctxFor('main');
  await page.clock.install();
  let syncs = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/api/erp/hard-sync')) syncs++;
  });
  const autoSync = page.waitForRequest((r) => r.url().endsWith('/api/erp/hard-sync') && r.postData()?.includes('"auto"'));
  await page.goto(st.app);
  await autoSync;
  await page.getByRole('button', { name: /Synced just now/ }).waitFor({ timeout: 30_000 });
  await page.clock.runFor(20 * 60_000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.getByRole('button', { name: /Synced 2\d min/ }).waitFor();
  await page.waitForTimeout(1000);
  assert.equal(syncs, 1);
  await ctx.close();
});

test('timetable: a course’s next class opens its day; slots link back', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  const link = page.getByRole('article', { name: 'Probability and Statistics' }).getByRole('link', { name: /^Next class/ });
  await link.click();
  await page.waitForURL(/\/timetable\?day=/);
  await page.getByRole('heading', { name: 'Timetable' }).waitFor();
  const day = new URL(page.url()).searchParams.get('day');
  await page.getByRole('tab', { name: new RegExp(`^${day}\\s*\\d+$`) }).and(page.locator('[aria-selected="true"]')).waitFor();
  const slot = page.locator('ol li a').filter({ hasText: 'Probability and Statistics' }).first();
  await slot.click();
  await page.waitForURL(/#course-24MT2005/);
  await page.getByRole('article', { name: 'Probability and Statistics' }).waitFor();
  await ctx.close();
});

test('Up next: teachers’ names show in full in the day’s list, however long', async () => {
  // On a phone the whole name was cut to "…", with empty room under the Skippable chip.
  const now = new Date('2026-11-15T10:30:00+05:30').getTime();
  const data = planLtpsData(now);
  const names = ['Bhargav Ram Prasad', 'Venkata Subrahmanya Prasad Kolluri', 'Ravi Kumar, Sita Lakshmi, Kiran Babu'];
  // One teacher (or list) per course: a course's first name stands for all its classes of that type.
  for (const p of data.snapshot.timetable[0].periods) p.faculty = names[['AOOP', 'CN', 'GL'].indexOf(p.subjectCode)];
  for (const width of [320, 390, 1024]) {
    const { ctx, page } = await ctxFor(null, { timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce', viewport: { width, height: 844 } });
    try {
      await page.clock.install({ time: now });
      await page.route('**/api/data**', (route) => route.fulfill({ json: data }));
      await page.goto(st.app);
      const list = page.getByRole('region', { name: 'Up next' }).getByRole('list');
      for (const name of names.flatMap((n) => n.split(', '))) {
        const word = list.getByRole('button', { name, exact: true }).first();
        await word.waitFor();
        // Neither past the edge of its row, nor clipped by anything between the two.
        const cut = await word.evaluate((el) => {
          const r = el.getBoundingClientRect();
          for (let up = el.parentElement; up; up = up.parentElement) {
            const box = up.getBoundingClientRect();
            const row = up.tagName === 'LI';
            if ((row || getComputedStyle(up).overflowX !== 'visible') && (r.left < box.left - 1 || r.right > box.right + 1)) return true;
            if (row) return false;
          }
          return true;
        });
        assert.equal(cut, false, `${name} fits at ${width}px`);
      }
    } finally {
      await ctx.close();
    }
  }
});

test('Up next: the class’s name brings its course card into view with its plan open', async () => {
  // A plain link to #course-… only changed the address: nothing moved and the plan stayed shut.
  const { ctx, page } = await ctxFor('main', { viewport: { width: 1280, height: 640 } });
  await page.goto(st.app);
  const link = page.getByRole('region', { name: 'Up next' }).locator('a[href*="#course-"]').first();
  const code = (await link.getAttribute('href')).split('#course-')[1];
  const card = page.locator(`#course-${code}`);
  await card.getByRole('button', { name: 'Plan', exact: true }).waitFor();
  await link.click();
  await page.waitForURL(new RegExp(`#course-${code}$`));
  await card.getByRole('button', { name: 'Hide plan' }).waitFor();
  await page.waitForFunction((id) => {
    const r = document.getElementById(id).getBoundingClientRect();
    return r.top >= 0 && r.top < innerHeight;
  }, `course-${code}`);
  await ctx.close();
});

test('timetable: Add to calendar subscribes Apple and Google Calendar to a live feed of the week', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/timetable`);
  await page.getByRole('button', { name: 'Add to calendar' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add your timetable to a calendar' });
  await sheet.getByText(/\d+ classes a week/).waitFor();
  const apple = sheet.getByRole('link', { name: 'Apple Calendar' });
  await page.waitForFunction(() => document.querySelector('a[href^="webcal:"]'));
  const webcal = await apple.getAttribute('href');
  // The feed lives on whichever stack runs the tests (3200 started here, 3100 with E2E_REUSE).
  assert.match(webcal, new RegExp(`^webcal://${new URL(st.app).host}/attenly/api/calendar\\?t=[\\w-]+\\.[\\w-]+$`));
  const google = new URL(await sheet.getByRole('link', { name: 'Google Calendar' }).getAttribute('href'));
  assert.equal(google.origin + google.pathname, 'https://calendar.google.com/calendar/render');
  assert.equal(google.searchParams.get('cid'), webcal, 'Google gets the same feed');

  // The feed itself: what both calendar apps fetch, without any cookie.
  const feed = webcal.replace(/^webcal:/, 'http:');
  const res = await fetch(feed);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/calendar; charset=utf-8');
  const ics = await res.text();
  const unfolded = ics.replace(/\r\n /g, '');
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  // Back-to-back periods of a class are one weekly series: the mock week has 27 periods in 22 blocks.
  assert.equal(unfolded.match(/RRULE:FREQ=WEEKLY/g)?.length, 22);
  // The weeks behind are the classes the registers recorded, each an event of its own (no RRULE).
  assert.ok((unfolded.match(/BEGIN:VEVENT/g)?.length ?? 0) > 22);
  assert.match(unfolded, /A class your KL ERP register recorded/);
  assert.match(unfolded, /SUMMARY:Design and Analysis of Algorithms · Practical\r\n/);
  assert.match(unfolded, /Faculty: Ravi Kumar/);
  // The mock ERP prints period times (P1 09:00); afternoons are on its 12-hour clock (P5–P6 1:40–3:20 pm).
  assert.match(unfolded, /DTSTART;TZID=Asia\/Kolkata:\d{8}T090000\r\n/);
  assert.match(unfolded, /DTSTART;TZID=Asia\/Kolkata:\d{8}T134000\r\nDTEND;TZID=Asia\/Kolkata:\d{8}T152000\r\n/);
  assert.match(unfolded, /RRULE:FREQ=WEEKLY;UNTIL=\d{8}T182959Z/);
  const dl = await fetch(`${feed}&dl=1`);
  assert.match(dl.headers.get('content-disposition'), /^attachment; filename="attenly-timetable\.ics"/);
  // A tampered or missing token gets nothing.
  assert.equal((await fetch(feed.replace(/\.([\w-]+)$/, '.AAAA$1'))).status, 401);
  assert.equal((await fetch(`${st.app}/api/calendar`)).status, 401);
  await ctx.close();
});

test('timetable: on desktop the week fills the window at full text size, and the sidebar menus cover it', async () => {
  // A Saturday, so today's column is the last one (it once pushed the whole week down to 40% size).
  for (const [width, height] of [[1278, 647], [1024, 700], [1920, 970]]) {
    const { ctx, page } = await ctxFor('main', { viewport: { width, height }, deviceScaleFactor: 1.5 });
    try {
      await page.clock.setFixedTime(new Date('2026-12-12T10:30:00+05:30'));
      await page.goto(`${st.app}/timetable`);
      const grid = page.getByRole('region', { name: 'Weekly timetable' });
      await grid.getByRole('link').first().waitFor();
      const m = await page.evaluate(() => {
        const scaled = [...document.querySelectorAll('*')].some((el) => /scale\((?!1\))/.test(el.style?.transform ?? ''));
        const block = [...document.querySelectorAll('a.tt-block')].find((a) => a.getBoundingClientRect().width > 0);
        const title = block?.querySelector('.tt-title');
        return {
          scaled,
          title: title ? getComputedStyle(title).fontSize : null,
          overflowX: document.documentElement.scrollWidth - innerWidth,
          bottom: Math.max(...[...document.querySelectorAll('a.tt-block')].map((a) => a.getBoundingClientRect().bottom)),
        };
      });
      assert.equal(m.scaled, false, `${width}px: nothing is scaled`);
      assert.equal(m.title, '13px', `${width}px: course names keep their size`);
      assert.ok(m.overflowX <= 0, `${width}px: no sideways scroll`);
      assert.ok(m.bottom <= height, `${width}px: the whole week is on screen (last block ends at ${m.bottom})`);
      // The account menu from the sidebar's foot covers the week where they overlap, on solid black.
      await page.locator('aside').getByRole('button', { name: /Account/ }).click();
      const menu = page.getByRole('dialog', { name: 'Account' });
      await menu.waitFor();
      await page.waitForTimeout(300);
      const box = await menu.boundingBox();
      const top = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[role="dialog"][aria-label="Account"]'), [box.x + box.width - 12, box.y + box.height / 2]);
      assert.equal(top, true, `${width}px: the menu is drawn above the timetable`);
      assert.equal(await menu.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(0, 0, 0)');
      await page.keyboard.press('Escape');
    } finally {
      await ctx.close();
    }
  }
});

test('plan the day: the strip answers each period as it is planned', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  const tabs = page.getByRole('navigation', { name: 'Sections' }).last();
  await tabs.getByRole('link', { name: 'Plan the day' }).click();
  await page.waitForURL(/\/plan$/);
  await page.getByRole('heading', { name: 'Plan the day' }).waitFor();
  const strip = page.getByRole('list', { name: 'Courses and the percentage each would have' });
  // The animate-in figures split their digits across spans, so compare without whitespace.
  const stripText = async () => (await strip.innerText()).replace(/\s+/g, '');
  const before = await stripText();
  const cards = page.locator('ol > li');
  const count = await cards.count();
  assert.ok(count > 0, 'the day has periods');
  // Bunk every period: some course in the strip must drop and say what it was.
  for (let i = 0; i < count; i++) await cards.nth(i).getByRole('group').getByRole('button', { name: 'Bunk' }).click();
  await page.getByText(/^was \d+%$/).first().waitFor();
  assert.notEqual(await stripText(), before, 'the plan changes the strip');
  // Not conducted counts for neither side: the strip returns to the recorded figures.
  for (let i = 0; i < count; i++) await cards.nth(i).getByRole('group').getByRole('button', { name: 'Not conducted' }).click();
  await page.waitForTimeout(200);
  assert.equal(await page.getByText(/^was \d+%$/).count(), 0, 'not conducted changes nothing');
  assert.equal(await stripText(), before, 'strip back to the recorded figures');
  // Attending counts on both sides.
  await cards.first().getByRole('group').getByRole('button', { name: 'Attended' }).click();
  assert.equal(await cards.first().getByRole('button', { name: 'Attended' }).getAttribute('aria-pressed'), 'true');
  // The whole day at once: every period takes it; pressed again, the day clears.
  const whole = page.getByRole('group', { name: /^Every period on / });
  const pressed = (name) => cards.getByRole('button', { name, exact: true, pressed: true }).count();
  await whole.getByRole('button', { name: 'Bunk all' }).click();
  assert.equal(await pressed('Bunk'), count, 'every period bunked');
  assert.equal(await whole.getByRole('button', { name: 'Bunk all' }).getAttribute('aria-pressed'), 'true');
  await page.getByText(/^was \d+%$/).first().waitFor();
  await whole.getByRole('button', { name: 'Attend all' }).click();
  assert.equal(await pressed('Attended'), count, 'every period attended');
  assert.equal(await pressed('Bunk'), 0);
  await whole.getByRole('button', { name: 'None conducted' }).click();
  assert.equal(await pressed('Not conducted'), count);
  await whole.getByRole('button', { name: 'None conducted' }).click();
  assert.equal(await pressed('Not conducted'), 0, 'pressed again, the day clears');
  assert.match(await page.getByText(/ of \d+ planned/).innerText(), /^0 of /);
  await ctx.close();
});

test('CGPA: one SGPA per semester, each from its own courses; the CGPA over all', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/cgpa`);
  // Odd 98/11 = 8.91, Even 89/11 = 8.09, CGPA 187/22 = 8.50; Term3 has only a 0-credit course.
  await page.getByText('8.50').first().waitFor();
  await page.getByText('22 credits over 2 semesters').waitFor();
  const odd = page.getByRole('region', { name: 'Odd Sem 2024-2025' });
  const even = page.getByRole('region', { name: 'Even Sem 2024-2025' });
  const term3 = page.getByRole('region', { name: 'Term3 2024-2025' });
  await odd.getByText('SGPA 8.91 · 11 credits · 3 courses').waitFor();
  await even.getByText('SGPA 8.09 · 11 credits · 3 courses').waitFor();
  await term3.getByText('SGPA — · 0 credits · 0 courses').waitFor();
  const psc = odd.getByRole('listitem').filter({ hasText: 'Problem Solving with C' });
  await psc.waitFor();
  await odd.getByText('· 0 credits, not counted').waitFor();
  assert.equal(await even.getByRole('listitem').filter({ hasText: 'Problem Solving with C' }).count(), 0, 'a course counts in exactly one semester');
  // The marks behind the grade, from the course's View page on My CGPA: internal 50, external 32, total 82.
  const row = psc.getByRole('button').first();
  await row.getByText('82', { exact: true }).first().waitFor();
  await row.click();
  assert.equal(await row.getAttribute('aria-expanded'), 'true');
  const fields = page.getByRole('region', { name: /Problem Solving with C on the ERP/ });
  await fields.getByText('Internal Marks').waitFor();
  await fields.getByText('Total Marks').waitFor();
  // The ERP's own figures above the list.
  const erp = page.getByRole('region', { name: 'As on the ERP' });
  await erp.getByTestId('erp-cgpa').getByText('8.5').waitFor();
  // Newest first.
  const order = await page.locator('section[id^="sem-"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  assert.deepEqual(order, ['Term3 2024-2025', 'Even Sem 2024-2025', 'Odd Sem 2024-2025']);
  await ctx.close();
});

test('CGPA: Estimate CGPA reads internals and handouts and asks for the rest in bars', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/cgpa`);
  await page.getByRole('button', { name: 'Estimate CGPA' }).click();
  const est = page.getByRole('region', { name: 'Estimate CGPA' });
  // Marked so far: mid-term 24/45 of 20 and practicals 93/100 of 15 → 24.62 of 35 in five courses;
  // Operating Systems' mid-term is still halfway through, so only its 13.95 of 15 counts → 72%.
  const all = est.getByLabel('Everything not marked yet');
  await est.getByText('Your internals so far average 72%').waitFor();
  const cards = est.locator('article');
  await cards.first().waitFor();
  const n = await cards.count();
  await cards.first().getByText('24.62 of 35 secured', { exact: false }).waitFor();
  // From the handout: the end exam, home assignment and the unmarked MOOCs are asked for.
  for (const name of ['End Semester Exam', 'Home Assignment and Textbook', 'MOOCs Evaluation (Certificate + Test)']) {
    await cards.first().getByLabel(name).waitFor();
  }
  assert.equal(await cards.first().getByLabel('Mid-Term Examination (Descriptive)').count(), 0, 'a marked component is not asked for');
  await all.fill('100');
  // 24.62 + 65 = 89.62 → 90 → O in every course.
  await est.getByLabel('Estimated grade O').nth(n - 1).waitFor();
  await all.fill('0');
  await est.getByLabel('Estimated grade F').nth(n - 1).waitFor();
  // One bar moved on its own; it is kept for next time.
  await cards.first().getByLabel('End Semester Exam').fill('100');
  await page.reload();
  await page.getByRole('button', { name: 'Estimate CGPA' }).click();
  const est2 = page.getByRole('region', { name: 'Estimate CGPA' });
  await est2.locator('article').first().getByText('100%').waitFor();
  // A year and semester picked here only change the estimate, and stay picked.
  const sem = est2.getByRole('tablist', { name: 'Estimate semester' });
  assert.equal(await sem.getByRole('tab', { name: 'Even Sem' }).getAttribute('aria-selected'), 'true');
  await sem.getByRole('tab', { name: 'Odd Sem' }).click();
  await est2.getByText('No courses for this term on the ERP yet, so there is nothing to estimate.').waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Estimate CGPA' }).click();
  const est3 = page.getByRole('region', { name: 'Estimate CGPA' });
  await est3.getByText('No courses for this term on the ERP yet, so there is nothing to estimate.').waitFor();
  await page.goto(`${st.app}/marks`);
  assert.equal(await page.getByRole('tablist', { name: 'Semester' }).getByRole('tab', { name: 'Even Sem' }).getAttribute('aria-selected'), 'true', 'the rest of the app keeps its semester');
  await page.goto(`${st.app}/cgpa`);
  await page.getByRole('button', { name: 'Estimate CGPA' }).click();
  await page.getByRole('button', { name: 'Back to the synced semester' }).click();
  await page.getByRole('region', { name: 'Estimate CGPA' }).locator('article').first().waitFor();
  await ctx.close();
});

test('calculator: rounding, both lines, validation, saved results', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/calculator`);
  await page.getByLabel('Classes held').fill('39');
  await page.getByLabel('Classes attended').fill('33');
  await page.getByText('84.62% before rounding up').waitFor();
  await page.getByText('You’re on the 85% line. Missing the next class drops you below it.').waitFor();
  // The calculator follows the one global target; it has no 75/85 switch of its own.
  await page.getByRole('link', { name: 'Change the target' }).click();
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  await page.getByRole('tablist', { name: 'Target attendance' }).getByRole('tab', { name: /^75%/ }).click();
  await page.goto(`${st.app}/calculator`);
  await page.getByLabel('Classes held').fill('39');
  await page.getByLabel('Classes attended').fill('33');
  await page.getByText(/You can miss \d+ more and still show 75%\./).waitFor();
  await page.getByLabel('Classes attended').fill('40');
  await page.getByText('You can’t attend more classes than were held.').waitFor();
  await page.getByLabel('Classes attended').fill('33');
  await page.getByLabel('Save this result as').fill('Operating Systems');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const saved = page.getByRole('region', { name: 'Saved results' });
  await saved.getByText('Operating Systems').waitFor();
  await page.getByRole('tab', { name: 'By component' }).click();
  await page.getByLabel('Lecture %').fill('80');
  await page.getByLabel('Practical %').fill('100');
  await page.getByText('86.67% before rounding up').waitFor();
  await saved.getByRole('button', { name: 'Delete Operating Systems' }).click();
  assert.equal(await page.getByRole('region', { name: 'Saved results' }).count(), 0);
  await ctx.close();
});

test('forecast: marking days moves the projection, Reset restores it', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/forecast`);
  await page.getByRole('heading', { name: 'Forecast' }).waitFor();
  const daa = page.getByRole('listitem').filter({ hasText: 'Design and Analysis of Algorithms' });
  const flat = async () => (await daa.innerText()).replace(/\s+/g, '');
  const before = await flat();
  await page.getByRole('button', { name: 'Mark absent' }).click();
  await page.waitForTimeout(300);
  assert.notEqual(await flat(), before, 'absent days drop the projection');
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.waitForTimeout(300);
  assert.equal(await flat(), before, 'Reset brings the projection back');
  // Sundays are holidays and cannot be marked.
  const sunday = page.locator('button[aria-label*=": holiday"]').first();
  assert.equal(await sunday.isDisabled(), true, 'Sundays count as holidays');
  await ctx.close();
});

test('forecast: right-click a day to mark its classes one by one; press and hold on a phone', async () => {
  {
    const { ctx, page } = await ctxFor('main', { viewport: { width: 1280, height: 860 } });
    await page.goto(`${st.app}/forecast`);
    await page.getByRole('heading', { name: 'Forecast' }).waitFor();
    // Next month: a whole month of days inside the window, whatever today is.
    await page.getByRole('button', { name: 'Next month' }).click();
    // By date: a holiday has no dots, so a locator by dots would move on to another day.
    const key = await page.locator('button[data-day]:not([disabled]):has(.day-marks)').nth(1).getAttribute('data-day');
    const day = page.locator(`button[data-day="${key}"]`);
    const impact = page.locator('section[aria-label="Projected impact"] ul');
    const before = await impact.innerText();
    await day.click({ button: 'right' });
    const panel = page.getByRole('dialog', { name: /day \d+ \w+$/ });
    await panel.waitFor();
    await page.waitForTimeout(400);
    // Beside the day it was opened on, inside the window.
    const [d, p] = [await day.boundingBox(), await panel.boundingBox()];
    assert.ok(p.x >= d.x + d.width || p.x + p.width <= d.x, 'beside the day');
    assert.ok(p.y >= 0 && p.y + p.height <= 860 && p.x + p.width <= 1280, 'inside the window');
    // One class missed: the day is partly absent and the projection moves.
    const classes = panel.getByRole('list', { name: 'Classes' }).getByRole('listitem');
    const n = await classes.count();
    assert.ok(n > 1, 'a day with classes');
    await classes.first().getByRole('button', { name: 'Absent', exact: true }).click();
    await page.getByText('· 1 partly').waitFor();
    assert.match(await day.getAttribute('aria-label'), new RegExp(`: 1 of ${n} classes absent$`));
    assert.match(await panel.innerText(), new RegExp(`${n - 1} present · 1 absent`));
    assert.notEqual(await impact.innerText(), before, 'one class missed moves the projection');
    // The whole day at once, and back.
    await panel.getByRole('button', { name: 'All absent' }).click();
    assert.match(await day.getAttribute('aria-label'), /: absent$/);
    await panel.getByRole('button', { name: 'Holiday' }).click();
    assert.match(await day.getAttribute('aria-label'), /: holiday$/);
    await panel.getByRole('button', { name: 'All present' }).click();
    assert.match(await day.getAttribute('aria-label'), /: present$/);
    assert.equal(await impact.innerText(), before, 'all present again brings the projection back');
    // Escape closes it and gives the day its focus back; Shift+F10 opens it from the keyboard.
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-day')), key);
    await page.keyboard.press('Shift+F10');
    await panel.waitFor();
    // Focus moves in once the panel has opened (two frames on), to the day's first choice, not the close button.
    await page.waitForFunction(() => document.activeElement?.textContent === 'All present');
    // Saved on this device: a reload brings the marks back, window and all.
    await classes.first().getByRole('button', { name: 'Absent', exact: true }).click();
    await page.mouse.click(4, 4);
    await panel.waitFor({ state: 'detached' });
    // Whitespace aside: a figure that just changed is drawn digit by digit (its pop-in), a fresh one whole.
    const flat = async () => (await impact.innerText()).replace(/\s+/g, '');
    const marked = await flat();
    await page.reload();
    await page.getByRole('heading', { name: 'Forecast' }).waitFor();
    await page.getByText('· 1 partly').waitFor();
    assert.equal(await flat(), marked, 'the same projection after a reload');
    await page.getByRole('button', { name: 'Next month' }).click();
    assert.match(await day.getAttribute('aria-label'), new RegExp(`: 1 of ${n} classes absent$`));
    await ctx.close();
  }
  {
    // A phone: press and hold opens the day as a sheet, and the lift that ends the hold doesn't mark it.
    const { ctx, page } = await ctxFor('main', { hasTouch: true, isMobile: true });
    await page.goto(`${st.app}/forecast`);
    await page.getByRole('heading', { name: 'Forecast' }).waitFor();
    await page.getByText('Press and hold a day to mark its classes one by one.').waitFor();
    await page.getByRole('button', { name: 'Next month' }).click();
    const key = await page.locator('button[data-day]:not([disabled]):has(.day-marks)').nth(1).getAttribute('data-day');
    const day = page.locator(`button[data-day="${key}"]`);
    await day.scrollIntoViewIfNeeded();
    const b = await day.boundingBox();
    const touch = { pointerType: 'touch', isPrimary: true, pointerId: 5, button: 0, buttons: 1, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 };
    await day.dispatchEvent('pointerdown', touch);
    await page.waitForTimeout(650);
    await day.dispatchEvent('pointerup', { ...touch, buttons: 0 });
    await day.dispatchEvent('click', { detail: 1 });
    const sheet = page.getByRole('dialog', { name: /^Classes on / });
    await sheet.waitFor();
    assert.match(await day.getAttribute('aria-label'), /: present$/, 'the hold opened the day without marking it');
    await sheet.getByRole('list', { name: 'Classes' }).getByRole('listitem').nth(1).getByRole('button', { name: 'Absent', exact: true }).click();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await sheet.waitFor({ state: 'detached' });
    assert.match(await day.getAttribute('aria-label'), /: 1 of \d+ classes absent$/);
    // A tap still cycles: a partly absent day goes to absent.
    await day.dispatchEvent('pointerdown', touch);
    await day.dispatchEvent('pointerup', { ...touch, buttons: 0 });
    await day.dispatchEvent('click', { detail: 1 });
    assert.match(await day.getAttribute('aria-label'), /: absent$/);
    assert.equal(await page.getByRole('dialog').count(), 0);
    await ctx.close();
  }
});

test('forecast: Estimate bunk days asks for a target and marks the best days to skip', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/forecast`);
  await page.getByRole('heading', { name: 'Forecast' }).waitFor();
  await page.getByRole('button', { name: 'Estimate bunk days' }).click();
  const sheet = page.getByRole('dialog', { name: 'Estimate bunk days' });
  await sheet.getByText('Finish every course on at least').waitFor();
  const target = sheet.getByRole('textbox', { name: 'Finish every course on at least' });
  assert.equal(await target.inputValue(), '85', 'starts from the app’s target');
  const count = async () => Number(await sheet.getByTestId('bunk-count').innerText());
  const at85 = await count();
  // A lower bar never leaves fewer days to skip.
  await target.fill('75');
  await page.waitForTimeout(200);
  const at75 = await count();
  assert.ok(at75 >= at85, `75% allows ${at75} days, 85% ${at85}`);
  // Every course the list leaves at or above the line, or it says why it couldn't.
  const finals = await sheet.locator('ul:not([aria-label]) li span.tnum').allInnerTexts();
  const shortNote = await sheet.getByText(/can’t reach 75% even going to every class left/).count();
  if (!shortNote) for (const f of finals) if (/^\d+%/.test(f)) assert.ok(Number(f.match(/^(\d+)%/)[1]) >= 75, `ends at ${f}`);
  if (at75 > 0) {
    const days = await sheet.getByRole('list', { name: 'Days you can skip' }).getByRole('listitem').count();
    assert.equal(days, at75);
    // Every other class day is listed as a day to go.
    const classDays = Number((await sheet.getByText(/of \d+ class days? left/).innerText()).match(/of (\d+)/)[1]);
    const go = await sheet.getByRole('list', { name: 'Days you need to go' }).getByRole('listitem').count().catch(() => 0);
    assert.equal(days + go, classDays);
    await sheet.getByRole('button', { name: 'Show on the calendar' }).click();
    await sheet.waitFor({ state: 'hidden' });
    await page.getByText(new RegExp(`· ${at75} absent`)).waitFor();
  }
  await ctx.close();
});

test('history: a month of days coloured by attendance, and one day’s periods', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/history`);
  await page.getByRole('heading', { name: 'History' }).waitFor();
  await page.getByRole('list', { name: 'Legend' }).waitFor();
  // Every day that had classes is a button; the first class day had absences only.
  const days = page.locator('button[aria-label*=" attended"]');
  assert.ok((await days.count()) > 0, 'the calendar has days with classes');
  // The page opens on the newest month with records; walk back to the first one.
  const prev = page.getByRole('button', { name: 'Previous month' });
  for (let i = 0; i < 6 && (await page.locator('button[aria-label*="0 of"]').count()) === 0; i++) {
    await prev.click();
    await page.waitForTimeout(120);
  }
  const red = page.locator('button[aria-label*="0 of"]').first();
  assert.equal(await red.count(), 1, 'a day with no attendance');
  await red.click();
  await page.getByText('Absent').first().waitFor();
  // The day's dots are its periods, one each, in the list's order and states.
  const dotsOf = async () =>
    page.locator('section[aria-label="Attendance calendar"] button[aria-pressed="true"] > span[aria-hidden] > span').evaluateAll((els) =>
      els.map((e) => (e.className.includes('bg-safe') ? 'P' : e.className.includes('bg-det') ? 'A' : '-')).join(''),
    );
  const listOf = async () =>
    page.locator('section[aria-label^="Periods on"] ol > li').evaluateAll((els) =>
      els.map((e) => ({ safe: 'P', detained: 'A' })[e.getAttribute('data-tone')] ?? '-').join(''),
    );
  assert.equal(await dotsOf(), await listOf(), 'dots match the day');
  assert.match(await page.locator('section[aria-label^="Periods on"]').innerText(), /0 attended/);
  // A day where everything was attended.
  const green = page.locator('button[aria-label*=" attended"]').last();
  await green.click();
  await page.waitForTimeout(150);
  assert.match(await page.locator('section[aria-label^="Periods on"]').innerText(), /Attended/);
  assert.equal(await dotsOf(), await listOf(), 'dots match the day');
  assert.ok((await dotsOf()).length > 0);
  await ctx.close();
});

test('history shortcut: phones get a pill beside the Attendance title, desktop keeps its sidebar only', async () => {
  for (const width of [320, 390]) {
    const { ctx, page } = await ctxFor('main', { viewport: { width, height: 760 } });
    await page.goto(st.app);
    const title = page.getByRole('heading', { name: 'Attendance', exact: true, level: 1 });
    await title.waitFor();
    const pill = page.getByRole('main').getByRole('link', { name: 'History', exact: true });
    await pill.waitFor();
    // Measure the layout at rest: the page's entrance (and a fresh tab's intro) moves things for a moment.
    await page.evaluate(() =>
      Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))),
    );
    const [h, b] = [await title.boundingBox(), await pill.boundingBox()];
    assert.ok(Math.abs(h.y + h.height / 2 - (b.y + b.height / 2)) <= 1.5, `centred on the title at ${width}px`);
    assert.ok(b.x >= h.x + h.width, `beside the title, not under it, at ${width}px`);
    assert.ok(b.x + b.width <= width - 15, `inside the gutter at ${width}px`);
    assert.equal(await pill.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height < 40), true, 'one line');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `no sideways scroll at ${width}px`);
    if (width === 390) {
      // The dock is untouched: four sections plus More, and History is still in the More sheet.
      const dock = page.getByRole('navigation', { name: 'Sections' });
      assert.deepEqual(
        (await dock.locator('li').allInnerTexts()).map((t) => t.trim()),
        ['Attendance', 'Timetable', 'Plan', 'Forecast', 'More'],
      );
      await dock.getByRole('button', { name: 'More' }).click();
      const more = page.getByRole('dialog', { name: 'More' });
      await more.getByRole('link', { name: /History/ }).waitFor();
      await page.keyboard.press('Escape');
      await more.waitFor({ state: 'detached' });
      // It opens the existing History page; More lights up there and Back returns to Attendance.
      await pill.click();
      await page.waitForURL(/\/attenly\/history$/);
      await page.getByRole('heading', { name: 'History', level: 1 }).waitFor();
      assert.equal(await dock.locator('li[data-active="true"]').innerText(), 'More');
      await page.goBack();
      await title.waitFor();
      assert.equal(await dock.locator('li[data-active="true"]').innerText(), 'Attendance');
    }
    await ctx.close();
  }
  const { ctx, page } = await ctxFor('main', { viewport: { width: 1440, height: 900 } });
  await page.goto(st.app);
  await page.getByRole('heading', { name: 'Attendance', exact: true, level: 1 }).waitFor();
  assert.equal(await page.getByRole('main').getByRole('link', { name: 'History', exact: true }).isVisible(), false, 'no shortcut on desktop');
  await page.getByRole('complementary').getByRole('link', { name: 'History' }).waitFor();
  await ctx.close();
});

test('nav: the sync pill never overlaps a nav item at any width', async () => {
  for (const width of [1024, 1152, 1280, 1440, 1920]) {
    const { ctx, page } = await ctxFor('main', { viewport: { width, height: 900 } });
    await page.goto(st.app);
    await page.getByRole('article').first().waitFor();
    const pill = await page.getByRole('button', { name: /^Sync status/ }).boundingBox();
    const links = page.getByRole('navigation', { name: 'Sections' }).first().getByRole('link');
    const count = await links.count();
    assert.ok(pill, `${width}px: the pill is on screen`);
    for (let i = 0; i < count; i++) {
      const b = await links.nth(i).boundingBox();
      if (!b) continue; // hidden below lg
      const overlaps = !(pill.x >= b.x + b.width || b.x >= pill.x + pill.width || pill.y >= b.y + b.height || b.y >= pill.y + pill.height);
      assert.equal(overlaps, false, `${width}px: the pill overlaps nav item ${i}`);
    }
    await ctx.close();
  }
});

test('sync pill: a fast stop says what happened and offers a retry', async () => {
  const { ctx, page } = await ctxFor('main');
  try {
    await page.goto(st.app);
    await page.getByRole('article').first().waitFor();
    // A warm session skips the login, so drop it: this is a session the ERP ended.
    await mongo.db('skipwise').collection('erpSessions').deleteMany({});
    await control({ knobs: { rateLimitLogins: true } });
    await page.getByRole('button', { name: /^Sync status/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Sync status' });
    await dialog.getByRole('button', { name: /Sync now|Try again/ }).click();
    // Not a bare "failed": the pill names the cause, and the last data is still shown.
    await page.getByRole('button', { name: /ERP busy, showing last sync/ }).waitFor({ timeout: 25_000 });
    await dialog.getByRole('button', { name: 'Try again' }).waitFor();
    await dialog.getByText(/rate-limiting logins/).waitFor();
    await page.keyboard.press('Escape');
  } finally {
    await control({ knobs: { rateLimitLogins: false } });
    await ctx.close();
  }
});

test('force sync is one patient wait: a timer, no second request, and it can be stopped', async () => {
  const { ctx, page } = await ctxFor('main');
  try {
    await page.goto(st.app);
    await page.getByRole('article').first().waitFor();
    let next = 'real';
    let tries = 0;
    await page.route('**/api/erp/hard-sync', async (route) => {
      if (JSON.parse(route.request().postData() ?? '{}').mode !== 'patient') return route.continue();
      tries++;
      const how = next;
      // A slow ERP: the answer takes a while to come.
      await new Promise((r) => setTimeout(r, how === 'hang' ? 8_000 : 3_500));
      try {
        if (how === 'real') return await route.continue();
        await route.fulfill({ status: 504, json: { ok: false, code: 'erp_slow', error: 'The ERP didn’t finish within 4.5 minutes.' } });
      } catch {
        /* the page stopped waiting: nothing to answer */
      }
    });
    await page.getByRole('button', { name: /^Sync status/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Sync status' });
    await dialog.getByText(/Waits up to 4\.5 min instead of giving up/).waitFor();
    assert.equal(await dialog.getByText(/up to 20 times/).count(), 0, 'no more 20 tries');

    // It waits, with a running timer, and goes through on the one request.
    await dialog.getByRole('button', { name: 'Force sync' }).click();
    await dialog.getByText(/Force sync · waiting 0:0[1-9]/).waitFor({ timeout: 5_000 });
    await dialog.getByText(/Synced\. The ERP took 0:0\d/).waitFor({ timeout: 30_000 });
    assert.equal(tries, 1);

    // A wait that runs out says so, and is not asked again.
    tries = 0;
    next = 'slow';
    await dialog.getByRole('button', { name: 'Force sync' }).click();
    await dialog.getByText(/the ERP still hadn’t finished/).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1_500);
    assert.equal(tries, 1, 'one request, never a second');

    // Stop waiting ends it at once.
    tries = 0;
    next = 'hang';
    await dialog.getByRole('button', { name: 'Force sync' }).click();
    await dialog.getByRole('button', { name: 'Stop waiting' }).click();
    await dialog.getByText(/Stopped waiting after 0:0\d/).waitFor({ timeout: 5_000 });
    assert.equal(tries, 1);
    await page.keyboard.press('Escape');
  } finally {
    await ctx.close();
  }
});

test('feedback: the answer is one of the ERP’s five, kept on this device, and filed on every form', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/feedback`);
  await page.getByRole('heading', { name: 'Feedback', exact: true }).waitFor();
  const radios = page.getByRole('radio');
  assert.deepEqual(await radios.evaluateAll((els) => els.map((e) => e.value)), ['Excellent', 'Very good', 'Good', 'Satisfactory', 'Unsatisfactory']);
  assert.equal(await page.getByRole('radio', { name: 'Good', exact: true }).isChecked(), true, 'Good until changed');
  await page.locator('label').filter({ hasText: /^Excellent$/ }).click();
  await page.getByText('answered “Excellent” on every question').waitFor();
  await page.reload();
  await page.getByText('answered “Excellent” on every question').waitFor();
  assert.equal(await page.getByRole('radio', { name: 'Excellent' }).isChecked(), true, 'kept after a reload');
  const sent = page.waitForResponse((r) => r.url().includes('/api/erp/feedback'));
  await page.getByRole('button', { name: 'Force submit' }).click();
  const res = await sent;
  assert.equal(JSON.parse(res.request().postData() ?? '{}').answer, 'Excellent');
  await page.getByText(/Feedback is in for all \d+ faculty forms/).waitFor({ timeout: 60_000 });
  const first = page.locator('details').first();
  await first.locator('summary').click();
  await first.getByText('Excellent', { exact: true }).first().waitFor();
  await ctx.close();
});

test('payments: every fee order, and its receipt read from the ERP', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/payments`);
  await page.getByRole('heading', { name: 'Payments', exact: true }).waitFor();
  await page.getByText('SBI:P-96539:T-1793586750').waitFor();
  await page.getByText('Semester-2 Tuition Fee').first().waitFor();
  await page.getByText('HDF:P-96539:T-1791714022').waitFor();
  // The pending order says so.
  await page.getByText('Pending').waitFor();
  await page.getByRole('button', { name: 'Receipt' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Online payment receipt' });
  await sheet.getByText('TEST STUDENT').waitFor();
  await sheet.getByText('TUITION FEE-Semester-2 Tuition Fee').waitFor();
  await sheet.getByText('*** TEST AMOUNT RUPEES ONLY ***.').waitFor();
  await sheet.getByRole('button', { name: 'Print' }).waitFor();
  await page.keyboard.press('Escape');
  // The semester ledger and what is still owed, read from the ERP's fee structure.
  await page.getByText('₹45,000 due on the ERP').waitFor();
  const ledger = page.getByRole('region', { name: 'Semester fees' });
  await ledger.getByText('Year 2 · Even').waitFor();
  await ledger.getByText('₹45,000 due').waitFor();
  await ledger.getByText('Settled').waitFor();
  await ledger.getByText('HDF:P-96539:T-1793500002').waitFor();
  await ctx.close();
});

test('marks: internals by component, the exam room, and mid-term papers question by question', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/marks`);
  await page.getByRole('heading', { name: 'Marks', exact: true }).waitFor();
  const daa = page.getByRole('article', { name: 'Design and Analysis of Algorithms' });
  await daa.waitFor();
  // Mid-term 24/45 → 10.667 of 20; practical 93/100 → 13.95 of 15; MOOCs still to come, worth 20 on the handout.
  await daa.getByText('24.62', { exact: true }).waitFor();
  await daa.getByText('of 35 so far').waitFor();
  await daa.getByText('2 of 3 components marked').waitFor();
  const moocs = daa.getByRole('listitem').filter({ hasText: 'MOOCs Evaluation' });
  await moocs.getByText('Awaiting marks').waitFor();
  await moocs.getByText('—/20', { exact: true }).waitFor();
  // Question-wise marks: "1 C" (0) and "3 B" (-2 on the ERP) were both wrong.
  const midTerm = daa.getByRole('button', { name: /Mid-Term Examination/ });
  await midTerm.click();
  assert.equal(await midTerm.getAttribute('aria-expanded'), 'true');
  const q = (label) => daa.getByText(label, { exact: true }).locator('..');
  await q('Q1.C').getByText('0', { exact: true }).waitFor();
  await q('Q3.B').getByText('0', { exact: true }).waitFor();
  // Question marks out before the maximum, weight and totals (-1 and "A" on the ERP) are added up.
  const os = page.getByRole('article', { name: 'Operating Systems' });
  await os.getByText('2 of 3 components marked').waitFor();
  const early = os.getByRole('button', { name: /Mid-Term Examination/ });
  // A mid-term is out of 45; its weight (20) comes from the course's handout: 20.5/45 → 9.111 of 20.
  await early.getByText('20.5/45').waitFor();
  await early.getByText('9.11/20').waitFor();
  // A mid-term leads with its marks out of 45, the weighted ones small beside them; other components the other way round.
  const bold = (row) => row.locator('.font-semibold').innerText();
  assert.equal(await bold(early), '20.5/45');
  assert.equal(await bold(os.getByRole('button', { name: /Practical Continuous Evaluation/ })), '13.95/15');
  await early.getByText('Halfway through · 7 of 9').waitFor();
  await early.click();
  // The whole paper is listed, the two questions the ERP has no column for included.
  assert.deepEqual(await os.getByText(/^Q\d/).allInnerTexts(), ['Q1.A', 'Q1.B', 'Q1.C', 'Q2.A', 'Q2.B', 'Q2.C', 'Q3.A', 'Q3.B', 'Q3.C']);
  // 0 and -2 both score 0.
  for (const [label, shown] of [['Q2.C', '0'], ['Q2.B', '0'], ['Q2.A', 'Pending'], ['Q3.C', 'Pending']]) {
    await os.getByText(label, { exact: true }).locator('..').getByText(shown, { exact: true }).waitFor();
  }
  await os.getByText('Added up from these questions; the ERP hasn’t declared the total yet.').waitFor();
  const rooms = page.getByRole('region', { name: 'Exam rooms' });
  await rooms.getByText('C-204').waitFor();
  // Another semester has no internals.
  // Year and semester are separate segmented pickers; the synced year (2026–27) is already chosen.
  assert.equal(await page.getByRole('tablist', { name: 'Year' }).getByRole('tab', { name: /2026–27/ }).getAttribute('aria-selected'), 'true');
  await page.getByRole('tablist', { name: 'Semester' }).getByRole('tab', { name: 'Odd Sem' }).click();
  await page.getByText('No internal marks on the ERP for Odd Sem 2026-2027 yet.').waitFor();
  // Mid-term papers live on their own screen now.
  await page.getByRole('link', { name: /Mid-term booklets/ }).waitFor();
  await ctx.close();
});

test('booklets: marks question by question, and the scan read from the ERP', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/booklets`);
  await page.getByRole('heading', { name: 'Booklets', exact: true }).waitFor();
  const card = (name) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const daa = card('Design and Analysis of Algorithms');
  // Booklets show per-question marks only — no reconstructed paper total or meter.
  await daa.getByRole('button', { name: '4 questions' }).click();
  // The button now reads "Hide questions" and says it is expanded.
  assert.equal(await daa.getByRole('button', { name: 'Hide questions' }).getAttribute('aria-expanded'), 'true');
  await daa.getByText('Q1.A').waitFor();
  // The scan streams through Attenly as a PDF, although the ERP labels it text/html.
  const href = await daa.getByRole('link', { name: 'Open scan' }).getAttribute('href');
  const res = await page.request.get(new URL(href, st.app).toString());
  assert.equal(res.status(), 200);
  assert.equal(res.headers()['content-type'], 'application/pdf');
  assert.equal((await res.body()).subarray(0, 4).toString(), '%PDF');
  // A paper the ERP has no scan for says so; its questions still list, including an undeclared one.
  const os = card('Operating Systems');
  await os.getByText('No scan on the ERP').waitFor();
  await os.getByRole('button', { name: '4 questions' }).click();
  await os.getByText('Pending').waitFor();
  await ctx.close();
});

test('courses: by year and term, with faculty', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/courses`);
  await page.getByRole('heading', { name: 'Courses', exact: true }).waitFor();
  // The synced term (Year 2, Even Sem 2026-2027) is shown first.
  const year = page.getByRole('tablist', { name: 'Year' });
  assert.equal(await year.getByRole('tab', { name: /^Year 2/ }).getAttribute('aria-selected'), 'true');
  assert.equal(await page.getByRole('tablist', { name: 'Term' }).getByRole('tab', { name: /Even/ }).getAttribute('aria-selected'), 'true');
  const daa = page.getByRole('article', { name: 'Design and Analysis of Algorithms' });
  await daa.waitFor();
  await daa.getByText('Ravi Kumar').first().waitFor();
  await daa.getByText('Sita Lakshmi').waitFor();
  await daa.getByText('Lecture').first().waitFor();
  await daa.getByText('Practical').first().waitFor();
  await page.getByRole('article', { name: 'Technical Skills for Engineers' }).getByText('Skilling').first().waitFor();
  // Year 1 has older courses (spread over later pages of the ERP's tab).
  await year.getByRole('tab', { name: /^Year 1/ }).click();
  await page.getByRole('article', { name: /Problem Solving with C/i }).waitFor();
  await page.getByRole('article', { name: /Linear Algebra and Calculus/i }).getByText('Suresh Naidu').first().waitFor();
  assert.equal(await page.getByRole('article', { name: 'Design and Analysis of Algorithms' }).count(), 0);
  await ctx.close();
});

test('profile: academic details, the bus seat and the counselling diary', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/profile`);
  await page.getByRole('heading', { name: 'Test Student One' }).waitFor();
  await page.getByRole('region', { name: 'Academic' }).getByText('R24').waitFor();
  const bus = page.getByRole('region', { name: 'Bus' });
  await bus.getByText('214', { exact: true }).waitFor();
  await bus.getByText('22', { exact: true }).waitFor();
  const diary = page.getByRole('region', { name: 'Counselling diary' });
  await diary.getByText('Called a parent about attendance in Computer Networks.').waitFor();
  await diary.getByText('Spoke to parent').waitFor();
  // Personal details are not shown.
  assert.equal(await page.getByText('01-01-2006').count(), 0);
  await ctx.close();
});

test('circulars: newest first, documents read from the ERP', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/circulars`);
  await page.getByRole('heading', { name: 'Circulars' }).waitFor();
  const first = page.getByRole('link', { name: /Mid-term examination schedule/ });
  await first.waitFor();
  // A circular without a document is not a link.
  await page.getByText('Campus closed on account of a public holiday').waitFor();
  assert.equal(await page.getByRole('link', { name: /Campus closed/ }).count(), 0);
  const href = await first.getAttribute('href');
  const res = await page.request.get(new URL(href, st.app).toString());
  assert.equal(res.status(), 200);
  assert.equal(res.headers()['content-type'], 'application/pdf');
  await ctx.close();
});

test('forecast: the last instruction day is picked on the calendar and saved to the account', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/forecast`);
  await page.getByRole('heading', { name: 'Forecast' }).waitFor();
  const trigger = page.getByRole('button', { name: /Last instruction day/ });
  assert.match(await trigger.innerText(), /Month end/, 'unset by default');
  // A semester student: Attenly can't know it, so it asks.
  await page.getByText('Add your last instruction day').waitFor();
  const before = await page.locator('section[aria-label="Projected impact"]').innerText();

  await trigger.click();
  const sheet = page.getByRole('dialog', { name: 'Last instruction day' });
  await sheet.waitFor();
  // Two months out ends the window later, so more classes are projected.
  await sheet.getByRole('button', { name: 'Next month' }).click();
  await sheet.getByRole('button', { name: 'Next month' }).click();
  await sheet.locator('button[aria-pressed]').last().click();
  await page.waitForTimeout(400);

  const label = await trigger.innerText();
  assert.ok(!label.includes('Month end'), 'a date replaced the month end');
  assert.equal(await page.getByText('Add your last instruction day').count(), 0, 'no longer asked for');
  const after = await page.locator('section[aria-label="Projected impact"]').innerText();
  assert.match(after, /through \d{1,2} \w{3} \d{4}/, 'the copy names the window end');
  assert.notEqual(after.replace(/\s+/g, ''), before.replace(/\s+/g, ''), 'the projection window grew');

  // Stored on the user, so a fresh page load (new client, same session) has it.
  await page.reload();
  await page.getByRole('heading', { name: 'Forecast' }).waitFor();
  assert.equal(await trigger.innerText(), label, 'kept across a reload');
  const doc = await mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
  assert.match(String(doc.lastInstructionDay), /^\d{4}-\d{2}-\d{2}$/, 'saved in the database');

  // And it can be cleared again.
  await trigger.click();
  await page.getByRole('dialog', { name: 'Last instruction day' }).getByRole('button', { name: 'Use month end' }).click();
  await page.waitForTimeout(400);
  assert.match(await trigger.innerText(), /Month end/);
  const cleared = await mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
  assert.equal(cleared.lastInstructionDay, null);
  await ctx.close();
});

test('settings: class timings start from the ERP’s own, are saved to the account, and reset', async () => {
  const { ctx, page } = await ctxFor('main');
  try {
    await page.goto(`${st.app}/settings#timings`);
    const form = page.getByRole('form', { name: 'Class timings' });
    await form.waitFor();
    // The mock ERP prints P1 (09:00-09:50) … P5 (1:40-2:30), the afternoon on a 12-hour clock.
    assert.match(await page.getByTestId('timings-status').innerText(), /From the times your ERP timetable prints/);
    assert.equal(await form.getByLabel(/^P\d+ starts$/).count(), 6);
    assert.equal(await form.getByLabel('P1 starts').inputValue(), '09:00');
    assert.equal(await form.getByLabel('P5 starts').inputValue(), '13:40');
    const save = form.getByRole('button', { name: 'Save timings' });
    assert.equal(await save.isDisabled(), true, 'nothing changed yet');
    // An end before its start is refused.
    await form.getByLabel('P2 ends').fill('09:10');
    await save.click();
    await form.getByRole('alert').filter({ hasText: 'P2 has to end after it starts.' }).waitFor();
    await form.getByLabel('P2 ends').fill('10:40');
    await form.getByLabel('P1 starts').fill('08:30');
    await save.click();
    await page.getByTestId('timings-status').filter({ hasText: 'Saved for this account.' }).waitFor();
    const doc = await mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
    const timings = doc.accounts.find((a) => a.universityId === '9900000001').timings;
    // Only the period changed is the account's own; the rest keep following the ERP's times.
    assert.deepEqual(timings, [{ period: 1, start: '08:30', end: '09:50' }]);
    // Every screen goes by them: the timetable's first Monday class starts at 8:30.
    await page.goto(`${st.app}/timetable?day=Mon`);
    await page.getByRole('heading', { name: 'Timetable' }).waitFor();
    // On a phone the week grid is drawn but hidden; the time is in it either way.
    await page.getByText('8:30 am').first().waitFor({ state: 'attached' });
    // Reset: back to the ERP's own times.
    await page.goto(`${st.app}/settings#timings`);
    await page.getByRole('button', { name: 'Reset timings' }).click();
    await page.getByTestId('timings-status').filter({ hasText: /From the times your ERP timetable prints/ }).waitFor();
    const after = await mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
    assert.equal(after.accounts.some((a) => a.timings), false);
  } finally {
    await ctx.close();
  }
});

test('settings: the target (a preset, any figure, or a course’s own) drives every screen', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/settings`);
  assert.equal(await page.getByLabel('Floor (%)').count(), 0, 'no separate floor');
  assert.equal(await page.getByLabel('Cruise line (%)').count(), 0, 'no separate cruise line');
  const presets = page.getByRole('tablist', { name: 'Target attendance' });
  await presets.getByRole('tab', { name: /^75%/ }).click();
  // At 75 the copy must name the condonation floor, not detention.
  await page.getByText(/Budgets aim at 75%: the condonation floor/).waitFor();
  await page.goto(`${st.app}/calculator`);
  await page.getByText('Aim for 75%').waitFor();
  await page.goto(`${st.app}/forecast`);
  await page.getByRole('heading', { name: 'Forecast' }).waitFor();
  await page.getByRole('link', { name: /^Target\s*75%$/ }).waitFor();
  // The college's band on a card does not move with the target.
  await page.goto(st.app);
  const os = page.getByRole('article', { name: 'Operating Systems' });
  await os.waitFor();
  await os.getByText('CONDONATION', { exact: true }).waitFor();
  await page.getByText(/Budgets aim at\s*75%/).waitFor();

  // Any whole figure: typed, then stepped.
  await page.goto(`${st.app}/settings`);
  await presets.getByRole('tab', { name: /^Custom/ }).click();
  const yours = page.getByRole('group', { name: 'Your target' });
  await yours.getByRole('textbox').fill('80');
  await yours.getByRole('textbox').press('Enter');
  await page.getByText(/Budgets aim at 80%: inside the condonation band/).waitFor();
  await yours.getByRole('button', { name: 'One percent higher' }).click();
  await page.getByText(/Budgets aim at 81%/).waitFor();
  // Operating Systems is at 78%: under 81, so its card counts classes to 81.
  await page.goto(st.app);
  await os.getByText(/to reach 81%\.$/).waitFor();
  await page.goto(`${st.app}/forecast`);
  await page.getByRole('link', { name: /^Target\s*81%$/ }).waitFor();

  // A course of its own: Operating Systems aims at 75 while the rest keep 81.
  await page.goto(`${st.app}/settings#course-targets`);
  const row = page.locator('#course-targets .grouped > div').filter({ hasText: 'Operating Systems' });
  await row.getByRole('button', { name: 'Set own' }).click();
  await row.getByRole('textbox').fill('75');
  await row.getByRole('textbox').press('Enter');
  await row.getByText('own target').waitFor();
  await page.goto(st.app);
  await os.getByText(/to spare\.$/).waitFor();
  await page.getByText(/Budgets aim at\s*81%,\s*1 with their own/).waitFor();
  // Up next, Plan and the timetable read the same per-course target as the card.
  await page.goto(`${st.app}/timetable`);
  const legend = page.getByRole('region', { name: 'Courses this week' });
  await legend.getByRole('button', { name: /Operating Systems/ }).getByText(/to spare/).waitFor();
  await legend.getByRole('button', { name: /Probability and Statistics/ }).waitFor();

  // Back to one target for every course.
  await page.goto(`${st.app}/settings#course-targets`);
  await row.getByRole('button', { name: /^Use 81% for 24CS2203 again$/ }).click();
  await row.getByText('uses 81%').waitFor();
  await page.getByRole('button', { name: 'Back to 85%' }).click();
  assert.equal(await presets.getByRole('tab', { name: /^85%/ }).getAttribute('aria-selected'), 'true');
  await page.getByText(/can still be condoned down to 75%/).waitFor();
  await ctx.close();
});

test('accounts: add, switch, make primary, remove', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('button', { name: 'Link another ERP account' }).click();
  const sheet = page.getByRole('dialog', { name: 'Link another ERP account' });
  await linkVia(page, '9900000002', 'other-pass-2');
  await sheet.getByLabel('Name for this account').fill('Sibling');
  await sheet.getByRole('button', { name: 'Link and sync' }).click();
  await page.getByRole('article', { name: 'Electrical Machines' }).waitFor();
  await page.getByText('Showing Sibling').waitFor();
  // switch back from the account menu
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('button', { name: /^9900000001/ }).click();
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
  // settings: make primary, then remove (two taps)
  await page.goto(`${st.app}/settings`);
  const card = page.locator('li').filter({ hasText: 'Sibling' });
  await card.getByRole('button', { name: 'Make primary' }).click();
  await card.getByText('primary').waitFor();
  await card.getByRole('button', { name: 'Remove' }).click();
  await card.getByRole('button', { name: 'Remove it and its data' }).click();
  await page.locator('li').filter({ hasText: 'Sibling' }).waitFor({ state: 'detached' });
  const doc = await mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
  assert.equal(doc.accounts.length, 1);
  assert.equal(doc.erpUid, '9900000001');
  assert.equal(await mongo.db('skipwise').collection('snapshots').countDocuments({ googleId: st.users.main.sub, universityId: '9900000002' }), 0);
  await ctx.close();
});

test('accounts: a nickname is set and cleared in Settings, and names the account in the menu', async () => {
  const { ctx, page } = await ctxFor('main', { viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${st.app}/settings`);
    const card = page.locator('#accounts li').filter({ hasText: '9900000001' });
    await card.getByRole('button', { name: 'Add nickname for 9900000001' }).click();
    const field = card.getByLabel('Nickname for 9900000001');
    await field.fill('  Me \t again  ');
    await field.press('Enter');
    await card.getByText('Me again', { exact: true }).waitFor();
    const doc = () => mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
    assert.equal((await doc()).accounts.find((a) => a.universityId === '9900000001').label, 'Me again');
    await page.locator('aside').getByRole('button', { name: /Account/ }).click();
    await page.getByRole('dialog', { name: 'Account' }).getByText('Me again', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    // Kept on reload; Escape puts an edit back; empty clears it.
    await page.reload();
    await card.getByText('Me again', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Rename Me again (9900000001)' }).click();
    await field.fill('Nope');
    await field.press('Escape');
    await card.getByText('Me again', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Rename Me again (9900000001)' }).click();
    await field.fill('');
    await card.getByRole('button', { name: 'Save', exact: true }).click();
    await card.getByRole('button', { name: 'Add nickname for 9900000001' }).waitFor();
    assert.equal((await doc()).accounts.find((a) => a.universityId === '9900000001').label, undefined);
  } finally {
    await ctx.close();
  }
});

test('a password changed on the ERP pauses syncing until it is re-entered', async () => {
  await control({ password: { id: '9900000001', value: 'new-erp-pass' } });
  // The background refresh logs in again (and notices) once the saved session's login is
  // half an hour old; the button reuses it. Make the cloud data stale and drop the saved
  // session, exactly as it is then.
  await mongo.db('skipwise').collection('snapshots').updateMany({ googleId: st.users.main.sub }, { $set: { syncedAt: new Date(Date.now() - 10 * 60_000) } });
  await mongo.db('skipwise').collection('erpSessions').deleteMany({});
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  await page.getByRole('button', { name: 'Password needed' }).waitFor({ timeout: 30_000 });
  await page.getByText('The ERP rejected the saved password. Enter your current ERP password.').first().waitFor();
  await page.getByRole('button', { name: 'Enter password' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Enter your ERP password' });
  await sheet.waitFor();
  await linkVia(page, null, 'new-erp-pass');
  await sheet.getByRole('button', { name: 'Save password and sync' }).click();
  await page.getByRole('button', { name: /Synced just now/ }).waitFor({ timeout: 30_000 });
  const doc = await mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
  assert.equal(doc.erpPass, undefined);
  // Sealed, and the seal names its key (p2.<fingerprint>.) so other deployments can tell it apart.
  assert.match(doc.creds, /^p2\.[0-9a-f]+\./, 'the new password is stored encrypted');
  assert.ok(!JSON.stringify(doc).includes('new-erp-pass'));
  await control({ password: { id: '9900000001', value: 'kl-test-pass' } });
  // Back to the original password, as an older build's plain-text copy: the next write seals it.
  await mongo
    .db('skipwise')
    .collection('users')
    .updateOne(
      { googleId: st.users.main.sub },
      { $set: { erpPass: 'kl-test-pass', 'accounts.0.erpPass': 'kl-test-pass' }, $unset: { creds: '', 'accounts.0.creds': '' } },
    );
  await ctx.close();
});

test('P0-04: a Sunday holiday counts only periods scheduled on Sunday', async () => {
  const sunday = new Date();
  sunday.setUTCDate(sunday.getUTCDate() + 7 - sunday.getUTCDay());
  const date = sunday.toISOString().slice(0, 10);
  for (const day of ['Sun', 'Mon']) {
    const { ctx, page } = await ctxFor('main');
    try {
      await page.route('**/api/data*', async (route) => {
        const response = await route.fetch();
        const data = await response.json();
        data.snapshot.syncedAt = new Date().toISOString();
        data.holidays = [{ name: 'Sunday break', from: date, to: date }];
        const period = data.snapshot.timetable.flatMap((d) => d.periods)[0];
        data.snapshot.timetable = [{ day, periods: [period] }];
        await route.fulfill({ response, json: data });
      });
      await page.goto(`${st.app}/holidays`);
      const row = page.getByRole('listitem').filter({ hasText: 'Sunday break' });
      const text = await row.innerText();
      if (day === 'Sun') assert.match(text, /1 class off/);
      else assert.doesNotMatch(text, /class(?:es)? off/);
    } finally {
      await ctx.close();
    }
  }
});

test('holidays and room changes are saved to the Google account and come back on reload', async () => {
  const { ctx, page } = await ctxFor('main');
  const users = mongo.db('skipwise').collection('users');
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date();
  const from = key(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2));
  const to = key(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 4));
  await page.goto(`${st.app}/holidays`);
  await page.getByRole('heading', { name: 'Holidays', exact: true }).waitFor();
  await page.getByLabel('Name').fill('Exam break');
  await page.getByLabel('First day').fill(from);
  await page.getByLabel('Last day').fill(to);
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/prefs') && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: /^Add / }).click();
  assert.equal((await saved).status(), 200);
  await page.getByRole('button', { name: /Remove Exam break/ }).waitFor();
  let doc = await users.findOne({ googleId: st.users.main.sub });
  assert.deepEqual(doc.holidays.map((h) => [h.from, h.to, h.name]), [[from, to, 'Exam break']]);

  await page.goto(`${st.app}/settings`);
  await page.getByLabel(/^Updated room for /).first().fill('C-999');
  await page.getByRole('button', { name: 'Save rooms' }).click();
  await page.locator('#room-changes').getByRole('button', { name: 'Reset rooms' }).waitFor();
  await page.waitForFunction(() => document.querySelector('#room-changes button[type=submit]')?.disabled);
  doc = await users.findOne({ googleId: st.users.main.sub });
  assert.equal(doc.roomChanges.length, 1);
  assert.equal(doc.roomChanges[0].updated, 'C-999');

  // Another browser of the same Google account sees both.
  const other = await ctxFor('main');
  await other.page.goto(`${st.app}/holidays`);
  await other.page.getByRole('button', { name: /Remove Exam break/ }).waitFor();
  await other.page.goto(`${st.app}/settings`);
  await other.page.locator('#room-changes input[value="C-999"]').waitFor();
  await other.ctx.close();

  // The screen changes as soon as a preference is edited; the database once its save answers
  // (lib/serial-saves.ts sends it right after showing it). Wait for the answer before reading it.
  const prefSaved = () => page.waitForResponse((r) => r.url().endsWith('/api/prefs') && r.request().method() === 'PATCH');
  await page.goto(`${st.app}/holidays`);
  const holidayRemoved = prefSaved();
  await page.getByRole('button', { name: /Remove Exam break/ }).click();
  await page.getByText('No holidays coming up').waitFor();
  assert.equal((await holidayRemoved).status(), 200);
  await page.goto(`${st.app}/settings`);
  const roomsReset = prefSaved();
  await page.locator('#room-changes').getByRole('button', { name: 'Reset rooms' }).click();
  await page.locator('#room-changes input[value="C-999"]').waitFor({ state: 'detached' });
  assert.equal((await roomsReset).status(), 200);
  doc = await users.findOne({ googleId: st.users.main.sub });
  assert.deepEqual(doc.holidays, []);
  assert.deepEqual(doc.roomChanges, []);
  await ctx.close();
});

test('a holiday added while the page still loads isn’t undone by the older answer landing after it', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/holidays`);
  await page.getByRole('heading', { name: 'Holidays', exact: true }).waitFor();
  // The next load's answer is read before the holiday is saved and arrives well after it.
  let release;
  const held = new Promise((r) => (release = r));
  let landed = 0;
  await page.route('**/api/data*', async (route) => {
    const response = await route.fetch();
    if (landed++ === 0) await held;
    await route.fulfill({ response });
  });
  await page.reload({ waitUntil: 'commit' });
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 5);
  await page.getByLabel('Name').fill('Late answer');
  await page.getByLabel('First day').fill(`${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`);
  const prefs = () => page.waitForResponse((r) => r.url().endsWith('/api/prefs') && r.request().method() === 'PATCH');
  const saved = prefs();
  await page.getByRole('button', { name: /^Add / }).click();
  assert.equal((await saved).status(), 200);
  const remove = page.getByRole('button', { name: /Remove Late answer/ });
  await remove.waitFor();
  const settled = page.waitForResponse((r) => r.url().includes('/api/data'));
  release();
  await settled;
  await page.waitForTimeout(800);
  assert.equal(await remove.count(), 1, 'still there');
  assert.ok(landed >= 2, 'the answer from before the change was asked for again');
  const removed = prefs();
  await remove.click();
  assert.equal((await removed).status(), 200);
  await ctx.close();
});

test('theme: light and OLED from Settings, kept on this device, no flash on reload', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/settings`);
  const theme = page.locator('#theme');
  await theme.getByRole('tab', { name: 'Light' }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.reload({ waitUntil: 'commit' });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light', 'set before the page paints');
  await page.locator('#theme').getByRole('tab', { name: 'OLED' }).click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)');
  await page.locator('#theme').getByRole('tab', { name: 'Dark' }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('attenly:theme')), null);
  await ctx.close();
});

test('theme: the top-right button flips dark and light at once, both ways, and Settings follows', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  const toggle = page.getByTestId('theme-toggle').first();
  await toggle.waitFor();
  // Phones: the switch sits at the far right of the top bar, inside the window, clear of the sync pill and the account button.
  const bar = page.locator('header.topbar');
  const boxes = await Promise.all(
    [bar.getByRole('button', { name: /^Sync status/ }), bar.getByRole('button', { name: /^Account/ }), toggle].map((l) => l.boundingBox()),
  );
  const [pill, account, sw] = boxes;
  assert.ok(pill && account && sw, 'all three are on screen');
  assert.ok(pill.x + pill.width <= account.x && account.x + account.width <= sw.x, 'pill, account, switch, left to right without overlap');
  assert.ok(sw.x + sw.width <= 390, 'the switch fits the window');
  assert.equal(await toggle.getAttribute('aria-label'), 'Switch to light mode');
  await toggle.click();
  // At once: no animation in between.
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  assert.equal(await page.evaluate(() => localStorage.getItem('attenly:theme')), 'light');
  assert.equal(await toggle.getAttribute('aria-label'), 'Switch to dark mode');
  await page.goto(`${st.app}/settings`);
  // The saved choice is read after hydration.
  await page.waitForFunction(() => document.querySelector('#theme [role="tab"][aria-selected="true"]')?.textContent?.includes('Light'));
  await page.getByTestId('theme-toggle').first().click();
  await page.waitForFunction(() => !document.documentElement.dataset.theme);
  // Settings' own picker follows the switch without a reload.
  await page.waitForFunction(() => document.querySelector('#theme [role="tab"][aria-selected="true"]')?.textContent?.includes('Dark'));
  assert.equal(await page.evaluate(() => localStorage.getItem('attenly:theme')), null);
  await ctx.close();
});

test('exact percentages: whole, one or two decimals, cut and never rounded', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/settings`);
  const exact = page.locator('#exact');
  await exact.getByRole('tab', { name: '1 decimal' }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="exact-preview-figure"]')?.textContent === '84.9%');
  await page.goto(st.app);
  const ring = (re) => page.locator('main article .sr-only').filter({ hasText: re }).first();
  await ring(/^\d{1,3}\.\d$/).waitFor({ state: 'attached' });
  await page.goto(`${st.app}/settings`);
  await page.locator('#exact').getByRole('tab', { name: '2 decimals' }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="exact-preview-figure"]')?.textContent === '84.96%');
  await page.goto(st.app);
  await ring(/^\d{1,3}\.\d\d$/).waitFor({ state: 'attached' });
  await page.goto(`${st.app}/settings`);
  await page.locator('#exact').getByRole('tab', { name: 'Whole' }).click();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('attenly:settings:v2')).pctDecimals), 0);
  await ctx.close();
});

test('tab bar navigates on phones; the rest live under More; desktop shows every section', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  const tabs = page.getByRole('navigation', { name: 'Sections' }).last();
  await tabs.getByRole('link', { name: 'Timetable' }).click();
  await page.waitForURL(/\/timetable$/);
  await tabs.getByRole('link', { name: 'Forecast' }).click();
  await page.waitForURL(/\/forecast$/);
  await tabs.getByRole('button', { name: 'More' }).click();
  const more = page.getByRole('dialog', { name: 'More' });
  await more.getByRole('link', { name: 'History' }).click();
  await page.waitForURL(/\/history$/);
  await more.waitFor({ state: 'detached' });
  await tabs.getByRole('button', { name: 'More' }).click();
  await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Holidays' }).click();
  await page.waitForURL(/\/holidays$/);
  await tabs.getByRole('button', { name: 'More' }).click();
  await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'CGPA' }).click();
  await page.waitForURL(/\/cgpa$/);
  await tabs.getByRole('button', { name: 'More' }).click();
  await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Marks' }).click();
  await page.waitForURL(/\/marks$/);
  assert.equal(await tabs.getByRole('button', { name: 'More' }).getAttribute('aria-expanded'), 'false');
  await ctx.close();
  const desk = await ctxFor('main', { viewport: { width: 1440, height: 900 } });
  await desk.page.goto(st.app);
  const nav = desk.page.getByRole('navigation', { name: 'Sections' }).first();
  await nav.getByRole('link', { name: 'Payments' }).click();
  await desk.page.waitForURL(/\/payments$/);
  await nav.getByRole('link', { name: 'Settings' }).click();
  await desk.page.waitForURL(/\/settings$/);
  await desk.ctx.close();
});

test('semester: Change picks another right there, it stays after a reload, and Reset goes back to automatic', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
  await page.getByText('Even Sem 2026-2027').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Reset' }).count(), 0, 'nothing to reset while automatic');

  // Change opens the year and semester on the Attendance screen itself.
  await page.getByRole('button', { name: 'Change' }).first().click();
  const panel = page.getByRole('group', { name: 'Change semester' });
  await panel.getByText(/Automatic: the newest semester you have courses in, now Even Sem 2026-2027/).waitFor();
  assert.ok(page.url().endsWith('/') || !page.url().includes('/settings'), 'no trip to Settings');
  await panel.getByLabel('Academic year').selectOption({ label: '2025-2026' });
  await panel.getByLabel('Semester', { exact: true }).selectOption({ label: 'Odd Sem' });
  const synced = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'));
  await panel.getByRole('button', { name: 'Show Odd Sem 2025-2026' }).click();
  const res = await synced;
  assert.equal(JSON.parse(res.request().postData() ?? '{}').mode, 'patient', 'a semester change waits for a slow ERP');
  assert.equal((await res.json()).code, 'synced');
  await page.getByRole('article', { name: 'Computer Organization' }).waitFor();
  await panel.getByRole('button', { name: 'Showing Odd Sem 2025-2026' }).waitFor();

  // Kept with the account: a reload still shows the pick.
  await page.reload();
  await page.getByRole('article', { name: 'Computer Organization' }).waitFor();
  await page.getByText('Odd Sem 2025-2026').first().waitFor();
  await page.waitForTimeout(1_500);
  assert.equal(await page.getByText('Even Sem 2026-2027').count(), 0, 'still the picked semester after a reload');

  // Reset, beside Change, puts it back to automatic, and that stays too.
  const back = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'));
  await page.getByRole('button', { name: 'Reset' }).click();
  assert.equal((await (await back).json()).code, 'synced');
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
  await page.reload();
  await page.getByText('Even Sem 2026-2027').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Reset' }).count(), 0);

  // Settings still has the same choice, under Semester.
  await page.goto(`${st.app}/settings#semester`);
  await page.getByText('Showing Even Sem 2026-2027.').waitFor();
  await ctx.close();
});

test('settings: Remove up next bar takes the bar off Attendance, on this device, until switched back', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(st.app);
  await page.getByRole('region', { name: 'Up next' }).waitFor();
  await page.goto(`${st.app}/settings#up-next`);
  const sw = page.getByRole('switch', { name: 'Remove up next bar' });
  assert.equal(await sw.getAttribute('aria-checked'), 'false');
  await sw.click();
  assert.equal(await sw.getAttribute('aria-checked'), 'true');
  await page.goto(st.app);
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
  assert.equal(await page.getByRole('region', { name: 'Up next' }).count(), 0, 'the bar is gone');
  await page.reload();
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
  assert.equal(await page.getByRole('region', { name: 'Up next' }).count(), 0, 'and stays gone after a reload');
  await page.goto(`${st.app}/settings#up-next`);
  await page.getByRole('switch', { name: 'Remove up next bar' }).click();
  await page.goto(st.app);
  await page.getByRole('region', { name: 'Up next' }).waitFor();
  await ctx.close();
});

test('attendance register down on the ERP: the home screen says so; kept numbers are dated', async () => {
  const forceSync = async (page) => {
    await page.getByRole('button', { name: /Synced|Not synced|Sync failed/ }).click();
    const done = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'));
    await page.getByRole('dialog', { name: 'Sync status' }).getByRole('button', { name: 'Sync now' }).click();
    assert.equal((await (await done).json()).code, 'synced');
    await page.keyboard.press('Escape');
  };
  const { ctx, page } = await ctxFor('main', { reducedMotion: 'reduce' });
  await page.goto(st.app);
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
  await control({ knobs: { attendanceDbDown: true } });
  await forceSync(page);
  const notice = page.getByRole('status').filter({ hasText: 'KL ERP’s attendance register is down' });
  await notice.getByText(/These numbers are from just now/).waitFor();
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();

  // Nothing read for this term yet (the real ERP on 3 Nov 2026): no courses, no empty-term message.
  await mongo.db('skipwise').collection('snapshots').deleteMany({ googleId: st.users.main.sub });
  await page.evaluate(() => localStorage.clear()); // a first visit: nothing cached on the device either
  const synced = page.waitForResponse((r) => r.url().endsWith('/api/erp/hard-sync'));
  await page.reload();
  assert.equal((await (await synced).json()).code, 'synced');
  await notice.getByText(/Attenly checks again on every sync/).waitFor();
  await page.getByText('Even Sem 2026-2027').first().waitFor();
  assert.equal(await page.getByRole('article').count(), 0);
  assert.equal(await page.getByText(/The ERP shows no attendance/).count(), 0);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  assert.deepEqual(r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical').map((v) => v.id), []);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/register-down.png`, fullPage: true });

  await control({ knobs: { attendanceDbDown: false } });
  await forceSync(page);
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
  assert.equal(await notice.count(), 0);
  await ctx.close();
});

/* ------------------------------------------------------------------ */
/* Motion (plans/): computed timings, and frames sampled one at a time */
/* ------------------------------------------------------------------ */

/** The main user with a linked account, whichever tests ran before. */
async function mainWithData(opts) {
  const u = await mongo.db('skipwise').collection('users').findOne({ googleId: st.users.main.sub });
  const { ctx, page } = await ctxFor('main', opts);
  await page.goto(st.app);
  if (!u) {
    await linkVia(page, '9900000001', 'kl-test-pass');
    await page.getByRole('button', { name: 'Link and sync' }).click();
  }
  // Any course will do: the motion checks don't depend on which semester an earlier test left showing.
  await page.getByRole('article').first().waitFor();
  return { ctx, page };
}

/**
 * Reads `selector` on every animation frame for `ms` while `act` runs, and
 * returns [{ t, ...reading }]. `kind` picks the reading: the element's x
 * translation, its opacity and transform, or an SVG arc's dash offset.
 */
async function sampleFrames(page, selector, kind, ms, act) {
  await page.evaluate(
    ({ selector, kind, ms }) => {
      window.__frames = [];
      window.__framesDone = false;
      const t0 = performance.now();
      const read = (el) => {
        const cs = getComputedStyle(el);
        if (kind === 'x') return { x: new DOMMatrixReadOnly(cs.transform).m41 };
        if (kind === 'overlay') return { o: Number(cs.opacity), tf: cs.transform };
        return { dash: parseFloat(cs.strokeDashoffset) };
      };
      const tick = (t) => {
        const el = document.querySelector(selector);
        if (el) window.__frames.push({ t: t - t0, ...read(el) });
        if (t - t0 < ms) requestAnimationFrame(tick);
        else window.__framesDone = true;
      };
      requestAnimationFrame(tick);
    },
    { selector, kind, ms },
  );
  await act();
  await page.waitForFunction(() => window.__framesDone, null, { timeout: ms + 5000 });
  return page.evaluate(() => window.__frames);
}

/** How long a sampled value took from its first change to settling within `eps` of where it ended. */
function settleMs(frames, key, eps = 0.5) {
  const start = frames[0][key];
  const end = frames[frames.length - 1][key];
  const moved = frames.findIndex((f) => Math.abs(f[key] - start) > eps);
  let last = moved;
  for (let i = moved; i < frames.length; i++) if (Math.abs(frames[i][key] - end) > eps) last = i;
  return moved < 0 ? 0 : frames[Math.min(last + 1, frames.length - 1)].t - frames[moved].t;
}

test('motion: reduced motion keeps the fades and drops the movement', async () => {
  const { ctx, page } = await mainWithData({ reducedMotion: 'reduce' });
  // Pages and cards fade in, without rising and without a stagger.
  const entrance = await page.evaluate(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    return { page: cs('.page-in').animationName, card: cs('.rise').animationName, delay: cs('.rise').animationDelay };
  });
  assert.deepEqual(entrance, { page: 'fade', card: 'fade', delay: '0s' });

  // The sync popover fades in place: its opacity passes through the middle, its transform never leaves none.
  const pop = await sampleFrames(page, '.t-dropdown', 'overlay', 700, () =>
    page.getByRole('button', { name: /Synced|Not synced|Sync failed/ }).click(),
  );
  assert.ok(pop.length > 0, 'the popover was sampled');
  assert.ok(pop.some((f) => f.o > 0.05 && f.o < 0.95), 'the popover fades in');
  assert.deepEqual([...new Set(pop.map((f) => f.tf))], ['none'], 'the popover never scales or moves');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Sync status' }).waitFor({ state: 'detached' });

  // The More sheet fades where it sits instead of sliding up from the bottom edge.
  const sheet = await sampleFrames(page, '.t-modal', 'overlay', 700, () =>
    page.getByRole('navigation', { name: 'Sections' }).last().getByRole('button', { name: 'More' }).click(),
  );
  assert.ok(sheet.some((f) => f.o > 0.05 && f.o < 0.95), 'the sheet fades in');
  assert.deepEqual([...new Set(sheet.map((f) => f.tf))], ['none'], 'the sheet never slides');
  assert.equal(sheet[sheet.length - 1].o, 1, 'the sheet ends fully shown');
  await page.keyboard.press('Escape');

  // The jumped-to highlight is colour only, so it stays.
  const flash = await page.evaluate(() => {
    const el = document.querySelector('article');
    el.classList.add('flash');
    return getComputedStyle(el).animationName;
  });
  assert.equal(flash, 'flash', 'the course highlight still plays');
  await ctx.close();
});

test('motion: the dock pill and the tabs pill slide alike, under 300ms, without overshooting', async () => {
  const { ctx, page } = await mainWithData();
  const timing = (sel) =>
    page.evaluate((sel) => {
      const cs = getComputedStyle(document.querySelector(sel));
      const first = (v) => v.split(/,(?![^(]*\))/)[0].trim();
      return { property: first(cs.transitionProperty), duration: first(cs.transitionDuration), easing: first(cs.transitionTimingFunction) };
    }, sel);
  const dock = await timing('.dock-pill');
  assert.deepEqual(dock, { property: 'transform', duration: '0.26s', easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });

  // Attendance → Timetable, one frame at a time: the pill lands without passing its target.
  const frames = await sampleFrames(page, '.dock-pill', 'x', 3000, () =>
    page.getByRole('navigation', { name: 'Sections' }).last().getByRole('link', { name: 'Timetable' }).click(),
  );
  await page.waitForURL(/\/timetable$/);
  const from = frames[0].x;
  const to = frames[frames.length - 1].x;
  assert.ok(to > from + 20, `the pill moved right (${from} → ${to})`);
  assert.ok(frames.some((f) => f.x > from + 1 && f.x < to - 1), 'the pill slides through the frames between');
  const peak = Math.max(...frames.map((f) => f.x));
  assert.ok(peak <= to + 0.5, `the pill overshot its target by ${(peak - to).toFixed(1)}px`);
  const took = settleMs(frames, 'x');
  assert.ok(took <= 300, `the pill settled in ${took.toFixed(0)}ms`);

  // The Settings tabs slide on the same curve and duration.
  await page.goto(`${st.app}/settings`);
  await page.locator('.t-tabs-pill').first().waitFor({ state: 'attached' });
  const tabs = await timing('.t-tabs-pill');
  assert.deepEqual({ duration: tabs.duration, easing: tabs.easing }, { duration: dock.duration, easing: dock.easing });
  await ctx.close();
});

test('motion: a ring answers input in 300ms; the first-paint sweep keeps 800ms', async () => {
  // A fresh tab plays the intro once: its rings sweep in slowly, flagged data-sweep.
  const { ctx, page } = await mainWithData();
  const sweep = await page.evaluate(() => {
    const arc = document.querySelector('article .ring-arc[data-sweep]');
    return arc && { duration: getComputedStyle(arc).transitionDuration, easing: getComputedStyle(arc).transitionTimingFunction };
  });
  assert.deepEqual(sweep, { duration: '0.8s', easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });

  // The calculator's ring follows the numbers typed into it, fast.
  await page.goto(`${st.app}/calculator`);
  await page.getByLabel('Classes held').fill('40');
  await page.getByLabel('Classes attended').fill('16');
  const arc = '[aria-live="polite"] .ring-arc';
  await page.locator(arc).waitFor({ state: 'attached' });
  const answer = await page.evaluate((arc) => {
    const el = document.querySelector(arc);
    return { sweep: el.hasAttribute('data-sweep'), duration: getComputedStyle(el).transitionDuration, easing: getComputedStyle(el).transitionTimingFunction };
  }, arc);
  assert.deepEqual(answer, { sweep: false, duration: '0.3s', easing: 'cubic-bezier(0.77, 0, 0.175, 1)' });
  await page.waitForTimeout(1000);
  const frames = await sampleFrames(page, arc, 'dash', 1500, () => page.getByLabel('Classes attended').fill('36'));
  const moved = Math.abs(frames[frames.length - 1].dash - frames[0].dash);
  assert.ok(moved > 50, `the arc moved (${moved.toFixed(0)} units)`);
  const took = settleMs(frames, 'dash');
  assert.ok(took <= 360, `the arc settled ${took.toFixed(0)}ms after the keystroke`);
  await ctx.close();
});

test('motion: the settings switch eases its press like every other control', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/settings`);
  const sw = page.getByRole('switch', { name: 'Leave out classes held before I registered' });
  await sw.waitFor();
  const t = await sw.evaluate((el) => {
    const cs = getComputedStyle(el);
    // Split on the commas between transitions, not the ones inside cubic-bezier(…).
    const list = (v) => v.split(/,(?![^(]*\))/).map((s) => s.trim());
    const i = list(cs.transitionProperty).indexOf('transform');
    return i < 0 ? null : { duration: list(cs.transitionDuration)[i], easing: list(cs.transitionTimingFunction)[i] };
  });
  assert.deepEqual(t, { duration: '0.16s', easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
  await ctx.close();
});

test('motion: the sign-in rings sweep on the shared easing token', async () => {
  const { ctx, page } = await ctxFor(null);
  await page.goto(st.app);
  await page.getByRole('heading', { name: 'Your KL attendance, without the ERP.' }).waitFor();
  const easings = await page.evaluate(() => [...document.querySelectorAll('.ring-arc')].map((el) => getComputedStyle(el).transitionTimingFunction));
  assert.equal(easings.length, 3, 'three hero rings');
  assert.deepEqual([...new Set(easings)], ['cubic-bezier(0.22, 1, 0.36, 1)']);
  await ctx.close();
});

test('accessibility: no serious or critical WCAG 2.2 AA issues on any screen', async () => {
  const problems = [];
  // The light theme has its own palette (warm cream), so its contrast is checked too, on phones.
  const runs = [
    [null, { width: 390, height: 844 }, null],
    ['main', { width: 390, height: 844 }, null],
    ['main', { width: 1440, height: 900 }, null],
    ['main', { width: 390, height: 844 }, 'light'],
  ];
  for (const [who, viewport, theme] of runs) {
    const { ctx, page } = await ctxFor(who, { viewport, reducedMotion: 'reduce' });
    if (theme) await ctx.addInitScript((t) => localStorage.setItem('attenly:theme', t), theme);
    for (const path of who ? ['/', '/timetable', '/plan', '/forecast', '/history', '/payments', '/cgpa', '/marks', '/booklets', '/courses', '/profile', '/circulars', '/calculator', '/settings', '/privacy'] : ['/', '/privacy']) {
      await page.goto(st.app + path, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      if (theme) assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')) {
        problems.push(`${who ?? 'signed-out'} ${viewport.width}px${theme ? ' ' + theme : ''} ${path}: ${v.id} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
      }
    }
    await ctx.close();
  }
  assert.deepEqual(problems, []);
});

test('sign out returns to the gate', async () => {
  const { ctx, page } = await ctxFor('main');
  await page.goto(`${st.app}/settings`);
  await page.getByRole('button', { name: 'Sign out of Google' }).click();
  await page.getByRole('heading', { name: 'Your KL attendance, without the ERP.' }).waitFor({ timeout: 20_000 });
  await ctx.close();
});

test('reset mock', async () => {
  await resetMock();
});
