/**
 * P0-21: a browser signed in without Google. A request made for one sign-in that answers
 * after a sign-out and another sign-in must leave the new one untouched. Controlled
 * asynchrony: a stand-in localStorage and fetch whose answers the test releases.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCAL_KEY, localPost, patchLocalAccountOf, readLocalAccount, writeLocalAccount, type LocalAccount } from '../components/local';
import { LOCAL_ERP_HEADER } from '../lib/local-snapshot';

const store = new Map<string, string>();
(globalThis as { localStorage?: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
} as Storage;

/** fetch that answers only when the test says so, with the ERP session header the server sets. */
let pending: ((erp: string) => void)[] = [];
globalThis.fetch = (async () =>
  new Promise<Response>((resolve) => {
    pending.push((erp) => resolve(new Response('{"ok":true}', { headers: { [LOCAL_ERP_HEADER]: erp } })));
  })) as typeof fetch;

const account = (over: Partial<LocalAccount>): LocalAccount => ({
  universityId: '9900000001',
  key: 'sealed-login-A',
  erp: 'erp-A',
  term: null,
  snapshot: null,
  lastInstructionDay: null,
  holidays: [],
  roomChanges: [],
  needsPassword: false,
  lastError: null,
  ...over,
});

beforeEach(() => {
  store.clear();
  pending = [];
});

test('P0-21: account A’s late answer leaves account B’s saved session unchanged', async () => {
  writeLocalAccount(account({}));
  const request = localPost('/api/local/records', { set: 'profile' });
  // A signs out; B signs in on this browser.
  writeLocalAccount(null);
  const b = account({ universityId: '9900000002', key: 'sealed-login-B', erp: 'erp-B', label: 'B' });
  writeLocalAccount(b);
  const before = store.get(LOCAL_KEY);
  pending.shift()!('erp-A-refreshed');
  await request;
  assert.equal(store.get(LOCAL_KEY), before, 'not one byte of B changed');
  assert.equal(readLocalAccount()?.erp, 'erp-B');
});

test('P0-21: the same University ID signed in again keeps its newer session', async () => {
  writeLocalAccount(account({}));
  const request = localPost('/api/local/sync', {});
  writeLocalAccount(null);
  writeLocalAccount(account({ key: 'sealed-login-A2', erp: 'erp-A2' }));
  pending.shift()!('erp-A-old');
  await request;
  assert.equal(readLocalAccount()?.erp, 'erp-A2');
  assert.equal(readLocalAccount()?.key, 'sealed-login-A2');
});

test('P0-21: the sign-in that asked still gets its refreshed session', async () => {
  writeLocalAccount(account({}));
  const request = localPost('/api/local/sync', {});
  pending.shift()!('erp-A-refreshed');
  await request;
  assert.equal(readLocalAccount()?.erp, 'erp-A-refreshed');
  assert.equal(patchLocalAccountOf('sealed-login-other', { label: 'x' }), null);
  assert.equal(readLocalAccount()?.label, null);
});
