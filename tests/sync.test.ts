/**
 * Sync integration: the real sync code against the mock ERP and an in-memory
 * MongoDB. The mock serves real ERP captchas, which the built-in reader
 * (lib/erp/solve.ts) reads; tests that need a misread swap the reader.
 * No network beyond localhost.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, type Db } from 'mongodb';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4199;
const MOCK = `http://localhost:${PORT}`;

let mongo: MongoMemoryServer;
let mock: ChildProcess;
let client: MongoClient;
let db: Db;
let users: typeof import('../lib/db/users');
let snapshots: typeof import('../lib/db/snapshots');
let sync: typeof import('../lib/sync');
let erp: typeof import('../lib/erp/client');
let cron: typeof import('../app/api/cron/sync/route');
let captcha: typeof import('../lib/erp/autocaptcha');
let fullSync: typeof import('../lib/erp/full-sync');
let seal: typeof import('../lib/db/password-seal');
let realRead: (image: string) => Promise<string>;

const G = 'google-sync-test';
const A = '9900000001';
const B = '9900000002';
/** A Y25 B.Tech CSE trimester (PBL) student, under a Google user of their own. */
const GT = 'google-trimester-test';
const C = '9900000003';

async function control(body: unknown) {
  const r = await fetch(`${MOCK}/__mock/control`, { method: 'POST', body: JSON.stringify(body) });
  return (await r.json()) as { counters: { logins: number; captchas: number; courselists?: number; dashboards?: number } };
}
const counters = async () => (await control({})).counters;
async function resetKnobs() {
  await control({ knobs: { rateLimitLogins: false, failDatasets: [], loginDelayMs: 0, registerDelayMs: 0, strictReferer: false, attendanceDbDown: false } });
  captcha.captchaReader.read = realRead;
}
/** The next `n` readings come back as `text` (a plausible misread unless given); then the real reader again. */
function misread(n: number, text = 'zzzzzz') {
  let left = n;
  captcha.captchaReader.read = async (image) => (left-- > 0 ? text : realRead(image));
}
const userDoc = () => db.collection('users').findOne({ googleId: G });
const latest = (id: string) => snapshots.getLatestSnapshot(G, id);

before(async () => {
  process.env.MONGOMS_VERSION ??= '7.0.24';
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();
  process.env.ERP_BASE = MOCK;
  process.env.SESSION_SECRET = 'b'.repeat(64);
  process.env.CRON_SECRET = 'cron-test-secret';
  process.env.HOURLY_SYNC = 'on';
  // KL's programme-structure sites (lib/klef.ts), served by the mock: Y25's, cut down.
  process.env.PROGRAM_SITE_URL = `${MOCK}/__program/y{batch}btech/`;
  mock = spawn(process.execPath, [join(root, 'tests/mock-erp/server.mjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(mock.stdout!, 'data');
  users = await import('../lib/db/users');
  snapshots = await import('../lib/db/snapshots');
  sync = await import('../lib/sync');
  erp = await import('../lib/erp/client');
  seal = await import('../lib/db/password-seal');
  cron = await import('../app/api/cron/sync/route');
  captcha = await import('../lib/erp/autocaptcha');
  fullSync = await import('../lib/erp/full-sync');
  realRead = captcha.captchaReader.read;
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

test('linking encrypts the password before it reaches the database, mirrored as erpUid / creds', async () => {
  await users.linkAccount({ googleId: G, email: 's@example.com', name: 'S', universityId: A, password: 'kl-test-pass' });
  const u = await userDoc();
  assert.equal(u?.erpUid, A);
  assert.equal(u?.erpPass, undefined);
  assert.equal(u?.accounts[0].erpPass, undefined);
  assert.match(u?.creds, /^p2\.[0-9a-f]{10}\./);
  assert.equal(u?.accounts[0].creds, u?.creds);
  assert.ok(!JSON.stringify(u).includes('kl-test-pass'), 'no readable password anywhere in the document');
  assert.equal(seal.openPassword(A, u?.creds), 'kl-test-pass');
  assert.equal(seal.openPassword(B, u?.creds), null, 'a seal only opens for its own account');
});

test('sync pulls everything; a second auto sync inside 5.5 minutes stays off the ERP', async () => {
  const user = (await users.getUser(G))!;
  const first = await sync.syncAccount({ user, universityId: A, force: true });
  assert.equal(first.code, 'synced');
  assert.equal(first.snapshot?.attendance.length, 6);
  assert.equal(first.snapshot?.timetable.length, 6);
  assert.equal(first.snapshot?.cgpa, 8.5);
  const logins = (await counters()).logins;
  const second = await sync.syncAccount({ user, universityId: A, force: false });
  assert.equal(second.code, 'fresh');
  assert.equal((await counters()).logins, logins);
  assert.equal(await db.collection('locks').countDocuments(), 0, 'lock released');
});

test('the term is the newest with attendance; a chosen term overrides it', async () => {
  const user = (await users.getUser(G))!;
  const auto = await sync.syncAccount({ user, universityId: A, force: true });
  assert.equal(auto.code, 'synced');
  assert.deepEqual(auto.snapshot?.term, { academicyear: '30', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' });
  assert.ok(auto.snapshot?.termOptions?.years.some((x) => x.label === '2025-2026'));
  assert.equal(await users.setAccountTerm(G, A, { academicyear: '29', semesterid: '1' }), true);
  const older = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.deepEqual(older.snapshot?.term, { academicyear: '29', semesterid: '1', semester: 'Odd Sem', yearLabel: '2025-2026' });
  assert.deepEqual(older.snapshot?.attendance.map((s) => s.code), ['24CS1205', '24MT1105']);
  assert.deepEqual(users.viewAccounts((await users.getUser(G))!)[0].term, { academicyear: '29', semesterid: '1' });
  await users.setAccountTerm(G, A, null);
  const back = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(back.snapshot?.attendance.length, 6);
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].term, null);
});

test('an ERP that errors on direct course-list requests is read the way its own page does', async () => {
  await control({ knobs: { strictReferer: true } });
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  assert.equal(r.snapshot?.attendance.length, 6);
  assert.equal(r.snapshot?.term.semester, 'Even Sem');
  await resetKnobs();
});

test('an attendance register that crashes in the ERP database still picks the newest term and syncs the rest', async () => {
  // Start from nothing synced for this term, like the real ERP on 3 Nov 2026.
  await db.collection('snapshots').deleteMany({});
  await control({ knobs: { attendanceDbDown: true } });
  const before = (await counters()).courselists ?? 0;
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  // The crash happens per registered course, so the first candidate (Even Sem, newest year) is the term.
  assert.deepEqual(r.snapshot?.term, { academicyear: '30', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' });
  // The candidate terms (2 years × 2 semesters here) are asked at once, each exactly once:
  // nothing is retried against a database error.
  assert.equal(((await counters()).courselists ?? 0) - before, 4, 'one ask per candidate term, no retries');
  assert.equal(r.snapshot?.attendance.length, 0);
  assert.match(r.snapshot?.issues.attendance ?? '', /database error/);
  assert.equal(r.snapshot?.attendanceSyncedAt, null);
  assert.equal(r.snapshot?.timetable.length, 6, 'the other pages still sync');
  assert.equal(r.snapshot?.cgpa, 8.5);
  await resetKnobs();
});

test('attendance synced before the register went down stays, dated to when it was read', async () => {
  const good = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(good.snapshot?.attendance.length, 6);
  assert.deepEqual(good.snapshot?.issues, {});
  assert.equal(good.snapshot?.attendanceSyncedAt, good.snapshot?.syncedAt);
  await control({ knobs: { attendanceDbDown: true } });
  const down = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(down.code, 'synced');
  assert.equal(down.snapshot?.attendance.length, 6, 'kept');
  assert.ok(down.snapshot?.issues.attendance);
  assert.equal(down.snapshot?.attendanceSyncedAt, good.snapshot?.syncedAt);
  const again = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(again.snapshot?.attendanceSyncedAt, good.snapshot?.syncedAt, 'still the original read');
  await resetKnobs();
  const back = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.deepEqual(back.snapshot?.issues, {});
  assert.equal(back.snapshot?.attendanceSyncedAt, back.snapshot?.syncedAt);
});

test('a legacy sealed password this server can open is resealed with the password key', async () => {
  const sealed = erp.sealSession({ pw: 'kl-test-pass' });
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { creds: sealed, 'accounts.0.creds': sealed }, $unset: { erpPass: '', 'accounts.0.erpPass': '' } },
  );
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  const u = await userDoc();
  assert.equal(u?.erpPass, undefined);
  assert.equal(u?.accounts[0].erpPass, undefined);
  assert.match(u?.accounts[0].creds, /^p2\.[0-9a-f]{10}\./);
  assert.equal(u?.creds, u?.accounts[0].creds);
  assert.equal(seal.openPassword(A, u?.creds), 'kl-test-pass');
});

test('a plain-text password an older build stored is sealed by a sync and by the backend sweep', async () => {
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { erpPass: 'kl-test-pass', 'accounts.0.erpPass': 'kl-test-pass' }, $unset: { creds: '', 'accounts.0.creds': '' } },
  );
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  let u = await userDoc();
  assert.equal(u?.erpPass, undefined);
  assert.equal(u?.accounts[0].erpPass, undefined);
  assert.equal(seal.openPassword(A, u?.accounts[0].creds), 'kl-test-pass');

  await db.collection('users').updateOne({ googleId: G }, { $set: { 'accounts.0.erpPass': 'kl-test-pass' }, $unset: { 'accounts.0.creds': '' } });
  assert.equal(await users.sealPlaintextPasswords(), 1);
  u = await userDoc();
  assert.equal(u?.accounts[0].erpPass, undefined);
  assert.equal(seal.openPassword(A, u?.accounts[0].creds), 'kl-test-pass');
  assert.equal(await users.sealPlaintextPasswords(), 0, 'nothing left to seal');
});

test('a password saved on a deployment with another key never pauses the account for the others', async () => {
  const saved = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'c'.repeat(64);
  const foreign = erp.sealSession({ pw: 'kl-test-pass' });
  process.env.SESSION_SECRET = saved;
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { 'accounts.0.creds': foreign, creds: foreign }, $unset: { erpPass: '', 'accounts.0.erpPass': '' } },
  );
  const before = (await counters()).logins;
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'needs_password');
  assert.ok(r.snapshot, 'still returns the last good data');
  assert.equal((await counters()).logins, before);
  const view = users.viewAccounts((await users.getUser(G))!)[0];
  assert.equal(view.needsPassword, true, 'this site asks for it');
  assert.equal(view.lastError?.message, users.UNREADABLE_HERE);
  assert.equal((await userDoc())?.accounts[0].needsPassword ?? false, false, 'but nothing is stored: the other site keeps syncing');
  assert.equal((await userDoc())?.accounts[0].creds, foreign, 'and its seal is untouched');
  // Re-entering the password here resumes syncing here, and keeps the other site's seal.
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'kl-test-pass' });
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
  assert.deepEqual((await userDoc())?.accounts[0].otherSeals, undefined, 'a pre-p2 seal names no key, so it is not kept');
  await db.collection('users').updateOne({ googleId: G }, { $unset: { 'accounts.0.otherSeals': '' } });
});

