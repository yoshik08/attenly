/**
 * Initial client JavaScript per page, from a finished `next build`: every <script src> the
 * prerendered HTML loads, raw and gzip (level 9), plus the CSS. Compared with
 * tests/quality/bundle-budgets.json when `--check` is given; `--write` records the current
 * sizes as the new budgets (only after a reviewed, intended change).
 *
 *   node tests/quality/bundle-size.mjs [--check] [--write] [--json out.json] [--dir CHECKOUT]
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
/** The build measured: this checkout's, or another's (--dir), against this checkout's budgets. */
const next = join(args.includes('--dir') ? args[args.indexOf('--dir') + 1] : root, '.next');
const budgetsFile = join(root, 'tests/quality/bundle-budgets.json');
if (!existsSync(join(next, 'server/app'))) {
  console.error('No build in .next: run `npm run build` first.');
  process.exit(2);
}

const gz = (buf) => gzipSync(buf, { level: 9 }).length;
const kib = (n) => Math.round((n / 1024) * 10) / 10;
const assetOf = (src) => {
  const at = src.indexOf('/_next/');
  return at >= 0 ? join(next, src.slice(at + '/_next/'.length)) : null;
};

/** page route → prerendered HTML file */
function pages(dir = join(next, 'server/app'), prefix = '') {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'api') out.push(...pages(p, `${prefix}/${name}`));
    } else if (name.endsWith('.html') && !name.startsWith('_')) {
      const base = name.slice(0, -5);
      out.push({ route: base === 'index' ? prefix || '/' : `${prefix}/${base}`, file: p });
    }
  }
  return out.sort((a, b) => a.route.localeCompare(b.route));
}

const measured = {};
for (const { route, file } of pages()) {
  const html = readFileSync(file, 'utf8');
  const scripts = [...new Set([...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]))];
  const styles = [...new Set([...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1]))];
  let raw = 0;
  let gzip = 0;
  for (const s of scripts) {
    const f = assetOf(s);
    if (!f || !existsSync(f)) continue;
    const b = readFileSync(f);
    raw += b.length;
    gzip += gz(b);
  }
  let css = 0;
  for (const s of styles) {
    const f = assetOf(s);
    if (f && existsSync(f)) css += gz(readFileSync(f));
  }
  measured[route] = { chunks: scripts.length, rawKiB: kib(raw), gzipKiB: kib(gzip), cssGzipKiB: kib(css) };
}

console.table(measured);
if (args.includes('--json')) writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify(measured, null, 2));

if (args.includes('--write')) {
  const budgets = {
    note: 'gzip KiB of initial JS per page. Measured on the build named in measuredAt; the budget is that size plus tolerance. Raise only for a reviewed, intended change.',
    measuredAt: process.env.BUDGET_REF ?? 'local build',
    toleranceKiB: 4,
    tolerancePct: 3,
    pages: Object.fromEntries(Object.entries(measured).map(([r, m]) => [r, m.gzipKiB])),
  };
  writeFileSync(budgetsFile, `${JSON.stringify(budgets, null, 2)}\n`);
  console.log(`wrote ${budgetsFile}`);
}

if (args.includes('--check')) {
  const budgets = JSON.parse(readFileSync(budgetsFile, 'utf8'));
  const over = [];
  for (const [route, m] of Object.entries(measured)) {
    const base = budgets.pages[route];
    if (base == null) {
      console.warn(`no budget for ${route} (new page?): ${m.gzipKiB} KiB`);
      continue;
    }
    const limit = base + Math.max(budgets.toleranceKiB, (base * budgets.tolerancePct) / 100);
    if (m.gzipKiB > limit) over.push(`${route}: ${m.gzipKiB} KiB gzip > budget ${Math.round(limit * 10) / 10} (baseline ${base})`);
  }
  if (over.length) {
    console.error(`Initial JS over budget:\n  ${over.join('\n  ')}`);
    process.exit(1);
  }
  console.log('Initial JS within budget on every page.');
}
