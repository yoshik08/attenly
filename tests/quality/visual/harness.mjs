/**
 * Deterministic browser harness for screenshots and runtime metrics: a production build served
 * by `next start` (no database, no ERP), every /api request answered from
 * tests/quality/visual/data.json, the clock fixed at the fixture's time, Asia/Kolkata, reduced
 * motion, a fixed device scale. Two runs of one build give the same pixels; two builds differ
 * only where their UI does.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const DATA = JSON.parse(readFileSync(join(ROOT, 'tests/quality/visual/data.json'), 'utf8'));
/** One minute after the fixture's sync: fresh, so nothing asks for another. */
export const NOW = Date.parse(DATA.madeAt) + 60_000;

export const VIEWPORTS = {
  '375x812': { width: 375, height: 812 },
  '390x844': { width: 390, height: 844 },
  '430x932': { width: 430, height: 932 },
  '768x1024': { width: 768, height: 1024 },
  '1366x768': { width: 1366, height: 768 },
  '1440x900': { width: 1440, height: 900 },
  '1920x1080': { width: 1920, height: 1080 },
};
export const THEMES = ['dark', 'light', 'oled'];
/** Every user-facing route of the app; `/sync` only redirects and the gate is the signed-out state. */
export const ROUTES = [
  '/',
  '/timetable',
  '/forecast',
  '/plan',
  '/history',
  '/holidays',
  '/calculator',
  '/marks',
  '/booklets',
  '/courses',
  '/cgpa',
  '/payments',
  '/feedback',
  '/circulars',
  '/profile',
  '/settings',
  '/privacy',
];
export const SMOKE = {
  viewports: ['390x844', '1440x900'],
  themes: ['dark', 'light'],
  routes: ['/', '/timetable', '/forecast', '/cgpa', '/payments', '/settings', 'gate'],
};

/** Starts `next start` on `port` for the build in `cwd`; resolves once it answers. */
export async function serve({ cwd = ROOT, port = 3300, basePath = '/attenly' } = {}) {
  const env = {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: '1',
    NEXTAUTH_URL: `http://localhost:${port}${basePath}/api/auth`,
    NEXTAUTH_SECRET: 'visual-only-not-a-secret',
    // Nothing server-side is reached (every /api call is answered in the browser), but if one
    // were, it would fail here rather than go anywhere.
    MONGODB_URI: 'mongodb://127.0.0.1:9/none',
    ERP_BASE: 'http://127.0.0.1:9',
  };
  const url = `http://localhost:${port}${basePath}`;
  // Something already answering here (a server left from an earlier run) would be measured in
  // place of this build: refuse instead.
  const busy = await fetch(`http://localhost:${port}/`).then(
    () => true,
    () => false,
  );
  if (busy) throw new Error(`port ${port} is already in use: stop what is serving there first`);
  // Its own process group: `next start` runs the server in a child process, which a kill of
  // the parent alone leaves running (and listening on the port).
  const app = spawn(process.execPath, [resolve(cwd, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
    detached: true,
  });
  const stop = () => {
    try {
      process.kill(-app.pid, 'SIGTERM');
    } catch {
      app.kill();
    }
  };
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${url}/privacy`);
      if (r.ok) return { url, stop };
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error(`next start on ${port} did not answer`);
}

function apiAnswer(path, signedIn) {
  const p = path.replace(/^.*\/api\//, '/api/');
  const now = new Date(NOW).toISOString();
  if (p.startsWith('/api/auth/session'))
    return signedIn ? { user: { name: 'Test Student', email: 'student@example.com', image: null }, expires: '2099-01-01T00:00:00.000Z' } : {};
  if (p.startsWith('/api/auth/')) return {};
  if (p.startsWith('/api/data')) {
    if (!signedIn) return { signedIn: false, googleConfigured: true };
    return {
      signedIn: true,
      user: { name: 'Test Student', email: 'student@example.com', image: null },
      accounts: [
        {
          universityId: DATA.account,
          label: null,
          primary: true,
          needsPassword: false,
          lastError: null,
          lastSyncAt: DATA.snapshot.syncedAt,
          term: null,
          timings: null,
        },
      ],
      active: DATA.account,
      snapshot: DATA.snapshot,
      lastInstructionDay: null,
      holidays: [],
      roomChanges: [],
      freshMs: 180_000,
      serverNow: NOW,
      owner: 'visual',
    };
  }
  if (p.startsWith('/api/erp/records')) {
    const set = new URL(`http://x${p}`).searchParams.get('set');
    const data = DATA.records[set];
    return data ? { ok: true, data, fetchedAt: now } : { ok: false, error: 'Not in the visual fixture.' };
  }
  if (p.startsWith('/api/erp/hard-sync')) return { ok: true, code: 'fresh', snapshot: DATA.snapshot };
  return { ok: false, error: 'Not in the visual fixture.' };
}

/** A browser context in one theme and viewport with the fixture's data and clock. */
export async function context(browser, { viewport, theme, signedIn = true }) {
  const ctx = await browser.newContext({
    viewport: VIEWPORTS[viewport],
    deviceScaleFactor: 1,
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    reducedMotion: 'reduce',
    colorScheme: theme === 'light' ? 'light' : 'dark',
  });
  await ctx.addInitScript(
    ({ theme, account, signedIn }) => {
      try {
        localStorage.setItem('attenly:theme', theme);
        if (signedIn) localStorage.setItem('attenly-active-account', account);
        // The one-time intro animation counts as played (reduced motion skips it too).
        sessionStorage.setItem('attenly:painted', '1');
      } catch {}
    },
    { theme, account: DATA.account, signedIn },
  );
  await ctx.route('**/api/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(apiAnswer(route.request().url(), signedIn)) }),
  );
  return ctx;
}

export async function open(ctx, url) {
  const page = await ctx.newPage();
  await page.clock.setFixedTime(NOW);
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  // Entrance transitions are off under reduced motion; give layout one more frame to settle.
  await page.waitForTimeout(300);
  return page;
}

export function launch() {
  return chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined });
}