test('two deployments with different keys both keep syncing once the password is entered on each', async () => {
  const mine = process.env.SESSION_SECRET;
  const theirs = 'c'.repeat(64);
  // Entered on the other site: sealed with its key.
  process.env.SESSION_SECRET = theirs;
  const theirSeal = seal.sealPassword(A, 'kl-test-pass');
  await db.collection('users').updateOne({ googleId: G }, { $set: { creds: theirSeal, 'accounts.0.creds': theirSeal }, $unset: { 'accounts.0.otherSeals': '' } });
  // Here it can't be read: no pause is written, this site asks for it once.
  process.env.SESSION_SECRET = mine;
  assert.equal((await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true })).code, 'needs_password');
  assert.equal((await userDoc())?.accounts[0].needsPassword ?? false, false);
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'kl-test-pass' });
  assert.deepEqual((await userDoc())?.accounts[0].otherSeals, [theirSeal], 'the other site’s seal is kept');
  assert.equal((await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true })).code, 'synced');
  // And the other site still reads its own, after this site's writes.
  process.env.SESSION_SECRET = theirs;
  const there = users.findAccount((await users.getUser(G))!, A)!;
  assert.equal(users.resolvePassword(there)?.password, 'kl-test-pass');
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
  process.env.SESSION_SECRET = mine;
  await db.collection('users').updateOne({ googleId: G }, { $unset: { 'accounts.0.otherSeals': '' } });
});

test('SESSION_SECRET_PREVIOUS opens passwords saved with an old key and reseals them', async () => {
  const mine = process.env.SESSION_SECRET!;
  const old = 'c'.repeat(64);
  process.env.SESSION_SECRET = old;
  const sealed = seal.sealPassword(A, 'kl-test-pass');
  process.env.SESSION_SECRET = mine;
  process.env.SESSION_SECRET_PREVIOUS = old;
  try {
    await db.collection('users').updateOne({ googleId: G }, { $set: { creds: sealed, 'accounts.0.creds': sealed } });
    const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
    assert.equal(r.code, 'synced');
    const creds = (await userDoc())?.accounts[0].creds;
    assert.ok(seal.isCurrentSeal(creds), 'resealed with the current key');
  } finally {
    delete process.env.SESSION_SECRET_PREVIOUS;
  }
  assert.equal(seal.openPassword(A, (await userDoc())?.accounts[0].creds), 'kl-test-pass');
});

test('the “can’t decrypt” pause older builds stored for every site is lifted', async () => {
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { 'accounts.0.needsPassword': true, 'accounts.0.lastError': { code: 'needs_password', message: users.CANT_DECRYPT, at: new Date() } } },
  );
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false, 'not shown where it opens');
  assert.equal(await users.sealPlaintextPasswords(), 0);
  assert.equal((await userDoc())?.accounts[0].needsPassword, false, 'lifted by the backend sweep');
});

test('a pause the previous build left over the new encryption is lifted, on load and by a sync', async () => {
  const pause = {
    'accounts.0.needsPassword': true,
    'accounts.0.lastError': { code: 'needs_password', message: users.OLD_BUILD_UNREADABLE, at: new Date() },
  };
  await db.collection('users').updateOne({ googleId: G }, { $set: pause });
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false, 'never shown');
  assert.equal(await users.liftOldBuildPauses((await users.getUser(G))!), true);
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
  assert.equal(await users.liftOldBuildPauses((await users.getUser(G))!), false, 'nothing left to lift');

  await db.collection('users').updateOne({ googleId: G }, { $set: pause });
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);

  // A real pause (a rejected password) stays.
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { 'accounts.0.needsPassword': true, 'accounts.0.lastError': { code: 'bad_credentials', message: 'rejected', at: new Date() } } },
  );
  assert.equal(await users.liftOldBuildPauses((await users.getUser(G))!), false);
  assert.equal((await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true })).code, 'needs_password');
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'kl-test-pass' });
});

