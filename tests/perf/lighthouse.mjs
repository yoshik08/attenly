/**
 * Lighthouse (mobile preset: simulated slow 4G, 4× CPU) on a production build, signed in to a
 * mock ERP account on the local stack. Lighthouse is not a dependency of the app: install it
 * anywhere and point LIGHTHOUSE at its CLI.
 *
 *   LIGHTHOUSE=/path/to/node_modules/.bin/lighthouse node tests/perf/lighthouse.mjs <root> <out.json> [runs=3]
 *
 * Each page is run `runs` times from a cold, cleared browser; the median performance run is kept.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { CHROMIUM, addSession, startStack } from './harness.mjs';

const [root, outFile, runsArg] = process.argv.slice(2);
const RUNS = Number(runsArg ?? 3);
const LH = process.env.LIGHTHOUSE ?? 'lighthouse';
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium';
const PAGES = process.env.LH_PAGES
  ? process.env.LH_PAGES.split(',').map((p) => (p === 'home' ? '' : p))
  : ['', 'timetable', 'forecast', 'cgpa', 'settings', 'privacy'];

const stack = await startStack(root, { appPort: 3600, mockPort: 4600 });
const { st } = stack;
const results = {};
try {
  // Link the mock account once, as the e2e tests do.
  const browser = await chromium.launch({ executablePath: CHROMIUM });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await addSession(ctx, st, 'main');
  const page = await ctx.newPage();
  await page.goto(st.app);
  await page.getByRole('heading', { name: 'Link your ERP account' }).waitFor();
  await page.waitForFunction(() => document.querySelector('input[id^="cap-"]')?.value.length > 0);
  await page.getByLabel('University ID', { exact: true }).fill('9900000001');
  await page.getByLabel('ERP password', { exact: true }).fill('kl-test-pass');
  await page.getByRole('button', { name: 'Link and sync' }).click();
  await page.getByRole('article', { name: 'Operating Systems' }).waitFor({ timeout: 120_000 });
  await browser.close();

  const dir = mkdtempSync(join(tmpdir(), 'lh-'));
  const headers = JSON.stringify({ Cookie: `${st.cookieName}=${st.users.main.cookie}` });
  for (const p of PAGES) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      const out = join(dir, `${p || 'home'}-${i}.json`);
      execFileSync(
        LH,
        [
          `${st.app}/${p}`,
          '--quiet',
          '--only-categories=performance,accessibility',
          '--output=json',
          `--output-path=${out}`,
          `--extra-headers=${headers}`,
          '--chrome-flags=--headless=new --no-sandbox',
        ],
        { env: { ...process.env, CHROME_PATH: CHROME }, stdio: ['ignore', 'ignore', 'inherit'] },
      );
      const r = JSON.parse(readFileSync(out, 'utf8'));
      const a = r.audits;
      runs.push({
        performance: Math.round(r.categories.performance.score * 100),
        accessibility: Math.round(r.categories.accessibility.score * 100),
        fcp: a['first-contentful-paint'].numericValue,
        lcp: a['largest-contentful-paint'].numericValue,
        tbt: a['total-blocking-time'].numericValue,
        cls: a['cumulative-layout-shift'].numericValue,
        si: a['speed-index'].numericValue,
        bootup: a['bootup-time'].numericValue,
        bytes: a['total-byte-weight'].numericValue,
        requests: a['network-requests']?.details?.items?.length ?? null,
      });
    }
    runs.sort((x, y) => x.performance - y.performance);
    results[`/${p}`] = { median: runs[Math.floor(runs.length / 2)], runs };
    const m = results[`/${p}`].median;
    console.log(
      `/${p}`.padEnd(12),
      `perf ${m.performance} · a11y ${m.accessibility} · FCP ${Math.round(m.fcp)} · LCP ${Math.round(m.lcp)} · TBT ${Math.round(m.tbt)} · CLS ${m.cls.toFixed(3)} · JS boot-up ${Math.round(m.bootup)} ms · ${Math.round(m.bytes / 1024)} KiB in ${m.requests} requests`,
    );
  }
} finally {
  await stack.stop();
}
writeFileSync(outFile, JSON.stringify(results, null, 2));
