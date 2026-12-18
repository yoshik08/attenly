/**
 * Initial client JavaScript per page, read from a finished `next build`.
 *
 *   node tests/perf/bundle-size.mjs [--json out.json]
 *
 * For every prerendered page in .next/server/app/*.html it collects the <script src>
 * chunks the HTML loads before hydration and sums their raw and gzip sizes. Chunks
 * fetched later (dynamic imports) are not counted: this is what a first visit downloads.
 * Also prints the total size of every chunk the build emitted.
 */
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = join(import.meta.dirname, '..', '..');
const appDir = join(root, '.next/server/app');
const staticDir = join(root, '.next');

const sizes = new Map();
function sizeOf(src) {
  if (sizes.has(src)) return sizes.get(src);
  // src looks like /attenly/_next/static/chunks/abc.js (or without the base path).
  const rel = src.replace(/^.*?\/_next\//, '');
  const buf = readFileSync(join(staticDir, rel));
  const s = { raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length };
  sizes.set(src, s);
  return s;
}

const pages = readdirSync(appDir)
  .filter((f) => f.endsWith('.html') && !f.startsWith('_'))
  .sort();
const rows = [];
for (const f of pages) {
  const html = readFileSync(join(appDir, f), 'utf8');
  const srcs = [...new Set([...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((m) => m[1]))];
  let raw = 0;
  let gzip = 0;
  for (const s of srcs) {
    const z = sizeOf(s);
    raw += z.raw;
    gzip += z.gzip;
  }
  rows.push({ page: '/' + f.replace(/\.html$/, '').replace(/^index$/, ''), chunks: srcs.length, raw, gzip });
}

const chunkDir = join(root, '.next/static/chunks');
let allRaw = 0;
let allGzip = 0;
let count = 0;
for (const f of readdirSync(chunkDir)) {
  const p = join(chunkDir, f);
  if (!statSync(p).isFile() || !f.endsWith('.js')) continue;
  const buf = readFileSync(p);
  allRaw += buf.length;
  allGzip += gzipSync(buf, { level: 9 }).length;
  count++;
}

const kb = (n) => (n / 1024).toFixed(1);
console.log('page'.padEnd(16), 'chunks', 'raw KiB'.padStart(9), 'gzip KiB'.padStart(9));
for (const r of rows) console.log(r.page.padEnd(16), String(r.chunks).padStart(6), kb(r.raw).padStart(9), kb(r.gzip).padStart(9));
console.log(`all emitted chunks: ${count} files, ${kb(allRaw)} KiB raw, ${kb(allGzip)} KiB gzip`);

const out = process.argv.indexOf('--json');
if (out > 0) writeFileSync(process.argv[out + 1], JSON.stringify({ pages: rows, all: { count, raw: allRaw, gzip: allGzip } }, null, 2));
