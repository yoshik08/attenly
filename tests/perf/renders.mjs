/**
 * Counts React component renders per interaction, from a build made with
 * `next build --profile --no-mangling` (names kept, React's profiling build).
 *
 *   node tests/perf/renders.mjs <root> <harDir> <out.json>
 *
 * A stand-in for the React DevTools hook is installed before React loads. After every
 * commit it walks the fiber tree the way DevTools does: a component "rendered" when it
 * mounted or React marked it PerformedWork; a subtree React bailed out of is skipped. The
 * API is replayed from the visual harness's HAR at its fixed time, so runs are comparable.
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { CHROMIUM, replayContext, settle, startStack } from './harness.mjs';

const [root, harDir, outFile] = process.argv.slice(2);

function hook() {
  const stats = { commits: 0, renders: 0, ms: 0, byName: {} };
  window.__renders = stats;
  window.__resetRenders = () => {
    stats.commits = 0;
    stats.renders = 0;
    stats.ms = 0;
    stats.byName = {};
  };
  const MEMO = Symbol.for('react.memo');
  const FORWARD = Symbol.for('react.forward_ref');
  // FunctionComponent, ClassComponent, ForwardRef, MemoComponent, SimpleMemoComponent.
  const COMPONENT = new Set([0, 1, 11, 14, 15]);
  const nameOf = (f) => {
    let t = f.type;
    if (!t) return 'Unknown';
    if (t.$$typeof === MEMO) t = t.type;
    if (t && t.$$typeof === FORWARD) t = t.render;
    return (t && (t.displayName || t.name)) || 'Anonymous';
  };
  const walk = (top) => {
    const stack = [top];
    while (stack.length) {
      const f = stack.pop();
      const prev = f.alternate;
      if (COMPONENT.has(f.tag) && (prev === null || (f.flags & 1) === 1)) {
        stats.renders++;
        const n = nameOf(f);
        stats.byName[n] = (stats.byName[n] || 0) + 1;
      }
      if (prev !== null && f.child === prev.child) continue;
      for (let c = f.child; c; c = c.sibling) stack.push(c);
    }
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map(),
    supportsFiber: true,
    isDisabled: false,
    inject(r) {
      const id = this.renderers.size + 1;
      this.renderers.set(id, r);
      return id;
    },
    onScheduleFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      stats.commits++;
      if (typeof root.current.actualDuration === 'number') stats.ms += root.current.actualDuration;
      walk(root.current);
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    checkDCE() {},
  };
}

const read = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__renders)));
const reset = (page) => page.evaluate(() => window.__resetRenders());

/** The snapshot /api/data answered while recording: what a sync with new data sends back. */
let recordedSnapshot = null;
function snapshotFrom(harDir) {
  const har = JSON.parse(readFileSync(join(harDir, 'main.har'), 'utf8'));
  for (const e of har.log.entries) {
    if (!/\/api\/data/.test(e.request.url) || !e.response.content?.text) continue;
    const text = e.response.content.encoding === 'base64' ? Buffer.from(e.response.content.text, 'base64').toString('utf8') : e.response.content.text;
    const d = JSON.parse(text);
    if (d.snapshot) return d.snapshot;
  }
  throw new Error('no snapshot in the HAR');
}

/**
 * Sync now answered after 150 ms: 'slow' as a busy ERP answers (no new data, the common
 * failure), 'data' with a snapshot (the same figures in a new object, as every real sync sends).
 */
