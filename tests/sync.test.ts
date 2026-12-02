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
let pwCrypto: typeof import('../lib/db/password-crypto');
let realRead: (image: string) => Promise<string>;

const G = 'google-sync-test';
const A = '9900000001';
const B = '9900000002';

async function control(body: unknown) {
  const r = await fetch(`${MOCK}/__mock/control`, { method: 'POST', body: JSON.stringify(body) });
  return (await r.json()) as { counters: { logins: number; captchas: number; courselists?: number } };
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
  process.env.ERP_PASSWORD_KEY = 'd'.repeat(64);
  process.env.CRON_SECRET = 'cron-test-secret';
  mock = spawn(process.execPath, [join(root, 'tests/mock-erp/server.mjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(mock.stdout!, 'data');
  users = await import('../lib/db/users');
  snapshots = await import('../lib/db/snapshots');
  sync = await import('../lib/sync');
  erp = await import('../lib/erp/client');
  cron = await import('../app/api/cron/sync/route');
  captcha = await import('../lib/erp/autocaptcha');
  fullSync = await import('../lib/erp/full-sync');
  pwCrypto = await import('../lib/db/password-crypto');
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

const opened = (enc: unknown) => pwCrypto.decryptPassword(String(enc))?.password;

test('linking stores the password encrypted, mirrored as erpUid / erpPassEnc', async () => {
  await users.linkAccount({ googleId: G, email: 's@example.com', name: 'S', universityId: A, password: 'kl-test-pass' });
  const u = await userDoc();
  assert.equal(u?.erpUid, A);
  assert.equal(u?.erpPass, undefined);
  assert.equal(u?.accounts[0].erpPass, undefined);
  assert.ok(!JSON.stringify(u).includes('kl-test-pass'), 'no unencrypted copy anywhere in the document');
  assert.match(String(u?.erpPassEnc), /^v1\./);
  assert.equal(opened(u?.erpPassEnc), 'kl-test-pass');
  assert.equal(opened(u?.accounts[0].erpPassEnc), 'kl-test-pass');
  assert.equal(u?.creds, undefined);
});

test('password encryption: fresh IV each time, tamper and wrong key fail closed', () => {
  const a = pwCrypto.encryptPassword('p@ss wörd');
  const b = pwCrypto.encryptPassword('p@ss wörd');
  assert.notEqual(a, b);
  assert.deepEqual(pwCrypto.decryptPassword(a), { password: 'p@ss wörd', stale: false });
  const parts = a.split('.');
  const ct = Buffer.from(parts[4], 'base64url');
  ct[0] ^= 1;
  parts[4] = ct.toString('base64url');
  assert.equal(pwCrypto.decryptPassword(parts.join('.')), null);
  assert.equal(pwCrypto.decryptPassword('kl-test-pass'), null);
  const saved = process.env.ERP_PASSWORD_KEY;
  process.env.ERP_PASSWORD_KEY = 'e'.repeat(64);
  try {
    assert.equal(pwCrypto.decryptPassword(a), null, 'an unknown key opens nothing');
    process.env.ERP_PASSWORD_KEY_PREVIOUS = saved;
    assert.deepEqual(pwCrypto.decryptPassword(a), { password: 'p@ss wörd', stale: true }, 'a previous key still opens it');
  } finally {
    process.env.ERP_PASSWORD_KEY = saved;
    delete process.env.ERP_PASSWORD_KEY_PREVIOUS;
  }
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

test('a legacy unencrypted password still syncs and is encrypted by that sync', async () => {
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { erpPass: 'kl-test-pass', 'accounts.0.erpPass': 'kl-test-pass' }, $unset: { erpPassEnc: '', 'accounts.0.erpPassEnc': '' } },
  );
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
  const u = await userDoc();
  assert.ok(!JSON.stringify(u).includes('kl-test-pass'), 'no unencrypted copy left');
  assert.equal(opened(u?.erpPassEnc), 'kl-test-pass');
  assert.equal(u?.erpPass, undefined);
  assert.equal(u?.accounts[0].erpPass, undefined);
  assert.equal(opened(u?.accounts[0].erpPassEnc), 'kl-test-pass');
});

test('a password encrypted under a previous key syncs and is re-encrypted under the current one', async () => {
  const current = process.env.ERP_PASSWORD_KEY!;
  process.env.ERP_PASSWORD_KEY = 'f'.repeat(64);
  const old = pwCrypto.encryptPassword('kl-test-pass');
  process.env.ERP_PASSWORD_KEY = current;
  process.env.ERP_PASSWORD_KEY_PREVIOUS = 'f'.repeat(64);
  try {
    await db.collection('users').updateOne({ googleId: G }, { $set: { erpPassEnc: old, 'accounts.0.erpPassEnc': old } });
    const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
    assert.equal(r.code, 'synced');
    const u = await userDoc();
    assert.notEqual(u?.accounts[0].erpPassEnc, old);
    assert.deepEqual(pwCrypto.decryptPassword(String(u?.accounts[0].erpPassEnc)), { password: 'kl-test-pass', stale: false });
  } finally {
    delete process.env.ERP_PASSWORD_KEY_PREVIOUS;
  }
});

test('an encrypted password no known key opens pauses the account without touching the ERP', async () => {
  const current = process.env.ERP_PASSWORD_KEY!;
  process.env.ERP_PASSWORD_KEY = 'a'.repeat(64);
  const foreign = pwCrypto.encryptPassword('kl-test-pass');
  process.env.ERP_PASSWORD_KEY = current;
  const keep = (await userDoc())?.accounts[0].erpPassEnc;
  await db.collection('users').updateOne({ googleId: G }, { $set: { erpPassEnc: foreign, 'accounts.0.erpPassEnc': foreign } });
  const before = (await counters()).logins;
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'needs_password');
  assert.equal((await counters()).logins, before);
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { erpPassEnc: keep, 'accounts.0.erpPassEnc': keep, 'accounts.0.needsPassword': false } },
  );
});

test('a legacy sealed password this server can open is re-saved encrypted', async () => {
  const sealed = erp.sealSession({ pw: 'kl-test-pass' });
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { creds: sealed, 'accounts.0.creds': sealed }, $unset: { erpPassEnc: '', 'accounts.0.erpPassEnc': '', erpPass: '', 'accounts.0.erpPass': '' } },
  );
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');
  const u = await userDoc();
  assert.equal(u?.erpPass, undefined);
  assert.equal(opened(u?.erpPassEnc), 'kl-test-pass');
  assert.equal(opened(u?.accounts[0].erpPassEnc), 'kl-test-pass');
  assert.equal(u?.creds, undefined);
  assert.equal(u?.accounts[0].creds, undefined);
});

