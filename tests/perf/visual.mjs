/**
 * Visual regression: every page at seven viewports in the dark, light and OLED themes, plus
 * interactive states (sheets, menus, popovers, planner, forecast, calculator, account switch),
 * compared pixel for pixel between two builds.
 *
 *   node tests/perf/visual.mjs record <root> <harDir>          link mock accounts, record API traffic once
 *   node tests/perf/visual.mjs shoot  <root> <harDir> <outDir> screenshots from <root>'s build, API replayed
 *   node tests/perf/visual.mjs compare <dirA> <dirB> <diffDir>  exact pixel comparison
 *
 * <root> is a checkout with a finished `next build` (tests/stack.mjs serves it with --prod).
 * Both builds replay the same HAR at the same fixed time, so a difference is the build's own.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { CHROMIUM, PAGES, THEMES, TIMEZONE, VIEWPORTS, addSession, replayContext, settle, startStack } from './harness.mjs';

const [cmd, ...args] = process.argv.slice(2);

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** Interactive states, each from a fresh page. `at` picks the viewports it applies to. */
const STATES = [
  {
    name: 'account-menu',
    at: ['phone', 'desktop'],
    path: '',
    async run(page, vp) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      const scope = vp === 'desktop' ? page.locator('aside') : page.locator('header');
      await scope.getByRole('button', { name: /Account/ }).click();
      await page.getByRole('dialog', { name: 'Account' }).waitFor();
    },
  },
  {
    name: 'sync-popover',
    at: ['phone', 'desktop'],
    path: '',
    async run(page, vp) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      const scope = vp === 'desktop' ? page.locator('aside') : page.locator('header');
      await scope.getByRole('button', { name: /^Sync status/ }).click();
      await page.getByRole('dialog', { name: 'Sync status' }).waitFor();
    },
  },
  {
    name: 'more-sheet',
    at: ['phone'],
    path: '',
    async run(page) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('dialog', { name: 'More' }).waitFor();
    },
  },
  {
    name: 'course-planner',
    at: ['phone', 'desktop'],
    path: '',
    async run(page) {
      const os = page.getByRole('article', { name: 'Operating Systems' });
      await os.waitFor();
      await os.getByRole('button', { name: /^(Plan|Hide plan)$/ }).click();
      const more = os.getByRole('button', { name: 'Attend upcoming lectures: one more' });
      for (let i = 0; i < 3; i++) await more.click();
      // The plan opens with a height transition: scroll once it has, to a fixed offset, instantly.
      await page.waitForTimeout(1000);
      await os.evaluate((el) => window.scrollTo({ top: Math.round(el.getBoundingClientRect().top + window.scrollY - 70), behavior: 'instant' }));
    },
  },
  {
    name: 'forecast-absent',
    at: ['phone', 'desktop'],
    path: 'forecast',
    async run(page) {
      await page.getByRole('heading', { name: 'Forecast' }).waitFor();
      await page.getByRole('button', { name: 'Mark absent' }).click();
    },
  },
  {
    name: 'forecast-day-popover',
    at: ['desktop'],
    path: 'forecast',
    async run(page) {
      await page.getByRole('heading', { name: 'Forecast' }).waitFor();
      await page.getByRole('button', { name: 'Next month' }).click();
      const key = await page.locator('button[data-day]:not([disabled]):has(.day-marks)').nth(1).getAttribute('data-day');
      await page.locator(`button[data-day="${key}"]`).click({ button: 'right' });
      await page.getByRole('dialog', { name: /day \d+ \w+$/ }).waitFor();
    },
  },
  {
    name: 'forecast-bunk-sheet',
    at: ['phone', 'desktop'],
    path: 'forecast',
    async run(page) {
      await page.getByRole('heading', { name: 'Forecast' }).waitFor();
      await page.getByRole('button', { name: 'Estimate bunk days' }).click();
      const sheet = page.getByRole('dialog', { name: 'Estimate bunk days' });
      await sheet.getByText('Finish every course on at least').waitFor();
      await sheet.getByRole('textbox', { name: 'Finish every course on at least' }).fill('75');
    },
  },
  {
    name: 'calculator-inputs',
    at: ['phone', 'desktop'],
    path: 'calculator',
    async run(page) {
      await page.getByLabel('Classes held').fill('39');
      await page.getByLabel('Classes attended').fill('33');
      await page.getByText('84.62% before rounding up').waitFor();
    },
  },
  {
    name: 'plan-bunk-all',
    at: ['phone', 'desktop'],
    path: 'plan',
    async run(page) {
      await page.getByRole('heading', { name: 'Plan the day' }).waitFor();
      const cards = page.locator('ol > li');
      const n = await cards.count();
      for (let i = 0; i < n; i++) await cards.nth(i).getByRole('group').getByRole('button', { name: 'Bunk' }).click();
    },
  },
  {
    name: 'cgpa-estimate',
    at: ['phone', 'desktop'],
    path: 'cgpa',
    async run(page) {
      await page.getByRole('button', { name: 'Estimate CGPA' }).click();
      const est = page.getByRole('region', { name: 'Estimate CGPA' });
      await est.getByText('Your internals so far average 70%').waitFor();
    },
  },
  {
    name: 'settings-target-75',
    at: ['phone', 'desktop'],
    path: 'settings',
    async run(page) {
      await page.getByRole('tablist', { name: 'Target attendance' }).getByRole('tab', { name: /^75%/ }).click();
      await page.getByText(/Budgets aim at 75%: the condonation floor/).waitFor();
    },
  },
  {
    name: 'timetable-next-day',
    at: ['phone', 'desktop'],
    path: 'timetable',
    async run(page) {
      await page.getByRole('heading', { name: 'Timetable' }).waitFor();
      // Phones pick another day; desktop shows the week, so a course is lit up instead.
      const tabs = page.getByRole('tablist', { name: 'Day' }).getByRole('tab');
      if (await tabs.first().isVisible()) await tabs.nth(1).click();
      else await page.locator('section[aria-label="Courses this week"] button[aria-pressed]:visible').first().click();
    },
  },
  {
    // Last: switching changes the server's active account while recording.
    name: 'account-switch',
    at: ['phone', 'desktop'],
    path: '',
    async run(page, vp) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      const scope = vp === 'desktop' ? page.locator('aside') : page.locator('header');
      await scope.getByRole('button', { name: /Account/ }).click();
      await page.getByRole('button', { name: /^9900000002/ }).click();
      await page.getByRole('article', { name: 'Electrical Machines' }).waitFor();
    },
  },
];