test('a password the ERP rejects pauses the account; the backend sync then leaves it alone', async () => {
  await control({ password: { id: A, value: 'changed-on-erp' } });
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'bad_credentials');
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, true);
  const loginsBefore = (await counters()).logins;
  await db.collection('snapshots').updateMany({}, { $set: { syncedAt: new Date(Date.now() - 3_600_000) } });
  const res = await cron.POST(new Request('http://x/api/cron/sync', { method: 'POST', headers: { Authorization: 'Bearer cron-test-secret' } }));
  const body = (await res.json()) as { results: { account: string; code: string }[] };
  assert.deepEqual(body.results, [{ account: '…001', code: 'needs_password' }]);
  assert.equal((await counters()).logins, loginsBefore, 'no login attempt with a known-bad password');
  // Screens read on demand (marks, profile, receipts…) never try the rejected password either.
  const { withErpSession, clearErpSession } = await import('../lib/db/erp-session');
  await clearErpSession(A);
  const paused = users.findAccount((await users.getUser(G))!, A)!;
  await assert.rejects(withErpSession(paused, async () => 'read', G), (e: { code?: string }) => e.code === 'needs_password');
  assert.equal((await counters()).logins, loginsBefore, 'no on-demand login with a known-bad password');
  await control({ password: { id: A, value: 'kl-test-pass' } });
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'kl-test-pass' });
});

test('an on-demand read whose login the ERP rejects pauses the account like a sync does', async () => {
  const { withErpSession, clearErpSession } = await import('../lib/db/erp-session');
  await clearErpSession(A);
  await control({ password: { id: A, value: 'changed-on-erp' } });
  const account = users.findAccount((await users.getUser(G))!, A)!;
  assert.equal(account.needsPassword ?? false, false);
  await assert.rejects(withErpSession(account, async () => 'read', G), (e: { code?: string }) => e.code === 'needs_password');
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, true, 'paused');
  await control({ password: { id: A, value: 'kl-test-pass' } });
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'kl-test-pass' });
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
});

test('captcha misreads are retried; three in a row is a captcha failure, not a password problem', async () => {
  misread(2);
  const ok = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(ok.code, 'synced');
  misread(3);
  const bad = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(bad.code, 'bad_captcha');
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
  await resetKnobs();
});

test('a wrong captcha is retried with a fresh captcha each time', async () => {
  misread(1);
  const before = await counters();
  await fullSync.autoLogin(A, 'kl-test-pass');
  const after = await counters();
  assert.equal(after.logins - before.logins, 2, 'the misread login, then the right one');
  assert.equal(after.captchas - before.captchas, 2, 'a fresh captcha for the second attempt');
  await resetKnobs();
});

test('a wrong password fails at once: no retry, one captcha, one login', async () => {
  const before = await counters();
  await assert.rejects(fullSync.autoLogin(A, 'not-the-password'), (e: { code?: string }) => e.code === 'bad_credentials');
  const after = await counters();
  assert.equal(after.logins - before.logins, 1);
  assert.equal(after.captchas - before.captchas, 1);
});

test('an implausible reading gets a fresh captcha before any login is spent on it', async () => {
  misread(1, 'ab');
  const before = await counters();
  await fullSync.autoLogin(A, 'kl-test-pass');
  const after = await counters();
  assert.equal(after.captchas - before.captchas, 2);
  assert.equal(after.logins - before.logins, 1, 'only the plausible reading is submitted');
  await resetKnobs();
});

test('a reader that fails is reported as such, without a login', async () => {
  captcha.captchaReader.read = async () => {
    throw new Error('model missing');
  };
  const before = await counters();
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'solver_unavailable');
  assert.equal((await counters()).logins, before.logins);
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
  await resetKnobs();
});

test('one failing ERP page keeps the previous data for it', async () => {
  const prev = await latest(A);
  await control({ knobs: { failDatasets: ['timetable'] } });
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  assert.equal(r.snapshot?.timetable.length, prev?.timetable.length);
  assert.ok((r.snapshot?.timetable.length ?? 0) > 0);
  await control({ knobs: { failDatasets: ['attendance', 'timetable', 'internals', 'results', 'cgpa'] } });
  const all = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(all.code, 'erp_unreachable');
  assert.equal(all.snapshot?.attendance.length, 6, 'last good data still served');
  await resetKnobs();
});

test('two syncs of one account at once: the second waits its turn', async () => {
  await control({ knobs: { loginDelayMs: 400 } });
  const user = (await users.getUser(G))!;
  const [a, b] = await Promise.all([
    sync.syncAccount({ user, universityId: A, force: true }),
    sync.syncAccount({ user, universityId: A, force: true }),
  ]);
  assert.deepEqual([a.code, b.code].sort(), ['busy', 'synced']);
  await resetKnobs();
});

test('a rate-limited ERP is reported and backed off', async () => {
  await control({ knobs: { rateLimitLogins: true } });
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'rate_limited');
  await resetKnobs();
});

test('multiple accounts: each syncs; removing one deletes its password and data', async () => {
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: B, password: 'other-pass-2' });
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: B, force: true });
  assert.equal(r.code, 'synced');
  assert.equal(r.snapshot?.attendance.length, 2);
  assert.equal(r.snapshot?.term.semester, 'Odd Sem', 'even of the newest year is empty, so odd');
  assert.equal((await userDoc())?.erpUid, A, 'first account stays primary');
  assert.equal(await users.makePrimary(G, B), true);
  assert.equal((await userDoc())?.erpUid, B);
  assert.equal(await users.removeAccount(G, B), true);
  await snapshots.deleteSnapshots(G, B);
  const u = await userDoc();
  assert.equal(u?.erpUid, A);
  assert.equal(seal.openPassword(A, u?.creds), 'kl-test-pass');
  assert.equal(u?.accounts.length, 1);
  assert.equal(await latest(B), null);
});

test('backend sync: unauthorized callers are refused; results mask account ids', async () => {
  const no = await cron.POST(new Request('http://x/api/cron/sync', { method: 'POST' }));
  assert.equal(no.status, 401);
  await db.collection('snapshots').updateMany({}, { $set: { syncedAt: new Date(Date.now() - 3_600_000) } });
  const res = await cron.POST(new Request('http://x/api/cron/sync', { method: 'POST', headers: { Authorization: 'Bearer cron-test-secret' } }));
  const body = (await res.json()) as { synced: number; results: { account: string; code: string }[] };
  assert.equal(body.synced, 1);
  assert.deepEqual(body.results, [{ account: '…001', code: 'synced' }]);
  assert.ok(!JSON.stringify(body).includes(A));
});

