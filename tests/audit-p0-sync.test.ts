/**
 * P0 audit, against a disposable MongoDB (mongodb-memory-server) and the mock ERP on localhost:
 * maintenance pages served as 200 (P0-19) and account-wide fallbacks across semesters (P0-20).
 * No network beyond localhost; synthetic accounts and secrets only.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, type Db } from 'mongodb';
import type { FullSyncData } from '../lib/erp/full-sync';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4197;
const MOCK = `http://localhost:${PORT}`;
const G = 'google-audit-p0';
const A = '9900000001';

let mongo: MongoMemoryServer;
let mock: ChildProcess;
let client: MongoClient;
let db: Db;
let users: typeof import('../lib/db/users');
let snapshots: typeof import('../lib/db/snapshots');
let sync: typeof import('../lib/sync');

async function control(body: unknown) {
  const r = await fetch(`${MOCK}/__mock/control`, { method: 'POST', body: JSON.stringify(body) });
  return r.json();
}

before(async () => {
  process.env.MONGOMS_VERSION ??= '7.0.24';
  mongo = await MongoMemoryServer.create();
  // Only ever the disposable server: never a configured database.
  assert.match(mongo.getUri(), /^mongodb:\/\/127\.0\.0\.1:/);
  process.env.MONGODB_URI = mongo.getUri();
  process.env.ERP_BASE = MOCK;
  process.env.SESSION_SECRET = 'c'.repeat(64);
  process.env.PROGRAM_SITE_URL = `${MOCK}/__program/y{batch}btech/`;
  mock = spawn(process.execPath, [join(root, 'tests/mock-erp/server.mjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(mock.stdout!, 'data');
  users = await import('../lib/db/users');
  snapshots = await import('../lib/db/snapshots');
  sync = await import('../lib/sync');
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('skipwise');
});

after(async () => {
  await client?.close();
  const g = globalThis as { __attenlyMongo?: Promise<MongoClient> };
  await (await g.__attenlyMongo)?.close();
  mock?.kill();
  await mongo?.stop();
});

test('P0-19: maintenance pages served with a 200 keep the last good timetable, CGPA, fee orders and History', async () => {
  await users.linkAccount({ googleId: G, email: 'p0@example.com', name: 'P0', universityId: A, password: 'kl-test-pass' });
  const first = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(first.code, 'synced');
  const good = first.snapshot!;
  assert.ok(good.timetable.length > 0 && good.cgpaRows.length > 0 && good.feeOrders.length > 0 && good.classes.length > 0);

  await control({ knobs: { maintenanceDatasets: ['timetable', 'cgpa', 'fees', 'registers'] } });
  try {
    const second = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
    assert.equal(second.code, 'synced', 'attendance still came in');
    const kept = second.snapshot!;
    assert.deepEqual(kept.timetable, good.timetable);
    assert.deepEqual(kept.cgpaRows, good.cgpaRows);
    assert.equal(kept.cgpa, good.cgpa);
    assert.deepEqual(kept.feeOrders, good.feeOrders);
    assert.equal(kept.classes.length, good.classes.length);
  } finally {
    await control({ knobs: { maintenanceDatasets: [] } });
  }
});

/** A pull as lib/erp/full-sync.ts returns it, for saveFullSnapshot. */
const pull = (over: Partial<FullSyncData>): FullSyncData => ({
  term: { academicyear: '30', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' },
  attendance: [],
  timetable: [],
  internals: [],
  results: [],
  cgpaRows: [],
  cgpa: null,
  sgpaTerms: [],
  feeOrders: [],
  classes: [],
  syncedAt: new Date().toISOString(),
  failed: [],
  issues: {},
  ...over,
});
const grade = (code: string, gradePoint: number) => ({
  courseCode: code,
  courseName: code,
  grade: 'A',
  gradePoint,
  credits: 4,
  status: '',
  academicYear: '2026-2027',
  semester: 'Odd Sem',
});
const fee = (no: string) => ({
  orderNo: no,
  academicYear: '2026-2027',
  semester: '1',
  head: 'H',
  subHead: 'S',
  gateway: 'G',
  currency: 'INR',
  amount: 100,
  orderDate: '2026-08-01',
  status: 'success',
  gatewayRef: 'R',
  receiptHref: '',
});

test('P0-20: switching back to a semester during a CGPA and fees failure keeps the newest account-wide copy', async () => {
  const g = 'google-audit-p0-switch';
  const save = (data: FullSyncData) => snapshots.saveFullSnapshot({ universityId: A, googleId: g, data, previous: null });
  const EVEN = { academicyear: '30', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' };
  const ODD = { academicyear: '30', semesterid: '1', semester: 'Odd Sem', yearLabel: '2026-2027' };
  // Even Sem first, with the CGPA and fee orders of the time.
  await save(pull({ term: EVEN, syncedAt: '2026-12-01T00:00:00.000Z', cgpaRows: [grade('OLD', 7)], cgpa: 7, feeOrders: [fee('F1')] }));
  // Then Odd Sem, by which time a new grade and a new payment are in.
  const latest1 = await snapshots.getLatestSnapshot(g, A);
  await snapshots.saveFullSnapshot({
    universityId: A,
    googleId: g,
    previous: latest1,
    data: pull({ term: ODD, syncedAt: '2026-12-10T00:00:00.000Z', cgpaRows: [grade('OLD', 7), grade('NEW', 9)], cgpa: 8, feeOrders: [fee('F2'), fee('F1')] }),
  });
  // Back to Even Sem while My CGPA and the fee orders fail.
  const latest2 = await snapshots.getLatestSnapshot(g, A);
  const back = await snapshots.saveFullSnapshot({
    universityId: A,
    googleId: g,
    previous: latest2,
    data: pull({ term: EVEN, syncedAt: '2026-12-11T00:00:00.000Z', failed: ['cgpa', 'fees'] }),
  });
  assert.deepEqual(
    back.cgpaRows.map((r) => r.courseCode),
    ['OLD', 'NEW'],
    'the newest CGPA, not Even Sem’s own older copy',
  );
  assert.equal(back.cgpa, 8);
  assert.deepEqual(
    back.feeOrders.map((o) => o.orderNo),
    ['F2', 'F1'],
  );
  // Term data still comes from the term's own copy only.
  assert.equal(back.term.semesterid, '2');
  assert.equal(await db.collection('snapshots').countDocuments({ googleId: g }), 2, 'one document per term, nothing deleted');
});
