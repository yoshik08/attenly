import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as phosphor from '@phosphor-icons/react';
import * as ours from '../components/icons';
import * as nav from '../components/nav-icons';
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

test('navigation icons: a line and a solid drawing each, inside the grid, and no two copies share a cut-out', () => {
  const all = Object.entries(nav).filter(([k]) => k.endsWith('Icon')) as [string, ComponentType<nav.NavIconProps>][];
  assert.equal(all.length, 17);
  const draw = (I: ComponentType<nav.NavIconProps>, weight: 'regular' | 'fill') => createElement(I, { size: 24, weight, 'aria-hidden': true });
  for (const [name, I] of all) {
    const line = renderToStaticMarkup(draw(I, 'regular'));
    assert.match(line, /^<svg [^>]*viewBox="0 0 24 24"[^>]*aria-hidden="true"/, name);
    assert.doesNotMatch(line, /<mask|NaN|undefined/, name);
    assert.match(line, /stroke="currentColor"/, name);
    assert.match(renderToStaticMarkup(draw(I, 'fill')), /<mask id="([^"]+)".*mask="url\(#\1\)"/, name);
  }
  // The sidebar and the dock are in the page together.
  const page = renderToStaticMarkup(createElement('div', null, ...all.map(([k, I]) => createElement(I, { key: k, size: 19, weight: 'fill' })), createElement(nav.MarksIcon, { size: 28, weight: 'fill' })));
  const ids = [...page.matchAll(/<mask id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, all.length + 1);
});