async function linkVia(page, id, password) {
  await page.waitForFunction(() => {
    const el = document.querySelector('input[id^="cap-"]');
    return el && el.value.length > 0;
  });
  if (id) await page.getByLabel('University ID', { exact: true }).fill(id);
  await page.getByLabel('ERP password', { exact: true }).fill(password);
}

async function record(root, harDir) {
  mkdirSync(harDir, { recursive: true });
  const stack = await startStack(root);
  const browser = await chromium.launch({ executablePath: CHROMIUM });
  try {
    const { st } = stack;
    // Two mock accounts for the Google test user, the first one shown.
    {
      const ctx = await browser.newContext({ viewport: PHONE });
      await addSession(ctx, st, 'main');
      const page = await ctx.newPage();
      await page.goto(st.app);
      await page.getByRole('heading', { name: 'Link your ERP account' }).waitFor();
      await linkVia(page, '9900000001', 'kl-test-pass');
      await page.getByRole('button', { name: 'Link and sync' }).click();
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor({ timeout: 120_000 });
      await page.getByRole('button', { name: /^Account/ }).click();
      await page.getByRole('button', { name: 'Link another ERP account' }).click();
      const sheet = page.getByRole('dialog', { name: 'Link another ERP account' });
      await linkVia(page, '9900000002', 'other-pass-2');
      await sheet.getByRole('button', { name: 'Link and sync' }).click();
      await page.getByRole('article', { name: 'Electrical Machines' }).waitFor({ timeout: 120_000 });
      await page.getByRole('button', { name: /^Account/ }).click();
      await page.getByRole('button', { name: /^9900000001/ }).click();
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      await ctx.close();
    }
    // Let the snapshots age a little so nothing looks "just synced" by accident of timing.
    const time = Date.now() + 60_000;
    // Signed in: every page and every state, at both sizes, into one HAR.
    {
      const har = join(harDir, 'main.har');
      const ctx = await browser.newContext({ viewport: PHONE, timezoneId: TIMEZONE, locale: 'en-IN' });
      await addSession(ctx, st, 'main');
      await ctx.routeFromHAR(har, { url: /\/api\//, update: true, updateContent: 'embed', updateMode: 'minimal' });
      const page = await ctx.newPage();
      await page.clock.setFixedTime(time);
      for (const p of PAGES) {
        await page.goto(`${st.app}/${p}`);
        await settle(page, 1500);
      }
      for (const s of STATES) {
        for (const vp of s.at) {
          if (s.name === 'account-switch' && vp === 'desktop') continue; // the same requests as on the phone
          await page.setViewportSize(vp === 'phone' ? PHONE : DESKTOP);
          await page.goto(`${st.app}/${s.path}`);
          await settle(page, 500);
          await s.run(page, vp);
          await settle(page, 800);
        }
      }
      await ctx.close();
    }
    // Signed out: the gate.
    {
      const har = join(harDir, 'signed-out.har');
      const ctx = await browser.newContext({ viewport: PHONE, timezoneId: TIMEZONE, locale: 'en-IN' });
      await ctx.routeFromHAR(har, { url: /\/api\//, update: true, updateContent: 'embed', updateMode: 'minimal' });
      const page = await ctx.newPage();
      await page.clock.setFixedTime(time);
      await page.goto(st.app);
      await settle(page, 1500);
      await ctx.close();
    }
    writeFileSync(join(harDir, 'meta.json'), JSON.stringify({ time, recordedAt: new Date().toISOString() }, null, 2));
    console.log('recorded', harDir);
  } finally {
    await browser.close();
    await stack.stop();
  }
}

async function shoot(root, harDir, outDir, only) {
  mkdirSync(outDir, { recursive: true });
  const { time } = JSON.parse(readFileSync(join(harDir, 'meta.json'), 'utf8'));
  const stack = await startStack(root, { appPort: Number(process.env.VISUAL_PORT ?? 3300), mockPort: Number(process.env.VISUAL_PORT ?? 3300) + 1000 });
  const browser = await chromium.launch({ executablePath: CHROMIUM });
  const errors = [];
  let n = 0;
  try {
    const { st } = stack;
    const shot = async (page, file) => {
      await page.screenshot({ path: join(outDir, file), fullPage: true, animations: 'disabled', caret: 'hide' });
      n++;
    };
    const watch = (page, label) => {
      page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    };
    if (!only || only === 'pages') {
      for (const theme of THEMES) {
        for (const [w, h] of VIEWPORTS) {
          const { ctx, page } = await replayContext(browser, { har: join(harDir, 'main.har'), time, theme, viewport: { width: w, height: h }, st });
          watch(page, `${theme} ${w}x${h}`);
          for (const p of PAGES) {
            await page.goto(`${st.app}/${p}`);
            await settle(page);
            await shot(page, `page-${p || 'home'}-${theme}-${w}x${h}.png`);
          }
          await ctx.close();
          const out = await replayContext(browser, { har: join(harDir, 'signed-out.har'), time, theme, viewport: { width: w, height: h }, st, user: null });
          await out.page.goto(st.app);
          await settle(out.page);
          await shot(out.page, `gate-${theme}-${w}x${h}.png`);
          await out.ctx.close();
        }
      }
    }
    if (!only || only === 'states') {
      for (const theme of THEMES) {
        for (const s of STATES) {
          if (process.env.ONLY_STATE && s.name !== process.env.ONLY_STATE) continue;
          for (const vp of s.at) {
            const viewport = vp === 'phone' ? PHONE : DESKTOP;
            const { ctx, page } = await replayContext(browser, { har: join(harDir, 'main.har'), time, theme, viewport, st });
            watch(page, `${s.name} ${theme} ${vp}`);
            try {
              await page.goto(`${st.app}/${s.path}`);
              await settle(page, 500);
              await s.run(page, vp);
              await settle(page, 2000);
              // States are taken as the person sees them: the viewport, not the whole page.
              await page.screenshot({ path: join(outDir, `state-${s.name}-${theme}-${vp}.png`), animations: 'disabled', caret: 'hide' });
              n++;
            } catch (e) {
              errors.push(`${s.name} ${theme} ${vp}: ${e.message.split('\n')[0]}`);
            }
            await ctx.close();
          }
        }
      }
    }
  } finally {
    await browser.close();
    await stack.stop();
  }
  writeFileSync(join(outDir, 'errors.json'), JSON.stringify(errors, null, 2));
  console.log(`shot ${n} screenshots into ${outDir}; ${errors.length} errors`);
  for (const e of errors) console.log('  ', e);
}

/** Every pixel of `x` and `y`, or null when their sizes differ. */
function pixelDiff(x, y) {
  if (x.width !== y.width || x.height !== y.height) return null;
  let diff = 0;
  const out = new PNG({ width: x.width, height: x.height });
  for (let i = 0; i < x.data.length; i += 4) {
    const same = x.data[i] === y.data[i] && x.data[i + 1] === y.data[i + 1] && x.data[i + 2] === y.data[i + 2] && x.data[i + 3] === y.data[i + 3];
    if (!same) diff++;
    out.data[i] = same ? x.data[i] >> 2 : 255;
    out.data[i + 1] = same ? x.data[i + 1] >> 2 : 0;
    out.data[i + 2] = same ? x.data[i + 2] >> 2 : 0;
    out.data[i + 3] = 255;
  }
  return { diff, out };
}

/**
 * `bases` is one directory or several, comma-separated: runs of the same baseline build. A
 * screenshot of `b` counts as the same when it is pixel-identical to that screenshot in any
 * of them (two runs of one build can differ where an animation's timing shows); otherwise
 * the diff against the first is written for a person to look at.
 */
function compare(bases, b, diffDir) {
  mkdirSync(diffDir, { recursive: true });
  const dirs = bases.split(',');
  const files = readdirSync(dirs[0])
    .filter((f) => f.endsWith('.png'))
    .sort();
  const results = [];
  for (const f of files) {
    if (!existsSync(join(b, f))) {
      results.push({ file: f, status: 'missing' });
      continue;
    }
    const y = PNG.sync.read(readFileSync(join(b, f)));
    let first = null;
    let matched = -1;
    for (let i = 0; i < dirs.length && matched < 0; i++) {
      if (!existsSync(join(dirs[i], f))) continue;
      const d = pixelDiff(PNG.sync.read(readFileSync(join(dirs[i], f))), y);
      if (i === 0) first = d;
      if (d && d.diff === 0) matched = i;
    }
    if (matched >= 0) {
      results.push({ file: f, status: 'same', baselineRun: matched });
    } else if (!first) {
      results.push({ file: f, status: 'size' });
    } else {
      writeFileSync(join(diffDir, f), PNG.sync.write(first.out));
      results.push({ file: f, status: 'diff', pixels: first.diff });
    }
  }
  const extra = readdirSync(b).filter((f) => f.endsWith('.png') && !files.includes(f));
  for (const f of extra) results.push({ file: f, status: 'extra' });
  writeFileSync(join(diffDir, 'report.json'), JSON.stringify(results, null, 2));
  const bad = results.filter((r) => r.status !== 'same');
  const viaOther = results.filter((r) => r.status === 'same' && r.baselineRun > 0).length;
  console.log(
    `${results.length} screenshots compared, ${results.length - bad.length} identical to a baseline run (${viaOther} of them only to a later run), ${bad.length} different`,
  );
  for (const r of bad) console.log('  ', r.status, r.file, r.pixels ?? '');
  return bad.length;
}

if (cmd === 'record') await record(args[0], args[1]);
else if (cmd === 'shoot') await shoot(args[0], args[1], args[2], args[3]);
else if (cmd === 'compare') process.exitCode = compare(args[0], args[1], args[2]) ? 1 : 0;
else {
  console.error('usage: visual.mjs record|shoot|compare …');
  process.exitCode = 2;
}