test('a sealed password from another server pauses the account without touching the ERP', async () => {
  const saved = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'c'.repeat(64);
  const foreign = erp.sealSession({ pw: 'kl-test-pass' });
  process.env.SESSION_SECRET = saved;
  await db.collection('users').updateOne(
    { googleId: G },
    { $set: { 'accounts.0.creds': foreign, creds: foreign }, $unset: { erpPassEnc: '', 'accounts.0.erpPassEnc': '', erpPass: '', 'accounts.0.erpPass': '' } },
  );
  const before = (await counters()).logins;
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'needs_password');
  assert.ok(r.snapshot, 'still returns the last good data');
  assert.equal((await counters()).logins, before);
  const view = users.viewAccounts((await users.getUser(G))!)[0];
  assert.equal(view.needsPassword, true);
  // Re-entering the password (the link flow) resumes syncing.
  await users.linkAccount({ googleId: G, email: 's@example.com', universityId: A, password: 'kl-test-pass' });
  assert.equal(users.viewAccounts((await users.getUser(G))!)[0].needsPassword, false);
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
  assert.equal(opened(u?.erpPassEnc), 'kl-test-pass');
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


test('a background sync also reads the fee orders and every course register', async () => {
  await resetKnobs();
  const r = await sync.syncAccount({ user: (await users.getUser(G))!, universityId: A, force: true });
  assert.equal(r.code, 'synced');

  // Payments: every order the ERP lists, with the column set it prints.
  assert.equal(r.snapshot?.feeOrders.length, 3);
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
