/**
 * Visual regression without committed baselines: screenshot two builds the same way and compare.
 *
 *   node tests/quality/visual/visual.mjs shoot --out DIR [--matrix smoke|full] [--port 3300] [--cwd CHECKOUT] [--base-path /attenly]
 *   node tests/quality/visual/visual.mjs compare BASE_DIR HEAD_DIR [--max-diff-ratio 0] [--diff DIR]
 *
 * `shoot` serves the build in --cwd (run `next build` there first) and writes one PNG per
 * route × viewport × theme, plus interaction states. `compare` fails on any screenshot whose
 * differing pixels exceed --max-diff-ratio (default 0: exact), and writes red-on-grey diff
 * images. The CI job shoots the pull request's base and head with the same browser and data;
 * a reviewer approves an intended change by reading those diffs, not by regenerating anything.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { context, launch, open, ROOT, ROUTES, serve, SMOKE, THEMES, VIEWPORTS } from './harness.mjs';

const [mode, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : fallback;
};

/** Interaction states, shot after the action (motion is reduced; timing is not part of a screenshot). */
const STATES = {
  'calculator-typed': {
    route: '/calculator',
    run: async (page) => {
      await page.getByLabel('Classes held').fill('39');
      await page.getByLabel('Classes attended').fill('33');
      await page.getByText('The ERP would show').waitFor();
    },
  },
};

async function shoot() {
  const out = opt('out');
  if (!out) throw new Error('--out DIR is required');
  const matrix = opt('matrix', 'smoke');
  const viewports = matrix === 'full' ? Object.keys(VIEWPORTS) : SMOKE.viewports;
  const themes = matrix === 'full' ? THEMES : SMOKE.themes;
  const routes = matrix === 'full' ? [...ROUTES, 'gate'] : SMOKE.routes;
  mkdirSync(out, { recursive: true });
  const server = await serve({ cwd: opt('cwd', ROOT), port: Number(opt('port', '3300')), basePath: opt('base-path', '/attenly') });
  const browser = await launch();
  const errors = [];
  let n = 0;
  try {
    for (const theme of themes) {
      for (const viewport of viewports) {
        const shots = [
          ...routes.map((r) => ({ name: r === '/' ? 'attendance' : r.replace(/^\//, '').replace(/\//g, '-'), route: r })),
          ...Object.entries(STATES).map(([name, s]) => ({ name, ...s })),
        ];
        for (const s of shots) {
          const gate = s.route === 'gate';
          const ctx = await context(browser, { viewport, theme, signedIn: !gate });
          const page = await open(ctx, `${server.url}${gate ? '/' : s.route === '/' ? '' : s.route}`);
          page.on('pageerror', (e) => errors.push(`${s.name} ${viewport} ${theme}: ${e.message}`));
          if (s.run) await s.run(page);
          await page.screenshot({ path: join(out, `${s.name}--${viewport}--${theme}.png`), fullPage: true, animations: 'disabled', caret: 'hide' });
          n++;
          await ctx.close();
        }
      }
    }
  } finally {
    await browser.close();
    server.stop();
  }
  console.log(`${n} screenshots in ${out}`);
  if (errors.length) {
    console.error(`page errors:\n  ${errors.join('\n  ')}`);
    process.exit(1);
  }
}

function compare() {
  const [a, b] = rest.filter((x) => !x.startsWith('--') && !/^[\d.]+$/.test(x) && x !== opt('diff'));
  const maxRatio = Number(opt('max-diff-ratio', '0'));
  const diffDir = opt('diff', join(b, '..', 'diff'));
  mkdirSync(diffDir, { recursive: true });
  const names = [...new Set([...readdirSync(a), ...readdirSync(b)])].filter((f) => f.endsWith('.png')).sort();
  const failed = [];
  let same = 0;
  for (const name of names) {
    if (!existsSync(join(a, name)) || !existsSync(join(b, name))) {
      failed.push(`${name}: only in ${existsSync(join(a, name)) ? 'base' : 'head'}`);
      continue;
    }
    const x = PNG.sync.read(readFileSync(join(a, name)));
    const y = PNG.sync.read(readFileSync(join(b, name)));
    if (x.width !== y.width || x.height !== y.height) {
      failed.push(`${name}: size ${x.width}×${x.height} → ${y.width}×${y.height}`);
      continue;
    }
    const diff = new PNG({ width: x.width, height: x.height });
    let px = 0;
    for (let i = 0; i < x.data.length; i += 4) {
      const d = x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2] || x.data[i + 3] !== y.data[i + 3];
      const g = Math.round((x.data[i] + x.data[i + 1] + x.data[i + 2]) / 3 / 3);
      diff.data[i] = d ? 255 : g;
      diff.data[i + 1] = d ? 0 : g;
      diff.data[i + 2] = d ? 0 : g;
      diff.data[i + 3] = 255;
      if (d) px++;
    }
    const ratio = px / (x.width * x.height);
    if (px === 0) same++;
    else writeFileSync(join(diffDir, name), PNG.sync.write(diff));
    if (ratio > maxRatio) failed.push(`${name}: ${px} pixels differ (${(ratio * 100).toFixed(3)}%)`);
  }
  console.log(`${same} of ${names.length} screenshots identical; diffs in ${diffDir}`);
  if (failed.length) {
    console.error(`Visual differences:\n  ${failed.join('\n  ')}`);
    process.exit(1);
  }
}

if (mode === 'shoot') await shoot();
else if (mode === 'compare') compare();
else {
  console.error('usage: visual.mjs shoot --out DIR [--matrix smoke|full] | compare BASE HEAD');
  process.exit(2);
}
