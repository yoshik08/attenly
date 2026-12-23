import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as phosphor from '@phosphor-icons/react';
import * as ours from '../components/icons';
import { generate, WEIGHTS } from '../scripts/gen-icons.mjs';

const root = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(tsx?|jsx?)$/.test(e.name)) out.push(p);
  }
  return out;
}
const files = [...sources(join(root, 'app')), ...sources(join(root, 'components'))].filter((p) => !p.endsWith(join('components', 'icons.tsx')));

test('components/icons.tsx is what scripts/gen-icons.mjs writes today', async () => {
  const want = await generate();
  // A Windows checkout has CRLF line ends (core.autocrlf); the content is what counts.
  assert.equal(readFileSync(join(root, 'components/icons.tsx'), 'utf8').replace(/\r\n/g, '\n'), want, 'run `node scripts/gen-icons.mjs`');
});

test('every icon draws exactly the SVG Phosphor draws, in each weight the app uses', () => {
  const names = Object.keys(ours).filter((k) => /^[A-Z]/.test(k));
  assert.ok(names.length > 30);
  const variants: Record<string, unknown>[] = [
    {},
    { size: 20, 'aria-hidden': true, className: 'text-fg-2' },
    { size: 15, color: 'red', mirrored: true },
    ...WEIGHTS.map((weight: string) => ({ weight, size: 25, 'aria-hidden': true })),
  ];
  for (const name of names) {
    const mine = (ours as unknown as Record<string, ComponentType<Record<string, unknown>>>)[name];
    const theirs = (phosphor as unknown as Record<string, ComponentType<Record<string, unknown>>>)[name];
    assert.ok(theirs, `${name} is a Phosphor icon`);
    for (const props of variants) {
      assert.equal(renderToStaticMarkup(createElement(mine, props)), renderToStaticMarkup(createElement(theirs, props)), `${name} ${JSON.stringify(props)}`);
    }
  }
});

test('icons come from @/components/icons, and only in the weights it carries', () => {
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /from '@phosphor-icons\/react/, `${f} imports Phosphor directly: import from '@/components/icons' and regenerate`);
    // Every weight named anywhere in a weight= prop (literal or in an expression).
    for (const m of src.matchAll(/weight=(\{[^}]*\}|"[^"]*")/g)) {
      for (const w of m[1].matchAll(/['"](\w+)['"]/g)) assert.ok(WEIGHTS.includes(w[1]), `${f}: weight ${w[1]} is not in components/icons.tsx`);
    }
  }
});