test('backend sync: with the hourly sync off, a call with CRON_SECRET syncs nothing', async () => {
  const stale = new Date(Date.now() - 3_600_000);
  await db.collection('snapshots').updateMany({}, { $set: { syncedAt: stale } });
  const post = (auth: string) => cron.POST(new Request('http://x/api/cron/sync', { method: 'POST', headers: { Authorization: auth } }));
  delete process.env.HOURLY_SYNC;
  try {
    const res = await post('Bearer cron-test-secret');
    assert.equal(res.status, 200, 'the Worker does not count it as a failed run');
    const body = (await res.json()) as { paused?: boolean; synced: number };
    assert.equal(body.paused, true);
    assert.equal(body.synced, 0);
    assert.equal(await db.collection('snapshots').countDocuments({ syncedAt: { $ne: stale } }), 0);
    assert.equal((await post('Bearer wrong')).status, 401);
  } finally {
    process.env.HOURLY_SYNC = 'on';
  }
});

test('the GitHub Actions job syncs on its own, prints only counts, and refuses another password key', async () => {
  await db.collection('snapshots').updateMany({}, { $set: { syncedAt: new Date(Date.now() - 3_600_000) } });
  let theirs = seal.passwordKeyFingerprint();
  const health = createServer((_req, res) => res.end(JSON.stringify({ passwordKey: theirs })));
  health.listen(0);
  await once(health, 'listening');
  const url = `http://localhost:${(health.address() as { port: number }).port}/api/health`;
  const job = async (env: Record<string, string> = {}) => {
    const p = spawn(process.execPath, ['--import', 'tsx', 'scripts/background-sync.ts', '--check-keys'], { cwd: root, env: { ...process.env, HEALTH_URLS: url, ...env } });
    let out = '';
    p.stdout.on('data', (b) => (out += b));
    p.stderr.on('data', (b) => (out += b));
    const [code] = await once(p, 'close');
    return { code, out };
  };
  const syncedAt = async () => (await latest(A))!.syncedAt.getTime();
  try {
    const before = await syncedAt();
    theirs = 'another-key';
    const refused = await job();
    assert.equal(refused.code, 1);
    assert.match(refused.out, /Nothing was synced/);
    assert.equal(await syncedAt(), before);
    assert.equal((await job({ SESSION_SECRET: '' })).code, 1, 'a missing secret fails the run');

    theirs = seal.passwordKeyFingerprint();
    const ran = await job();
    assert.equal(ran.code, 0, ran.out);
    assert.match(ran.out, /"synced":1/);
    assert.ok((await syncedAt()) > before);
    for (const secret of [A, A.slice(-3), 'kl-test-pass', process.env.SESSION_SECRET!, 'mongodb://', '[sync]', '[full-sync]']) {
      assert.ok(!ran.out.includes(secret), `the public log leaves out ${secret}`);
    }
  } finally {
    health.close();
  }
});

test('backend sync: only people signed in to Attenly are synced', async () => {
  const signIns = await import('../lib/db/sign-ins');
  const { authOptions } = await import('../lib/auth');
  const run = async () => {
    await db.collection('snapshots').updateMany({}, { $set: { syncedAt: new Date(Date.now() - 3_600_000) } });
    const res = await cron.POST(new Request('http://x/api/cron/sync', { method: 'POST', headers: { Authorization: 'Bearer cron-test-secret' } }));
    const { synced, signedOut } = (await res.json()) as { synced: number; signedOut: number };
    return { synced, signedOut };
  };
  const day = 86_400_000;
  const updatedAt = async () => (await userDoc())?.updatedAt.getTime();

  // Saved before sign-ins were kept: counts as signed in, for 30 days at most.
  await db.collection('users').updateOne({ googleId: G }, { $unset: { signedInUntil: '' } });
  assert.deepEqual(await run(), { synced: 1, signedOut: 0 });
  const assumed = (await userDoc())?.signedInUntil.getTime();
  assert.ok(assumed > Date.now() + 29 * day && assumed <= Date.now() + 30 * day);

  // Signing out stops it, without touching the linked account or its password.
  const before = await userDoc();
  await authOptions.events!.signOut!({ token: { sub: G }, session: {} as never });
  const after = await userDoc();
  assert.equal(after?.signedInUntil, null);
  assert.deepEqual({ ...after, signedInUntil: 0 }, { ...before, signedInUntil: 0 });
  const logins = (await counters()).logins;
  assert.deepEqual(await run(), { synced: 0, signedOut: 1 });
  assert.equal((await userDoc())?.signedInUntil, null, 'a signed-out user is not assumed signed in again');
  assert.equal((await counters()).logins, logins);

  // A sign-in that has ended doesn't count; a live one does, and an older device never shortens it.
  await signIns.markSignedIn(G, new Date(Date.now() - 1000));
  assert.deepEqual(await run(), { synced: 0, signedOut: 1 });
  const stamp = await updatedAt();
  const until = new Date(Date.now() + 20 * day);
  await signIns.markSignedIn(G, until);
  await signIns.markSignedIn(G, new Date(Date.now() + 5 * day));
  assert.equal((await userDoc())?.signedInUntil.getTime(), until.getTime());
  assert.equal(await updatedAt(), stamp);
  assert.deepEqual(await run(), { synced: 1, signedOut: 0 });
});

test('a manual sync reuses the saved ERP session: the second click logs in again only if it must', async () => {
  await resetKnobs();
  const user = (await users.getUser(G))!;
  const first = await sync.syncAccount({ user, universityId: A, force: true, manual: true });
  assert.equal(first.code, 'synced');
  const before = await counters();
  const again = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, manual: true });
  assert.equal(again.code, 'synced');
  assert.equal(again.snapshot?.attendance.length, 6);
  const after = await counters();
  assert.equal(after.logins, before.logins, 'no second ERP login');
  assert.equal(after.captchas, before.captchas, 'no second captcha read');
  // The session is sealed at rest: no raw cookie ever lands in the database.
  const doc = await db.collection('erpSessions').findOne({ universityId: A });
  assert.equal(typeof doc?.sealed, 'string');
  assert.ok(!String(doc?.sealed).includes('PHPSESSID'), 'the jar is not stored in the clear');
});

test('the app’s background refresh reuses a recent login, and logs in again once it is half an hour old', async () => {
  await resetKnobs();
  const user = (await users.getUser(G))!;
  await sync.syncAccount({ user, universityId: A, force: true, manual: true });
  let before = await counters();
  const quick = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, reuseSession: true });
  assert.equal(quick.code, 'synced');
  assert.equal((await counters()).logins, before.logins, 'a recent login is reused');
  // Age the saved login past half an hour: the refresh logs in, which is what notices a changed password.
  const doc = await db.collection('erpSessions').findOne({ universityId: A });
  const open = erp.unsealSession<Record<string, unknown>>(String(doc?.sealed))!;
  await db.collection('erpSessions').updateOne({ universityId: A }, { $set: { sealed: erp.sealSession({ ...open, loggedInAt: Date.now() - 31 * 60_000 }) } });
  before = await counters();
  const aged = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, reuseSession: true });
  assert.equal(aged.code, 'synced');
  assert.equal((await counters()).logins, before.logins + 1, 'an old login is renewed');
  // The button never pays for that: it still reuses whatever works.
  await db.collection('erpSessions').updateOne({ universityId: A }, { $set: { sealed: erp.sealSession({ ...open, loggedInAt: Date.now() - 31 * 60_000 }) } });
  before = await counters();
  await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, manual: true });
  assert.equal((await counters()).logins, before.logins, 'the button reuses it');
});

