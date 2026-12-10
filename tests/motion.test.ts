/**
 * Motion hygiene that can be checked without a browser: every curve lives in
 * the tokens in app/globals.css, so a component never types its own.
 * (The timings themselves are checked in the browser, in tests/e2e.mjs → "motion: …".)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(tsx?|css)$/.test(name) ? [p] : [];
  });
}

test('no component types its own cubic-bezier: curves come from the --ease-* tokens', () => {
  const offenders: string[] = [];
  for (const file of [...sources(join(root, 'app')), ...sources(join(root, 'components'))]) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!line.includes('cubic-bezier(')) return;
      // The token definitions themselves.
      if (file.endsWith('globals.css') && /^\s*--ease-[a-z-]+:\s*cubic-bezier\(/.test(line)) return;
      offenders.push(`${file.slice(root.length + 1)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('every --ease-* token a rule uses is defined', () => {
  const css = readFileSync(join(root, 'app/globals.css'), 'utf8');
  const defined = new Set([...css.matchAll(/(--ease-[a-z-]+):/g)].map((m) => m[1]));
  const used = new Set<string>();
  for (const file of [...sources(join(root, 'app')), ...sources(join(root, 'components'))]) {
    for (const m of readFileSync(file, 'utf8').matchAll(/var\((--ease-[a-z-]+)\)/g)) used.add(m[1]);
  }
  assert.deepEqual([...used].filter((t) => !defined.has(t)), []);
});
