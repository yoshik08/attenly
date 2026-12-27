import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import worker from '../workers/cron/src/index';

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
  for (const status of [308, 401, 503, 504]) {
    answer(new Response('', { status }));
    await assert.rejects(worker.scheduled({}, env), new RegExp(`HTTP ${status}`));
  }
  const calls = answer(new Response(''));
  await assert.rejects(worker.scheduled({}, { ...env, CRON_SECRET: '' }), /CRON_SECRET is not set/);
  assert.equal(calls.length, 0);
});