test('a manual sync gives up inside five seconds and says the ERP is slow', async () => {
  // A login that never returns is the worst case: the button still answers.
  await control({ knobs: { loginDelayMs: 20_000 } });
  await db.collection('erpSessions').deleteMany({});
  const started = Date.now();
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, manual: true });
  const took = Date.now() - started;
  assert.equal(r.code, 'erp_slow');
  assert.match(r.message ?? '', /slow/i);
  assert.ok(took < 6_000, `answered in ${took}ms`);
  // The numbers from the last good sync are still served.
  assert.equal(r.snapshot?.attendance.length, 6);
  await resetKnobs();
});


test('Force sync waits out an ERP slower than any single request used to be allowed, logging in once', async () => {
  // A login slower than the old 8-second cap on one request, let alone the button's budget.
  await control({ knobs: { loginDelayMs: 10_000 } });
  await db.collection('erpSessions').deleteMany({});
  const button = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, manual: true });
  assert.equal(button.code, 'erp_slow');
  assert.match(button.message ?? '', /Force sync/, 'the button points at Force sync');
  await db.collection('erpSessions').deleteMany({});
  const before = await counters();
  const started = Date.now();
  const patient = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, patient: true });
  assert.equal(patient.code, 'synced');
  assert.ok(Date.now() - started >= 10_000, 'it waited for the slow login');
  assert.equal(patient.snapshot?.attendance.length, 6);
  const after = await counters();
  assert.equal(after.logins, before.logins + 1, 'one login, never asked again');
  await resetKnobs();
});

test('a login reads no dashboard: the redirect after it is not followed', async () => {
  await resetKnobs();
  await db.collection('erpSessions').deleteMany({});
  const before = await counters();
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, patient: true });
  assert.equal(r.code, 'synced');
  const after = await counters();
  assert.equal(after.logins, before.logins + 1);
  assert.equal(after.dashboards ?? 0, before.dashboards ?? 0, 'the dashboard was never loaded');
});

test('Force sync waits for another sync of the account instead of answering busy', async () => {
  await resetKnobs();
  // Someone else (another device, the backend job) holds the account's sync lock for a few seconds.
  await db.collection('locks').updateOne(
    { _id: `sync:${A}` as unknown as never },
    { $set: { until: new Date(Date.now() + 4_000), owner: 'someone-else' } },
    { upsert: true },
  );
  const started = Date.now();
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, patient: true });
  assert.equal(r.code, 'synced');
  assert.ok(Date.now() - started >= 3_000, 'it waited for the lock to come free');
  // The button still answers at once.
  await db.collection('locks').updateOne({ _id: `sync:${A}` as unknown as never }, { $set: { until: new Date(Date.now() + 4_000), owner: 'someone-else' } }, { upsert: true });
  const busy = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, manual: true });
  assert.equal(busy.code, 'busy');
  await db.collection('locks').deleteMany({});
});

test('Force sync starts over after captcha misreads instead of giving up', async () => {
  await resetKnobs();
  await db.collection('erpSessions').deleteMany({});
  // Three misreads fail one login; Force sync gets a fresh captcha and goes on.
  misread(3);
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, patient: true });
  assert.equal(r.code, 'synced');
  await resetKnobs();
});

test('a nickname is cleaned, saved on its own account, and cleared with null or an empty string', async () => {
  assert.equal(await users.setAccountLabel(G, A, '  My \t  main\naccount  '), true);
  let view = users.viewAccounts((await users.getUser(G))!);
  assert.equal(view.find((a) => a.universityId === A)?.label, 'My main account');
  // The password and the other account are untouched.
  const doc = await userDoc();
  const acc = (doc?.accounts as { universityId: string; creds?: string }[]).find((a) => a.universityId === A);
  assert.match(String(acc?.creds), /^p2\.[0-9a-f]{10}\./);
  assert.equal(await users.setAccountLabel(G, A, '   '), true);
  view = users.viewAccounts((await users.getUser(G))!);
  assert.equal(view.find((a) => a.universityId === A)?.label, null);
  await users.setAccountLabel(G, A, 'x'.repeat(60));
  view = users.viewAccounts((await users.getUser(G))!);
  assert.equal(view.find((a) => a.universityId === A)?.label?.length, 40);
  assert.equal(await users.setAccountLabel(G, A, null), true);
  assert.equal(users.viewAccounts((await users.getUser(G))!).find((a) => a.universityId === A)?.label, null);
  assert.equal(await users.setAccountLabel(G, '1234567890', 'Nobody'), false, 'an account that is not linked');
});

test('a background sync also reads the fee orders and every course register', async () => {
  await resetKnobs();
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');

  // Payments: every order the ERP lists, on every page of its grid, with the column set it prints.
  assert.equal(r.snapshot?.feeOrders.length, 3);
  assert.deepEqual(
    r.snapshot?.feeOrders.map((o) => o.orderNo),
    ['SBI:P-96539:T-1793586750', 'HDF:P-96539:T-1793586629', 'HDF:P-96539:T-1791714022'],
    'the order on page 2 too, after page 1',
  );
  const first = r.snapshot?.feeOrders[0];
  assert.equal(first?.orderNo, 'SBI:P-96539:T-1793586750');
  assert.equal(first?.amount, 45000);
  assert.equal(first?.semester, 'Even Sem');
  assert.equal(first?.gateway, 'ePay');
  assert.equal(first?.status, 'success');
  assert.equal(first?.gatewayRef, '0255910414');
  assert.match(first?.receiptHref ?? '', /fee_receipt&id=ord-1$/);

  // History: one record per conducted class in the term (301 across the six courses).
  assert.equal(r.snapshot?.classes.length, 301);
  const sample = r.snapshot?.classes.find((c) => c.code === '24CS2203' && !c.present);
  assert.ok(sample, 'the absences are recorded too');
  assert.match(sample.date, /^2026-\d{2}-\d{2}$/);
  assert.equal(sample.component, 'L');
  assert.ok(sample.period.length > 0);
});

test('the manual sync reads the course registers too, alongside everything else', async () => {
  await db.collection('snapshots').updateMany({ universityId: A }, { $set: { classes: [] } });
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, manual: true });
  assert.equal(r.code, 'synced');
  assert.equal(r.snapshot?.classes.length, 301, 'History refreshed by the button');
  assert.equal(r.snapshot?.feeOrders.length, 3);
});

test('registers still out near the manual deadline keep their previous copy; the button still answers', async () => {
  const before = await latest(A);
  assert.equal(before?.classes.length, 301);
  await control({ knobs: { registerDelayMs: 8_000 } });
  const started = Date.now();
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, manual: true });
  const took = Date.now() - started;
  assert.equal(r.code, 'synced');
  assert.ok(took < 5_000, `answered in ${took}ms`);
  assert.equal(r.snapshot?.classes.length, 301, 'kept, not wiped');
  assert.equal(r.snapshot?.attendance.length, 6, 'the rest is fresh');
  await resetKnobs();
});

test('a term with a class in the last few days is pulled without asking about newer terms', async () => {
  const { termIsRunning } = await import('../lib/terms');
  const day = (ago: number) => new Date(Date.now() + 330 * 60_000 - ago * 86_400_000).toISOString().slice(0, 10);
  assert.equal(termIsRunning([{ date: day(2) }]), true);
  assert.equal(termIsRunning([{ date: day(30) }]), false);
  assert.equal(termIsRunning([]), false);
  // The mock's term has records months old, so a hinted sync still checks the newer terms;
  // one with recent records skips them: a single course list, for the term itself.
  await db.collection('snapshots').updateMany({ universityId: A }, { $set: { classes: [{ date: day(1), code: 'X', period: '1', component: 'L', present: true }] } });
  const before = (await counters()).courselists ?? 0;
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, manual: true });
  assert.equal(r.code, 'synced');
  assert.equal(((await counters()).courselists ?? 0) - before, 1, 'only the running term');
});


