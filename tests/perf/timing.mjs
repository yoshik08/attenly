/**
 * Load timings on the test profile: headless Chromium, 390×844, CPU slowed 4× through the
 * DevTools protocol, a production build, API replayed from the visual harness's HAR.
 *
 *   node tests/perf/timing.mjs <root> <harDir> <out.json> [runs=9]
 *   node tests/perf/timing.mjs --pair <rootA> <rootB> <harDir> <out.json> [runs=15]
 *
 * --pair serves two builds at once and alternates them run by run (A, B, A, B, …), so drift in
 * the machine's speed lands on both alike.
 *
 * cached:   a second visit while /api/data takes 3 s: the time until the first course card is
 *           on screen comes from this browser's own copy alone (what "opens immediately" means).
 * network:  a first visit (nothing cached), API answering at once.
 * Each also reports FCP, LCP, CLS, long tasks (TBT over 50 ms) and the JS heap after load and a
 * full garbage collection.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { CHROMIUM, replayContext, startStack } from './harness.mjs';

const pair = process.argv[2] === '--pair';
const [root, rootB, harDir, outFile, runsArg] = pair ? process.argv.slice(3) : [process.argv[2], null, ...process.argv.slice(3)];
const RUNS = Number(runsArg ?? (pair ? 15 : 9));
const CPU = 4;

function observe() {
  const m = { card: null, fcp: null, lcp: null, cls: 0, tbt: 0, longTasks: 0 };
  window.__timing = m;
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') m.fcp = e.startTime;
  }).observe({ type: 'paint', buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) m.lcp = e.startTime;
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) if (!e.hadRecentInput) m.cls += e.value;
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      m.longTasks++;
      m.tbt += Math.max(0, e.duration - 50);
    }
  }).observe({ type: 'longtask', buffered: true });
  const seen = () => {
    if (m.card == null && document.querySelector('article[aria-label="Operating Systems"]')) {
      // The frame that shows it: the next animation frame after it is in the DOM.
      const t = performance.now();
      m.card = t;
      requestAnimationFrame(() => (m.cardFrame = performance.now()));
    }
  };
  new MutationObserver(seen).observe(document, { childList: true, subtree: true });
}

const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const { time } = JSON.parse(readFileSync(join(harDir, 'meta.json'), 'utf8'));
const stack = await startStack(root, { appPort: 3500, mockPort: 4500 });
const stackB = pair ? await startStack(rootB, { appPort: 3550, mockPort: 4550 }) : null;
const browser = await chromium.launch({ executablePath: CHROMIUM });
const out = {
  profile: { viewport: '390x844', cpuSlowdown: CPU, runs: RUNS, build: 'next build (production)', browser: 'Chromium headless shell' },
  cached: [],
  network: [],
};

async function run(kind, on = stack) {
  const { ctx, page } = await replayContext(browser, {
    har: join(harDir, 'main.har'),
    time,
    viewport: { width: 390, height: 844 },
    st: on.st,
    extraInit: observe,
    clock: 'shift',
  });
  const cdp = await ctx.newCDPSession(page);
  try {
    if (kind === 'cached') {
      // First visit fills the cache, unthrottled.
      await page.goto(`${on.st.app}/`);
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      await page.waitForTimeout(800);
      // Then the network is slow: only the cached copy can paint the cards.
      await page.route(/\/api\/data/, async (route) => {
        await new Promise((r) => setTimeout(r, 3000));
        await route.fallback();
      });
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
    await page.goto(`${on.st.app}/`, { waitUntil: 'commit' });
    await page.getByRole('article', { name: 'Operating Systems' }).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(kind === 'cached' ? 3600 : 1500);
    const m = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      return { ...window.__timing, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd, heap: performance.memory?.usedJSHeapSize ?? null };
    });
    const doms = await page.evaluate(() => document.getElementsByTagName('*').length);
    // The JS heap after a full collection (performance.memory is coarse and depends on when GC last ran).
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    return { ...m, heap: usedSize, domNodes: doms };
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => undefined);
    await ctx.close();
  }
}

if (pair) {
  out.b = { cached: [], network: [] };
}
try {
  // One warm-up of each so the server's own first-request costs are not measured.
  await run('network');
  await run('cached');
  if (stackB) {
    await run('network', stackB);
    await run('cached', stackB);
  }
  for (let i = 0; i < RUNS; i++) {
    out.network.push(await run('network'));
    if (stackB) out.b.network.push(await run('network', stackB));
    out.cached.push(await run('cached'));
    if (stackB) out.b.cached.push(await run('cached', stackB));
  }
} finally {
  await browser.close();
  await stack.stop();
  await stackB?.stop();
}

const KEYS = ['cardFrame', 'card', 'fcp', 'lcp', 'cls', 'tbt', 'longTasks', 'dcl', 'load', 'heap', 'domNodes'];
const summarize = (set) =>
  Object.fromEntries(['cached', 'network'].map((kind) => [kind, Object.fromEntries(KEYS.map((k) => [k, median(set[kind].map((r) => r[k]))]))]));
const summary = summarize(out);
out.median = summary;
if (out.b) out.b.median = summarize(out.b);
writeFileSync(outFile, JSON.stringify(out, null, 2));
const fmt = (v, d = 0) => (v == null ? '–' : v.toFixed(d));
for (const [label, sum] of [[pair ? 'A ' : '', summary], ...(out.b ? [['B ', out.b.median]] : [])])
  for (const kind of ['cached', 'network']) {
    const s = sum[kind];
    console.log(
      `${label}${kind.padEnd(8)} first card ${fmt(s.cardFrame)} ms (in DOM ${fmt(s.card)} ms) · FCP ${fmt(s.fcp)} · LCP ${fmt(s.lcp)} · CLS ${fmt(s.cls, 3)} · TBT ${fmt(s.tbt)} ms (${fmt(s.longTasks)} long tasks) · DCL ${fmt(s.dcl)} · heap ${fmt(s.heap / 1048576, 1)} MiB · ${fmt(s.domNodes)} DOM nodes`,
    );
  }
