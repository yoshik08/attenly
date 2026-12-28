/**
 * Upgrade compatibility, in-process: the state the baseline (f31492c) left, recorded by its own
 * code in tests/quality/upgrade/fixtures/f31492c.json (regenerate with
 * scripts/quality/upgrade-check.sh), read and then synced by this checkout.
 *
 * Disposable MongoDB and the mock ERP on localhost only; synthetic secrets.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { BSON, MongoClient, type Db } from 'mongodb';
import { A, B, consume, G1, G2, SECRETS, type State } from './upgrade/state.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const state = JSON.parse(readFileSync(join(root, 'tests/quality/upgrade/fixtures/f31492c.json'), 'utf8')) as State;
const PORT = 4196;
const MOCK = `http://localhost:${PORT}`;
let mongo: MongoMemoryServer;
let mock: ChildProcess;
let client: MongoClient;
let db: Db;

before(async () => {
  process.env.MONGOMS_VERSION ??= '7.0.24';
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();
  process.env.ERP_BASE = MOCK;
  process.env.PROGRAM_SITE_URL = `${MOCK}/__program/y{batch}btech/`;
  process.env.STAFF_PHOTOS_URL = `${MOCK}/__staff/`;
  mock = spawn(process.execPath, [join(root, 'tests/mock-erp/server.mjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(mock.stdout!, 'data');
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('skipwise');
});

after(async () => {
  await client?.close();
  await (await (globalThis as { __attenlyMongo?: Promise<MongoClient> }).__attenlyMongo)?.close();
  mock?.kill();
  await mongo?.stop();
});

const control = (knobs: Record<string, unknown>) => fetch(`${MOCK}/__mock/control`, { method: 'POST', body: JSON.stringify({ knobs }) });
/** Every document as stored, without the fields a sync is meant to change. */
const strip = (doc: Record<string, unknown> | null, drop: string[]) =>
  doc ? Object.fromEntries(Object.entries(doc).filter(([k]) => !drop.includes(k))) : null;

test('upgrade: the baseline’s sign-ins, links and documents all read with this code', async () => {
  const checked = await consume(root, db, state);
  assert.equal(checked.length, 6);
  assert.equal(process.env.SESSION_SECRET, SECRETS.SESSION_SECRET);
});

test('upgrade: a failed sync keeps the stored data; a good one changes only what it synced', async () => {
  const users = await import('../../lib/db/users');
  const sync = await import('../../lib/sync');
  const snaps = () => db.collection('snapshots');
  const before = await snaps().find({}).toArray();
  const g2User = await db.collection('users').findOne({ googleId: G2 });
  const g2Snap = await snaps().findOne({ googleId: G2 });

  // Every core dataset failing: the sync fails and nothing stored changes.
  await control({ failDatasets: ['attendance', 'timetable', 'cgpa', 'fees'] });
  try {
    const r = await sync.syncAccount({ user: (await users.getUser(G1))!, universityId: A, force: true });
    assert.equal(r.ok, false);
    assert.equal(r.snapshot?.attendance[0].components.L.attended, 8, 'the last good copy is what the app is given');
  } finally {
    await control({ failDatasets: [] });
  }
  assert.deepEqual(await snaps().find({}).toArray(), before, 'no snapshot written, none deleted');

  // A partial failure: CGPA and fees keep the stored copy, the rest is the ERP's.
  await control({ failDatasets: ['cgpa', 'fees'] });
  try {
    const r = await sync.syncAccount({ user: (await users.getUser(G1))!, universityId: A, force: true });
    assert.equal(r.code, 'synced');
    assert.equal(r.snapshot?.cgpa, 8, 'CGPA kept from the baseline’s document');
    assert.deepEqual(
      r.snapshot?.feeOrders.map((o) => o.orderNo),
      ['F1'],
    );
    assert.ok((r.snapshot?.attendance.length ?? 0) > 1, 'attendance is the ERP’s');
  } finally {
    await control({ failDatasets: [] });
  }

  // Only G1's copy of A changed: G1's B, G2's A and G2's user document are as stored.
  assert.deepEqual(await db.collection('users').findOne({ googleId: G2 }), g2User);
  assert.deepEqual(await snaps().findOne({ googleId: G2 }), g2Snap);
  assert.deepEqual(
    await snaps().findOne({ googleId: G1, universityId: B }),
    before.find((d) => d.googleId === G1 && d.universityId === B),
  );
  // No field lost on the documents the sync rewrote.
  const after = await snaps().find({ googleId: G1, universityId: A }).toArray();
  assert.equal(after.length, before.filter((d) => d.googleId === G1 && d.universityId === A).length, 'one document per term, none added or removed');
  for (const doc of after) {
    const old = before.find((d) => String(d._id) === String(doc._id))!;
    for (const key of Object.keys(old)) assert.ok(key in doc, `snapshot field ${key} kept`);
  }
  const g1 = await db.collection('users').findOne({ googleId: G1 });
  const g1Before = state.collections.users as { googleId: string }[];
  assert.ok(g1Before.some((u) => u.googleId === G1));
  assert.deepEqual(
    strip(g1 as Record<string, unknown>, ['_id', 'accounts', 'updatedAt', 'lastSyncAt', 'lastError', 'creds', 'needsPassword']),
    strip(
      (await (async () => {
        return BSON.EJSON.parse(JSON.stringify(g1Before.find((u) => u.googleId === G1)), { relaxed: false });
      })()) as Record<string, unknown>,
      ['_id', 'accounts', 'updatedAt', 'lastSyncAt', 'lastError', 'creds', 'needsPassword'],
    ),
    'the user’s preferences and other fields are untouched',
  );
});