test('a remembered term is trusted only while the ERP still lists its year id under the same label', async () => {
  const session = await fullSync.autoLogin(A, 'kl-test-pass');
  // The mock's id 29 is 2025-2026: a hint saying 29 is 2026-2027 came from a renumbered list.
  const stale = { academicyear: '29', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' };
  const data = await fullSync.pullAll(session, undefined, { hint: stale, hintRunning: true });
  assert.deepEqual([data.term.academicyear, data.term.semesterid], ['30', '2'], 'the newest term with attendance, found again');
  assert.equal(data.attendance.length, 6);
  // A hint the list still agrees with is pulled straight away.
  const good = { academicyear: '30', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' };
  const before = (await counters()).courselists ?? 0;
  const again = await fullSync.pullAll(session, undefined, { hint: good, hintRunning: true });
  assert.equal(again.attendance.length, 6);
  assert.equal(((await counters()).courselists ?? 0) - before, 1, 'one course list, for the hinted term');
});

test('CGPA and fee orders survive a term change when their read fails', async () => {
  await resetKnobs();
  const user = (await users.getUser(G))!;
  const first = await sync.syncAccount({ user, universityId: A, force: true });
  assert.ok(first.snapshot && first.snapshot.cgpa != null && first.snapshot.feeOrders.length > 0);
  await users.setAccountTerm(G, A, { academicyear: '29', semesterid: '1' });
  await control({ knobs: { failDatasets: ['cgpa', 'fees'] } });
  const older = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(older.code, 'synced');
  assert.equal(older.snapshot?.term.academicyear, '29');
  assert.equal(older.snapshot?.cgpa, first.snapshot.cgpa, 'CGPA kept');
  assert.equal(older.snapshot?.feeOrders.length, first.snapshot.feeOrders.length, 'fee orders kept');
  await resetKnobs();
  await users.setAccountTerm(G, A, null);
});

/* ------------------------------------------------------------------ */
/* Trimester students: the programme structure and the next trimester  */
/* ------------------------------------------------------------------ */

const EVEN_2026 = { academicyear: '30', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' };

test('a trimester student’s programme is read from the batch’s site, kept for a day, and saved on the snapshot', async () => {
  await resetKnobs();
  await control({ knobs: { thirdTrimester: false } });
  const klef = await import('../lib/klef');
  klef.forgetPrograms();
  await db.collection('programs').deleteMany({});
  await users.linkAccount({ googleId: GT, email: 't@example.com', name: 'T', universityId: C, password: 'trisem-pass-3' });
  const pages = (await counters() as { programPages?: number }).programPages ?? 0;
  const r = await sync.syncAccount({ user: (await users.getUser(GT))!, universityId: C, force: true });
  assert.equal(r.code, 'synced');
  // Even before the third trimester starts, Even Sem holds the latest trimester (T05) over Odd Sem's T04.
  assert.deepEqual(r.snapshot?.term, EVEN_2026);
  assert.deepEqual(r.snapshot?.program, {
    batch: '25', mode: 'pbl', branch: 'CSE', term: 'T05', trimester: 5, weeks: 12, source: `${MOCK}/__program/y25btech/`,
  });
  // The database copy is written in the background (lib/klef.ts refresh): give it a moment.
  let stored = await db.collection('programs').findOne({ _id: '25' as never });
  for (let i = 0; i < 40 && !stored; i++) {
    await new Promise((r) => setTimeout(r, 25));
    stored = await db.collection('programs').findOne({ _id: '25' as never });
  }
  assert.ok(stored?.map?.branches?.CSE?.['25CS2205E'], 'the cut-down structure is stored for every server instance');
  assert.ok(!JSON.stringify(stored).includes(C), 'nothing about the student is stored with it');
  // Read once: the next syncs use the copy (memory, then the database) for a day.
  const again = await sync.syncAccount({ user: (await users.getUser(GT))!, universityId: C, force: true });
  assert.equal(again.snapshot?.program?.term, 'T05');
  klef.forgetPrograms();
  assert.equal((await klef.programMap('25'))?.batch, '25', 'a fresh instance takes the stored copy');
  assert.equal(((await counters() as { programPages?: number }).programPages ?? 0) - pages, 1, 'the site was read once');
  // A batch without a site is simply unknown.
  assert.equal(await klef.programMap('26'), null);
  // Semester students have no programme.
  const a = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(a.snapshot?.program, null);
});

test('the next trimester is found on its own, even in a semester the ERP lists after Even Sem', async () => {
  await control({ knobs: { thirdTrimester: true } });
  const klef = await import('../lib/klef');
  const session = await fullSync.autoLogin(C, 'trisem-pass-3');
  // The ERP's order alone (even before the rest) never reaches the third trimester…
  const plain = await fullSync.pullAll(session);
  assert.deepEqual([plain.term.academicyear, plain.term.semesterid], ['30', '2']);
  // …ranked by trimester, Summer Sem 2026-2027 (T06) wins, with or without the shown term as a hint.
  const ranked = await fullSync.pullAll(session, undefined, { rank: klef.programRanker() });
  assert.deepEqual([ranked.term.academicyear, ranked.term.semesterid, ranked.term.semester], ['30', '3', 'Summer Sem']);
  assert.deepEqual(ranked.attendance.map((x) => x.code), ['25CS2311E', '25CS2310E']);
  const hinted = await fullSync.pullAll(session, undefined, { hint: EVEN_2026, rank: klef.programRanker() });
  assert.equal(hinted.term.semesterid, '3');
  // Semester students keep the ERP's order (and its number of asks).
  const sa = await fullSync.autoLogin(A, 'kl-test-pass');
  const before = (await counters()).courselists ?? 0;
  const a = await fullSync.pullAll(sa, undefined, { rank: klef.programRanker() });
  assert.deepEqual([a.term.academicyear, a.term.semesterid], ['30', '2']);
  assert.equal(((await counters()).courselists ?? 0) - before, 4, 'no extra asks for a semester student');
});

test('a failed course: the grade list prints 0 credits, the batch site gives its 4', async () => {
  const klef = await import('../lib/klef');
  const session = await fullSync.autoLogin(C, 'trisem-pass-3');
  const credits = klef.creditsReader();
  const os = (d: { cgpaRows: { courseCode: string; credits: number }[] }) => d.cgpaRows.find((r) => r.courseCode === '25CS2104E')?.credits;
  try {
    // A page with no totals above the grid: the site alone. (9·4 + 8·4 + 10·4 + 0·4) / 16 = 6.75, not 108 / 12 = 9.00.
    await control({ knobs: { failedCourse: true } });
    const plain = await fullSync.pullAll(session, undefined, { hint: EVEN_2026, hintRunning: true });
    assert.equal(os(plain), 0, 'without the site, as printed');
    assert.equal(plain.cgpa, 9);
    const read = await fullSync.pullAll(session, undefined, { hint: EVEN_2026, hintRunning: true, credits });
    assert.equal(os(read), 4);
    assert.equal(read.cgpa, 6.75);
    assert.deepEqual(read.sgpaTerms.map((t) => [t.semester, t.sgpa, t.credits]), [['Odd Sem', 6.75, 16]]);
    // The page as the real ERP prints it, totals and all: the same, with or without the site.
    await control({ knobs: { failedCourse: 'totals' } });
    for (const opts of [{}, { credits }]) {
      const d = await fullSync.pullAll(session, undefined, { hint: EVEN_2026, hintRunning: true, ...opts });
      assert.equal(os(d), 4);
      assert.equal(d.cgpa, 6.75);
    }
  } finally {
    await control({ knobs: { failedCourse: false } });
  }
});

test('course credits are saved apart, a document per course, and read back without the site', async () => {
  const klef = await import('../lib/klef');
  const pages = async () => ((await counters()) as { programPages?: number }).programPages ?? 0;
  const credits = db.collection<{ _id: string; credits: number; batch: string }>('courseCredits');
  // The site was read above: every course it credits is saved, and nothing about any student.
  assert.deepEqual(await credits.findOne({ _id: '25CS2104E' }, { projection: { _id: 1, credits: 1, batch: 1 } }), { _id: '25CS2104E', credits: 4, batch: '25' });
  assert.ok((await credits.countDocuments()) > 50);
  const all = JSON.stringify(await credits.find().toArray());
  for (const id of [A, B, C]) assert.ok(!all.includes(id), 'no University ID in the credits');

  // A fresh instance, with no copy of the programme anywhere: the saved credits answer, no download.
  const programs = await db.collection('programs').find().toArray();
  try {
    klef.forgetPrograms();
    await db.collection('programs').deleteMany({});
    const before = await pages();
    assert.deepEqual(await klef.creditsReader({ waitMs: 0 })(['25CS2104E', '25sc1104e', 'VAC-1']), { '25CS2104E': 4, '25SC1104E': 3.5 });
    assert.equal((await pages()) - before, 0, 'the site was not read');
  } finally {
    await db.collection('programs').deleteMany({});
    if (programs.length > 0) await db.collection('programs').insertMany(programs);
    klef.forgetPrograms();
  }
});

test('a programme copy stored before credits were read is read again once, and the credits saved', async () => {
  const klef = await import('../lib/klef');
  const pages = async () => ((await counters()) as { programPages?: number }).programPages ?? 0;
  const credits = db.collection<{ _id: string; credits: number }>('courseCredits');
  await credits.deleteMany({});
  await db.collection('programs').updateOne({ _id: '25' as never }, { $unset: { 'map.credits': '' } });
  klef.forgetPrograms();
  const before = await pages();
  // Still a day from stale, but without credits: read again.
  assert.equal((await klef.programMap('25'))?.credits?.['25CS2104E'], 4);
  assert.equal((await pages()) - before, 1);
  assert.equal((await credits.findOne({ _id: '25CS2104E' }))?.credits, 4, 'saved by the read');
  // The stored copy has its credits now: another instance takes it as it is.
  klef.forgetPrograms();
  assert.ok((await klef.programMap('25'))?.credits);
  assert.equal((await pages()) - before, 1, 'no second read');
});

test('a semester student’s hinted sync asks about no more terms than before', async () => {
  await control({ knobs: { thirdTrimester: false } });
  // Old records: the shown term (Even Sem 2026-2027, the newest) isn't running, so it alone is asked.
  await db.collection('snapshots').updateMany({ universityId: A }, { $set: { classes: [] } });
  const before = (await counters()).courselists ?? 0;
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  assert.deepEqual(r.snapshot?.term, EVEN_2026);
  assert.equal(((await counters()).courselists ?? 0) - before, 1, 'the shown term only, as before');
});

test('a trimester whose teaching weeks are all behind it asks about newer terms; one with weeks left does not', async () => {
  await control({ knobs: { thirdTrimester: true } });
  // Twelve weeks of classes, the last one yesterday: still "running" by date, but its teaching is done.
  const day = (ago: number) => new Date(Date.now() + 330 * 60_000 - ago * 86_400_000).toISOString().slice(0, 10);
  const twelveWeeks = Array.from({ length: 12 }, (_, w) => ({ date: day(1 + w * 7), code: '25CS2205E', period: '1', component: 'L', present: true }));
  const program = { batch: '25', mode: 'pbl', branch: 'CSE', term: 'T05', trimester: 5, weeks: 12, source: null };
  await db.collection('snapshots').updateMany({ universityId: C }, { $set: { classes: twelveWeeks.slice(0, 3), program } });
  const before = (await counters()).courselists ?? 0;
  const running = await sync.syncAccount({ user: (await users.getUser(GT))!, universityId: C, force: true });
  assert.deepEqual(running.snapshot?.term, EVEN_2026, 'three teaching weeks in: the trimester is still on');
  assert.equal(((await counters()).courselists ?? 0) - before, 1, 'only the running term');
  await db.collection('snapshots').updateMany({ universityId: C }, { $set: { classes: twelveWeeks, program } });
  const done = await sync.syncAccount({ user: (await users.getUser(GT))!, universityId: C, force: true });
  assert.deepEqual([done.snapshot?.term.semesterid, done.snapshot?.term.semester], ['3', 'Summer Sem'], 'moved to the third trimester');
  assert.equal(done.snapshot?.program?.term, 'T06');
  assert.equal(done.snapshot?.program?.trimester, 6);
  await control({ knobs: { thirdTrimester: false } });
});

test('class timings are saved per account, cleaned, and cleared with null', async () => {
  const bad = await users.setAccountTimings(GT, '0000000000', [{ period: 1, start: '08:10', end: '09:00' }]);
  assert.equal(bad, false, 'an account that isn’t linked');
  assert.equal(
    await users.setAccountTimings(GT, C, [
      { period: 2, start: '9:00', end: '09:50' },
      { period: 1, start: '08:10', end: '09:00' },
      { period: 3, start: '11:00', end: '10:00' },
      { period: 99, start: '08:00', end: '09:00' },
    ] as never),
    true,
  );
  const view = users.viewAccounts((await users.getUser(GT))!).find((a) => a.universityId === C)!;
  assert.deepEqual(view.timings, [
    { period: 1, start: '08:10', end: '09:00' },
    { period: 2, start: '09:00', end: '09:50' },
  ]);
  // Re-entering the password keeps them.
  await users.linkAccount({ googleId: GT, email: 't@example.com', name: 'T', universityId: C, password: 'trisem-pass-3' });
  assert.equal(users.viewAccounts((await users.getUser(GT))!)[0].timings?.length, 2);
  await users.setAccountTimings(GT, C, null);
  assert.equal(users.viewAccounts((await users.getUser(GT))!)[0].timings, null);
  assert.equal((await db.collection('users').findOne({ googleId: GT }))?.accounts[0].timings, undefined);
});

test('a newer term that fails never hands the app back an older one; an answered newer term needn’t wait for older probes', async () => {
  await resetKnobs();
  const session = await fullSync.autoLogin(A, 'kl-test-pass');
  // 30:2 is A's newest term with courses; 29:1 is older and answers fine.
  await control({ knobs: { failTerms: ['30:2'] } });
  await assert.rejects(fullSync.pullAll(session), (e: { code?: string }) => e.code === 'erp_unreachable');
  // The term shown now answering is still fine to show, whatever an older one does.
  await control({ knobs: { failTerms: ['29:1'] } });
  const data = await fullSync.pullAll(session);
  assert.deepEqual([data.term.academicyear, data.term.semesterid], ['30', '2']);
  await control({ knobs: { failTerms: [] } });
});

test('a maintenance page served as a plain 200 is a failed read: attendance stays, and stays stale', async () => {
  await resetKnobs();
  const user = (await users.getUser(G))!;
  const good = await sync.syncAccount({ user, universityId: A, force: true });
  assert.equal(good.snapshot?.attendance.length, 6);
  await control({ knobs: { maintenanceAttendance: true } });
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.snapshot?.attendance.length, 6, 'the last good attendance is kept');
  assert.equal(r.snapshot?.attendanceSyncedAt, good.snapshot?.attendanceSyncedAt);
  await control({ knobs: { maintenanceAttendance: false } });
  // A sync that saved everything but attendance (the register down) doesn't make the next
  // automatic sync think the data is fresh: attendance is still the old read.
  const old = new Date(Date.now() - 10 * 60_000);
  await db.collection('snapshots').updateMany({ googleId: G, universityId: A }, { $set: { attendanceSyncedAt: old } });
  await control({ knobs: { attendanceDbDown: true } });
  const partial = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(partial.code, 'synced');
  assert.equal(partial.snapshot?.attendanceSyncedAt, old.toISOString());
  await control({ knobs: { attendanceDbDown: false } });
  const next = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: false });
  assert.equal(next.code, 'synced');
  assert.notEqual(next.snapshot?.attendanceSyncedAt, old.toISOString());
});