async function fakeSync(page, kind) {
  await page.route(/\/api\/erp\/hard-sync/, async (route) => {
    await new Promise((r) => setTimeout(r, 150));
    const body =
      kind === 'slow'
        ? { ok: false, code: 'erp_slow', error: 'The ERP is taking too long to answer. Showing your last sync.' }
        : { ok: true, code: 'synced', snapshot: recordedSnapshot };
    await route.fulfill({ status: kind === 'slow' ? 504 : 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

function syncScenario(label, path, heading, kind) {
  return {
    name: `Sync now on ${label} (${kind === 'slow' ? 'ERP slow, no new data' : 'new snapshot'})`,
    path,
    async before(page) {
      await fakeSync(page, kind);
      if (heading) await page.getByRole('heading', { name: heading }).waitFor();
      else await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      await page
        .locator('header')
        .getByRole('button', { name: /^Sync status/ })
        .click();
      await page.getByRole('dialog', { name: 'Sync status' }).waitFor();
    },
    async run(page) {
      await page
        .getByRole('dialog', { name: 'Sync status' })
        .getByRole('button', { name: /^(Sync now|Try again)$/ })
        .click();
      await page
        .getByRole('dialog', { name: 'Sync status' })
        .getByRole('button', { name: /^(Sync now|Try again)$/ })
        .waitFor();
    },
  };
}

const SCENARIOS = [
  {
    name: 'boot: Attendance, nothing cached',
    path: '',
    measureBoot: true,
    async ready(page) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
    },
  },
  {
    name: 'boot: Attendance, cached (second visit)',
    path: '',
    async before(page) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      await settle(page, 800);
    },
    async run(page) {
      await page.reload();
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
    },
    resetBeforeRun: false,
    resetOnLoad: true,
  },
  syncScenario('Attendance', '', null, 'slow'),
  syncScenario('Attendance', '', null, 'data'),
  syncScenario('Timetable', 'timetable', 'Timetable', 'slow'),
  syncScenario('Forecast', 'forecast', 'Forecast', 'slow'),
  syncScenario('Forecast', 'forecast', 'Forecast', 'data'),
  {
    name: 'Planner: five steps on one course card',
    path: '',
    async before(page) {
      const os = page.getByRole('article', { name: 'Operating Systems' });
      await os.waitFor();
      await os.getByRole('button', { name: /^(Plan|Hide plan)$/ }).click();
    },
    async run(page) {
      const more = page.getByRole('article', { name: 'Operating Systems' }).getByRole('button', { name: 'Attend upcoming lectures: one more' });
      for (let i = 0; i < 5; i++) await more.click();
    },
  },
  {
    name: 'Calculator: type 39 and 33',
    path: 'calculator',
    async before(page) {
      await page.getByLabel('Classes held').waitFor();
    },
    async run(page) {
      await page.getByLabel('Classes held').pressSequentially('39');
      await page.getByLabel('Classes attended').pressSequentially('33');
    },
  },
  {
    name: 'Forecast: Mark absent, then Reset',
    path: 'forecast',
    async before(page) {
      await page.getByRole('heading', { name: 'Forecast' }).waitFor();
    },
    async run(page) {
      await page.getByRole('button', { name: 'Mark absent' }).click();
      await page.waitForTimeout(200);
      await page.getByRole('button', { name: 'Reset' }).click();
    },
  },
  {
    name: 'Forecast: Estimate bunk days, target 75',
    path: 'forecast',
    async before(page) {
      await page.getByRole('heading', { name: 'Forecast' }).waitFor();
      await page.getByRole('button', { name: 'Estimate bunk days' }).click();
      await page.getByRole('dialog', { name: 'Estimate bunk days' }).getByText('Finish every course on at least').waitFor();
    },
    async run(page) {
      const t = page.getByRole('dialog', { name: 'Estimate bunk days' }).getByRole('textbox', { name: 'Finish every course on at least' });
      await t.fill('');
      await t.pressSequentially('75');
    },
  },
  {
    name: 'Settings: target preset 75%',
    path: 'settings',
    async before(page) {
      await page.getByRole('tablist', { name: 'Target attendance' }).waitFor();
    },
    async run(page) {
      await page.getByRole('tablist', { name: 'Target attendance' }).getByRole('tab', { name: /^75%/ }).click();
      await page.getByText(/Budgets aim at 75%: the condonation floor/).waitFor();
    },
  },
  {
    name: 'Navigate: Attendance → Timetable → Forecast (dock)',
    path: '',
    async before(page) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
    },
    async run(page) {
      const dock = page.getByRole('navigation', { name: 'Sections' }).last();
      await dock.getByRole('link', { name: 'Timetable' }).click();
      await page.getByRole('heading', { name: 'Timetable' }).waitFor();
      await dock.getByRole('link', { name: 'Forecast' }).click();
      await page.getByRole('heading', { name: 'Forecast' }).waitFor();
    },
  },
  {
    name: 'Account menu: open and close',
    path: '',
    async before(page) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
    },
    async run(page) {
      await page
        .locator('header')
        .getByRole('button', { name: /Account/ })
        .click();
      await page.getByRole('dialog', { name: 'Account' }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog', { name: 'Account' }).waitFor({ state: 'detached' });
    },
  },
  {
    name: 'Switch account (cached → network)',
    path: '',
    async before(page) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
      await page
        .locator('header')
        .getByRole('button', { name: /Account/ })
        .click();
      await page.getByRole('dialog', { name: 'Account' }).waitFor();
    },
    async run(page) {
      await page.getByRole('button', { name: /^9900000002/ }).click();
      await page.getByRole('article', { name: 'Electrical Machines' }).waitFor();
    },
  },
  {
    name: 'Idle 2 minutes on Attendance (timers only)',
    path: '',
    clock: 'install',
    async before(page) {
      await page.getByRole('article', { name: 'Operating Systems' }).waitFor();
    },
    async run(page) {
      await page.clock.runFor(120_000);
    },
  },
  {
    name: 'Idle 2 minutes on Forecast (timers only)',
    path: 'forecast',
    clock: 'install',
    async before(page) {
      await page.getByRole('heading', { name: 'Forecast' }).waitFor();
    },
    async run(page) {
      await page.clock.runFor(120_000);
    },
  },
];

const { time } = JSON.parse(readFileSync(join(harDir, 'meta.json'), 'utf8'));
recordedSnapshot = snapshotFrom(harDir);
const stack = await startStack(root, { appPort: 3400, mockPort: 4400 });
const browser = await chromium.launch({ executablePath: CHROMIUM });
const results = [];
try {
  const { st } = stack;
  for (const s of SCENARIOS) {
    const { ctx, page } = await replayContext(browser, { har: join(harDir, 'main.har'), time, viewport: { width: 390, height: 844 }, st, extraInit: hook });
    // Every API request the scenario makes, in order, so two builds can be compared.
    const requests = [];
    let counting = Boolean(s.measureBoot);
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (counting && u.pathname.includes('/api/')) requests.push(`${r.method()} ${u.pathname.replace(/^.*?\/api\//, '/api/')}${u.search}`);
    });
    if (s.clock === 'install') {
      // Timers under test control: Date moves with them, so clocks and staleness tick for real.
      await page.clock.install({ time });
    }
    try {
      await page.goto(`${st.app}/${s.path}`);
      if (s.measureBoot) {
        await s.ready(page);
        await settle(page, 1500);
      } else {
        await s.before?.(page);
        await settle(page, 1200);
        counting = true;
        if (s.resetOnLoad) {
          await s.run(page);
          await settle(page, 1500);
        } else {
          await reset(page);
          await s.run(page);
          await settle(page, 1200);
        }
      }
      const r = await read(page);
      const top = Object.entries(r.byName)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 25);
      results.push({ name: s.name, commits: r.commits, renders: r.renders, ms: Math.round(r.ms * 10) / 10, requests, top: Object.fromEntries(top) });
      console.log(`${s.name}: ${r.commits} commits, ${r.renders} component renders, ${requests.length} API requests`);
    } catch (e) {
      results.push({ name: s.name, error: e.message.split('\n')[0] });
      console.log(`${s.name}: ERROR ${e.message.split('\n')[0]}`);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await stack.stop();
}
writeFileSync(outFile, JSON.stringify(results, null, 2));
