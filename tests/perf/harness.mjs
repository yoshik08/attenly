/**
 * Shared pieces for the measurement scripts in tests/perf: a production stack started from
 * any checkout, and browser contexts that replay recorded API traffic at a fixed time, so two
 * builds of the app see exactly the same data, clock and theme.
 *
 * Nothing here reaches the real ERP or a real database: the stack is tests/stack.mjs (an
 * in-memory MongoDB and the mock ERP), and replayed contexts never reach even that.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? '/opt/pw-browsers/chromium_headless_shell';
export const TIMEZONE = 'Asia/Kolkata';
export const THEME_KEY = 'attenly:theme';

/** Starts `node <root>/tests/stack.mjs --prod` and waits for READY. `root` must hold a finished `next build`. */
export async function startStack(root, { appPort = 3300, mockPort = 4300, prod = true } = {}) {
  const proc = spawn(process.execPath, [join(root, 'tests/stack.mjs'), ...(prod ? ['--prod'] : [])], {
    cwd: root,
    env: { ...process.env, APP_PORT: String(appPort), MOCK_ERP_PORT: String(mockPort) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('stack did not start')), 180_000);
    proc.stdout.on('data', (b) => {
      if (b.toString().includes('READY')) {
        clearTimeout(t);
        resolve();
      }
    });
    proc.on('exit', (code) => reject(new Error(`stack exited ${code}`)));
  });
  const st = JSON.parse(readFileSync(join(root, 'tests/.stack.json'), 'utf8'));
  return {
    st,
    async stop() {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 500));
    },
  };
}

export async function addSession(ctx, st, user) {
  await ctx.addCookies([{ name: st.cookieName, value: st.users[user].cookie, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
}

/** The HAR with its recorded origin swapped for this stack's, so any port can replay it. */
function harFor(har, st) {
  const origin = new URL(st.app).origin;
  const recorded = JSON.parse(readFileSync(har, 'utf8')).log.entries[0]?.request.url;
  const from = recorded ? new URL(recorded).origin : origin;
  if (from === origin) return har;
  const out = har.replace(/\.har$/, `.${new URL(origin).port}.har`);
  if (!existsSync(out)) writeFileSync(out, readFileSync(har, 'utf8').split(from).join(origin));
  return out;
}

/**
 * A context that answers every /api request from a recorded HAR (never the server), with
 * Date fixed at the recording's time and the theme saved before any script runs.
 */
export async function replayContext(
  browser,
  { har, time, theme = 'dark', viewport, st, user = 'main', reducedMotion = 'no-preference', extraInit, clock = 'fixed' } = {},
) {
  const ctx = await browser.newContext({ viewport, timezoneId: TIMEZONE, locale: 'en-IN', reducedMotion, deviceScaleFactor: 1 });
  if (user) await addSession(ctx, st, user);
  await ctx.routeFromHAR(harFor(har, st), { url: /\/api\//, notFound: 'abort' });
  await ctx.addInitScript(
    ([key, t]) => {
      try {
        if (t === 'dark') localStorage.removeItem(key);
        else localStorage.setItem(key, t);
      } catch {}
    },
    [THEME_KEY, theme],
  );
  if (clock === 'shift') {
    // Date starts at the recording's time and runs on from there; performance.* stays real
    // (Playwright's clock replaces it, which the timing script reads).
    await ctx.addInitScript((t) => {
      const RealDate = Date;
      const delta = t - RealDate.now();
      class ShiftedDate extends RealDate {
        constructor(...a) {
          if (a.length === 0) super(RealDate.now() + delta);
          else super(...a);
        }
      }
      // Assigned rather than declared in the class body: the declaration's keyword is also a
      // Tailwind utility name, and Tailwind scans this file (docs/quality/integration.md).
      ShiftedDate.now = () => RealDate.now() + delta;
      globalThis.Date = ShiftedDate;
    }, time);
  }
  if (extraInit) await ctx.addInitScript(extraInit);
  const page = await ctx.newPage();
  if (clock === 'fixed') await page.clock.setFixedTime(time);
  return { ctx, page };
}

/** Waits until the page has nothing left to fetch, its fonts are in, and animations have run out. */
export async function settle(page, ms = 1200) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(ms);
}

export const PAGES = [
  '',
  'timetable',
  'plan',
  'forecast',
  'holidays',
  'history',
  'marks',
  'booklets',
  'courses',
  'cgpa',
  'payments',
  'circulars',
  'feedback',
  'calculator',
  'profile',
  'settings',
  'privacy',
  'sync',
];

export const VIEWPORTS = [
  [375, 812],
  [390, 844],
  [430, 932],
  [768, 1024],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
];

export const THEMES = ['dark', 'light', 'oled'];