test('a failed read of another term keeps that term’s own last copy, whatever its label says now', async () => {
  const doc = (term: { academicyear: string; semesterid: string; semester: string }, codes: string[], failed: string[] = []) => ({
    term,
    attendance: codes.map((code) => ({ code, title: code, components: { L: { conducted: 10, attended: 9 }, T: { conducted: 0, attended: 0 }, P: { conducted: 0, attended: 0 }, S: { conducted: 0, attended: 0 } } })),
    timetable: [],
    internals: [],
    results: [],
    cgpaRows: [],
    cgpa: null,
    sgpaTerms: [],
    feeOrders: [],
    classes: [],
    syncedAt: new Date().toISOString(),
    failed,
    issues: {},
  });
  const GX = 'google-snapshot-terms';
  const save = async (d: ReturnType<typeof doc>) =>
    snapshots.saveFullSnapshot({ universityId: A, googleId: GX, data: d as never, previous: await snapshots.getLatestSnapshot(GX, A) });
  await save(doc({ academicyear: '29', semesterid: '1', semester: 'Odd Sem' }, ['OLD1', 'OLD2']));
  await save(doc({ academicyear: '30', semesterid: '2', semester: 'Even Sem' }, ['NEW1']));
  // Back to the old term; its attendance read fails, and the ERP now words it "Odd Semester".
  const back = await save(doc({ academicyear: '29', semesterid: '1', semester: 'Odd Semester' }, [], ['attendance']));
  assert.deepEqual(back.attendance.map((s) => s.code), ['OLD1', 'OLD2']);
  assert.equal(await db.collection('snapshots').countDocuments({ googleId: GX, universityId: A, 'term.academicyear': '29', 'term.semesterid': '1' }), 1);
  await db.collection('snapshots').deleteMany({ googleId: GX });
});

