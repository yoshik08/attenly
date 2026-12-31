import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { HOURLY_SYNC, OPEN_TAB_SYNC, resyncDue } from '../lib/schedule';
import worker, { startSync } from '../workers/cron/src/index';

const env = { SYNC_URL: 'https://sync.example/api/cron/sync', CRON_SECRET: 'worker-test-secret' };
const realFetch = globalThis.fetch;
const realLog = console.log;

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

function answer(res: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return res;
  };
  return calls;
}

test('the cron Worker posts the secret to the sync route and logs only the counts', async () => {
  const calls = answer(Response.json({ ok: true, synced: 2, fresh: 1, waiting: 0, failed: 0, signedOut: 3, results: [{ account: '…001', code: 'synced' }] }));
  const lines: string[] = [];
  console.log = (line: string) => void lines.push(line);
  await worker.scheduled({}, env);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, env.SYNC_URL);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), 'Bearer worker-test-secret');
  assert.equal(calls[0].init.redirect, 'manual', 'the secret never follows a redirect');
  assert.deepEqual(lines, ['{"synced":2,"fresh":1,"waiting":0,"failed":0,"signedOut":3}']);
});

test('a sync that did not run fails the cron run', async () => {
  for (const [status, tries] of [[308, 1], [401, 1], [503, 2], [504, 2]]) {
    const calls = answer(new Response('', { status }));
    await assert.rejects(startSync(env, async () => {}), new RegExp(`HTTP ${status}`));
    assert.equal(calls.length, tries, `HTTP ${status}`);
  }
  const calls = answer(new Response(''));
  await assert.rejects(worker.scheduled({}, { ...env, CRON_SECRET: '' }), /CRON_SECRET is not set/);
  assert.equal(calls.length, 0);
});

test('a service that was still waking is asked once more', async () => {
  const lines: string[] = [];
  console.log = (line: string) => void lines.push(line);
  for (const waking of [() => new Response('<html>Service waking up</html>'), () => new Response('', { status: 502 })]) {
    const answers = [waking(), Response.json({ ok: true, synced: 4, fresh: 0, waiting: 0, failed: 0, signedOut: 0 })];
    globalThis.fetch = async () => answers.shift()!;
    const waits: number[] = [];
    await startSync(env, async (ms) => void waits.push(ms));
    assert.deepEqual(waits, [75_000]);
  }
  assert.equal(lines.length, 2);
});

test('an open tab syncs again only when its data and its last try are both three minutes old', () => {
  const freshMs = 180_000;
  assert.equal(resyncDue({ ageMs: freshMs, sinceTryMs: freshMs, freshMs }), true);
  assert.equal(resyncDue({ ageMs: freshMs - 1, sinceTryMs: Infinity, freshMs }), false);
  assert.equal(resyncDue({ ageMs: Infinity, sinceTryMs: freshMs - 1, freshMs }), false, 'a failed try waits too');
  assert.equal(OPEN_TAB_SYNC, false, 'off unless the build turns it on');
  assert.equal(HOURLY_SYNC, false);
});
