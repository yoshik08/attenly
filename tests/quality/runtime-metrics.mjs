/**
 * Lab measurements of a production build on the deterministic harness (tests/quality/visual):
 * layout shift, requests by kind, long tasks, DOM size, and axe's serious and critical
 * findings, for the main screens at a phone size. These are synthetic lab figures, never
 * real-user ones.
 *
 *   node tests/quality/runtime-metrics.mjs [--cwd CHECKOUT] [--port 3310] [--json out.json]
 *
 * Fails when a page's CLS passes 0.1 (the "good" line of Core Web Vitals) or axe finds a
 * serious or critical violation (the same rule as tests/e2e.mjs).
 */
import { writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { context, launch, NOW, ROOT, serve } from './visual/harness.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const PAGES = ['/', '/timetable', '/forecast', '/cgpa', '/payments', '/settings'];
const CLS_LIMIT = 0.1;

const server = await serve({ cwd: opt('cwd', ROOT), port: Number(opt('port', '3310')) });
const browser = await launch();
const results = {};
const problems = [];
try {
  for (const route of PAGES) {
    const ctx = await context(browser, { viewport: '390x844', theme: 'dark' });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(NOW);
    const requests = { script: 0, stylesheet: 0, font: 0, fetch: 0, document: 0, image: 0, other: 0 };
    page.on('request', (r) => {
      const t = r.resourceType();
      requests[t in requests ? t : t === 'xhr' ? 'fetch' : 'other']++;
    });
    await page.addInitScript(() => {
      window.__cls = 0;
      window.__long = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((l) => {
        window.__long += l.getEntries().length;
      }).observe({ type: 'longtask', buffered: true });
    });
    await page.goto(`${server.url}${route === '/' ? '' : route}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    const m = await page.evaluate(() => ({ cls: window.__cls, longTasks: window.__long, domNodes: document.getElementsByTagName('*').length }));
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    const serious = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
    results[route] = { cls: Math.round(m.cls * 1000) / 1000, longTasks: m.longTasks, domNodes: m.domNodes, requests, axeSerious: serious };
    if (m.cls > CLS_LIMIT) problems.push(`${route}: CLS ${m.cls.toFixed(3)} > ${CLS_LIMIT}`);
    if (serious.length) problems.push(`${route}: axe ${serious.join(', ')}`);
    await ctx.close();
  }
} finally {
  await browser.close();
  server.stop();
}
console.table(
  Object.fromEntries(
    Object.entries(results).map(([r, v]) => [
      r,
      {
        cls: v.cls,
        longTasks: v.longTasks,
        domNodes: v.domNodes,
        scripts: v.requests.script,
        fetches: v.requests.fetch,
        fonts: v.requests.font,
        axe: v.axeSerious.length,
      },
    ]),
  ),
);
if (opt('json')) writeFileSync(opt('json'), JSON.stringify(results, null, 2));
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