test('an account unlinked while its sync waits on the ERP gets nothing saved back', async () => {
  await resetKnobs();
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: B, password: 'other-pass-2' });
  await db.collection('erpSessions').deleteMany({});
  await control({ knobs: { loginDelayMs: 600 } });
  const running = sync.syncAccount({ user: (await users.getUser(G))!, universityId: B, force: true });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await users.removeAccount(G, B), true);
  await snapshots.deleteSnapshots(G, B);
  const r = await running;
  assert.equal(r.code, 'no_account');
  assert.equal(await latest(B), null);
  await resetKnobs();
});

test('marks still come when the exam-room page fails', async () => {
  await resetKnobs();
  const { readRecord } = await import('../lib/erp/records');
  const session = await fullSync.autoLogin(A, 'kl-test-pass');
  await control({ knobs: { failDatasets: ['seating'] } });
  const marks = await readRecord(session, 'marks');
  assert.ok(marks.courses.length > 0);
  assert.deepEqual(marks.seating, []);
  await resetKnobs();
});

test('a semester picked while another sync of the account runs is the one that ends up showing', async () => {
  await resetKnobs();
  await users.setAccountTerm(G, A, null);
  // The backend job read the account before the pick, and the ERP is slow to answer it.
  const stale = (await users.getUser(G))!;
  await db.collection('erpSessions').deleteMany({ universityId: A });
  await control({ knobs: { loginDelayMs: 1_500 } });
  const job = sync.syncAccount({ user: stale, universityId: A, force: true });
  await new Promise((r) => setTimeout(r, 400));
  // Settings: the pick is saved, then Force sync waits for the running sync and takes its answer.
  await users.setAccountTerm(G, A, { academicyear: '29', semesterid: '1' });
  const pick = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true, patient: true });
  await job;
  assert.equal(pick.code, 'synced');
  assert.equal(pick.snapshot?.term.academicyear, '29', 'the answer is for the semester picked');
  assert.equal((await latest(A))?.term.academicyear, '29', 'and so is the copy every screen opens on');
  await resetKnobs();
  await users.setAccountTerm(G, A, null);
  assert.equal((await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true })).snapshot?.term.academicyear, '30');
});

test('a password entered while a sync with the old one runs is never paused by that sync', async () => {
  await resetKnobs();
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'kl-test-pass' });
  // The backend job read the user before the password changed: it still holds the old one.
  const stale = (await users.getUser(G))!;
  await control({ password: { id: A, value: 'new-on-erp' } });
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'new-on-erp' });
  await db.collection('erpSessions').deleteMany({});
  const r = await sync.syncAccount({ user: stale, universityId: A, force: true, reuseSession: true });
  assert.notEqual(r.code, 'synced');
  const view = users.viewAccounts((await users.getUser(G))!)[0];
  assert.equal(view.needsPassword, false, 'the password just entered is not paused');
  assert.notEqual(view.lastError?.code, 'bad_credentials');
  // An on-demand read that started with the old password doesn't pause it either.
  const { withErpSession } = await import('../lib/db/erp-session');
  await assert.rejects(withErpSession(users.findAccount(stale, A)!, async () => 'read', G));
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
  // And the next sync, with the new password, gets through.
  assert.equal((await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true })).code, 'synced');
  await control({ password: { id: A, value: 'kl-test-pass' } });
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'kl-test-pass' });
  await db.collection('erpSessions').deleteMany({});
});

test('feedback: an answer the ERP filed differently is reported as failed, with what it filed', async () => {
  await resetKnobs();
  const { submitAllFeedback } = await import('../lib/erp/feedback');
  const session = await fullSync.autoLogin(B, 'other-pass-2');
  await control({ knobs: { failDatasets: ['feedback-misfile'] } });
  const run = await submitAllFeedback(session, 'Excellent');
  assert.ok(run.results.length > 0);
  for (const r of run.results) {
    assert.equal(r.status, 'failed', `${r.code} ${r.status}`);
    assert.match(r.error ?? '', /different answer/);
    assert.ok(r.questions.every((q) => q.answer === 'Unsatisfactory'));
  }
  await resetKnobs();
});
