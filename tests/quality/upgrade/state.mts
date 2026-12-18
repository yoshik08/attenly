/**
 * Upgrade compatibility: the state a deployment leaves behind, made with one checkout's own
 * code (`produce`), and read back with another's (`consume`). Run either side against any
 * checkout with tests/quality/upgrade/run.mts (cwd = that checkout), so the baseline makes the
 * state the candidate must read (upgrade), and the candidate makes the state the baseline must
 * read (rollback).
 *
 * Every secret here is synthetic and every database is a disposable mongodb-memory-server.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { strict as assert } from 'node:assert';
import { BSON, type Db } from 'mongodb';

export const SECRETS = {
  SESSION_SECRET: 'a1'.repeat(32),
  /** A key rotated out: seals made with it must still open via SESSION_SECRET_PREVIOUS. */
  OLD_SESSION_SECRET: 'b2'.repeat(32),
  NEXTAUTH_SECRET: 'upgrade-test-nextauth-secret-not-real',
};
export const G1 = 'google-upgrade-1';
export const G2 = 'google-upgrade-2';
export const A = '9900000001';
export const B = '9900000002';
export const PASS_A = 'kl-test-pass';
export const PASS_B = 'other-pass-2';
const FAR = 4_102_444_800_000; // 2100-01-01

export interface State {
  producedBy: string;
  tokens: {
    seal: string;
    sealOldKey: string;
    localLogin: string;
    localErp: string;
    widget: string;
    calendar: string;
    nextAuthJwt: string;
  };
  /** Collections as stored, in MongoDB extended JSON. */
  collections: Record<string, unknown[]>;
}

const load = <T,>(root: string, rel: string): Promise<T> => import(pathToFileURL(join(root, rel)).href) as Promise<T>;

function setEnv(env: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

type Seal = typeof import('../../../lib/db/password-seal');
type Local = typeof import('../../../lib/local');
type Widget = typeof import('../../../lib/widget-token');
type Calendar = typeof import('../../../lib/calendar-token');
type Users = typeof import('../../../lib/db/users');
type Snaps = typeof import('../../../lib/db/snapshots');

const term = (semesterid: string, semester: string) => ({ academicyear: '30', semesterid, semester, yearLabel: '2026-2027' });
const course = (code: string, attended: number) => ({
  code,
  title: code,
  components: { L: { conducted: 10, attended }, T: { conducted: 0, attended: 0 }, P: { conducted: 0, attended: 0 }, S: { conducted: 0, attended: 0 } },
});
const pull = (over: Record<string, unknown>) => ({
  term: term('2', 'Even Sem'),
  attendance: [course('24CS2203', 8)],
  timetable: [
    { day: 'Mon', periods: [{ period: 'P1', start: '9:00', end: '9:50', subjectCode: '24CS2203', subjectTitle: 'OS', room: 'R1', faculty: '', type: 'L' }] },
  ],
  internals: [],
  results: [],
  cgpaRows: [{ courseCode: 'X', courseName: 'X', grade: 'A', gradePoint: 8, credits: 4, status: '', academicYear: '2025-2026', semester: 'Odd Sem' }],
  cgpa: 8,
  sgpaTerms: [{ key: '2025-2026::Odd Sem', academicYear: '2025-2026', semester: 'Odd Sem', sgpa: 8, credits: 4 }],
  feeOrders: [
    {
      orderNo: 'F1',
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
    },
  ],
  classes: [{ date: '2026-12-14', code: '24CS2203', period: '1', component: 'L', present: true }],
  syncedAt: '2026-12-15T04:30:00.000Z',
  failed: [],
  issues: {},
  ...over,
});

/**
 * Sets the clock to `at` (Date.now() and new Date()) and returns what puts it back: tokens in a
 * committed fixture were made at one moment, and their own expiry is checked against that moment.
 */
function pinClock(at: number): () => void {
  const Real = globalThis.Date;
  class Pinned extends Real {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(at);
      else super(...(args as [number]));
    }
  }
  // Assigned rather than declared in the class body (Tailwind scans this file for class names).
  Pinned.now = () => at;
  globalThis.Date = Pinned as DateConstructor;
  return () => {
    globalThis.Date = Real;
  };
}

function atTime<R>(at: number, fn: () => R): R {
  const restore = pinClock(at);
  try {
    return fn();
  } finally {
    restore();
  }
}

async function atTimeAsync<R>(at: number, fn: () => Promise<R>): Promise<R> {
  const restore = pinClock(at);
  try {
    return await fn();
  } finally {
    restore();
  }
}

/** The state `root`'s code writes: tokens, user documents, snapshots (MONGODB_URI must be a disposable server). */
export async function produce(root: string, db: Db, label: string): Promise<State> {
  setEnv({ SESSION_SECRET: SECRETS.OLD_SESSION_SECRET, SESSION_SECRET_PREVIOUS: undefined, NEXTAUTH_SECRET: SECRETS.NEXTAUTH_SECRET });
  const seal = await load<Seal>(root, 'lib/db/password-seal.ts');
  const sealOldKey = seal.sealPassword(A, PASS_A);
  setEnv({ SESSION_SECRET: SECRETS.SESSION_SECRET });
  const local = await load<Local>(root, 'lib/local.ts');
  const widget = await load<Widget>(root, 'lib/widget-token.ts');
  const calendar = await load<Calendar>(root, 'lib/calendar-token.ts');
  const { encode } = await import('next-auth/jwt');
  const tokens: State['tokens'] = {
    seal: seal.sealPassword(A, PASS_A),
    sealOldKey,
    localLogin: local.sealLogin(A, PASS_A),
    localErp: local.sealErp(A, { jar: { PHPSESSID: 'synthetic' }, csrf: 'csrf-synthetic', exp: FAR, loggedInAt: Date.parse('2026-12-15T04:00:00Z') }),
    widget: widget.signWidget({
      g: G1,
      u: A,
      s: widget.cleanWidgetSettings({ target: 80, weights: { L: 100, T: 100, P: 50, S: 25 }, tcbr: { enabled: false, perCourse: {} } }),
    }),
    calendar: calendar.signCalendar({ g: G1, u: A }),
    nextAuthJwt: await encode({ token: { sub: G1, name: 'Upgrade One', email: 'one@example.com' }, secret: SECRETS.NEXTAUTH_SECRET, maxAge: 30 * 24 * 3600 }),
  };

  const users = await load<Users>(root, 'lib/db/users.ts');
  const snaps = await load<Snaps>(root, 'lib/db/snapshots.ts');
  await users.linkAccount({ googleId: G1, email: 'one@example.com', name: 'One', universityId: A, password: PASS_A, label: 'Main' });
  await users.linkAccount({ googleId: G1, email: 'one@example.com', name: 'One', universityId: B, password: PASS_B });
  await users.linkAccount({ googleId: G2, email: 'two@example.com', name: 'Two', universityId: A, password: PASS_A });
  await users.setAccountTerm(G1, B, { academicyear: '30', semesterid: '1' });
  await users.setPrefs(G1, {
    lastInstructionDay: '2027-04-30',
    holidays: [{ id: 'h1', from: '2027-01-14', to: '2027-01-15', name: 'Sankranti' }],
    roomChanges: [],
  });
  await snaps.saveFullSnapshot({
    universityId: A,
    googleId: G1,
    data: pull({ term: term('1', 'Odd Sem'), syncedAt: '2026-12-01T04:30:00.000Z' }) as never,
    previous: null,
  });
  await snaps.saveFullSnapshot({ universityId: A, googleId: G1, data: pull({}) as never, previous: await snaps.getLatestSnapshot(G1, A) });
  await snaps.saveFullSnapshot({
    universityId: B,
    googleId: G1,
    data: pull({ term: term('1', 'Odd Sem'), attendance: [course('24MT1105', 9)] }) as never,
    previous: null,
  });
  await snaps.saveFullSnapshot({ universityId: A, googleId: G2, data: pull({ attendance: [course('24CS2203', 5)] }) as never, previous: null });

  const { EJSON } = BSON;
  const collections: State['collections'] = {};
  for (const name of ['users', 'snapshots']) {
    collections[name] = JSON.parse(EJSON.stringify(await db.collection(name).find({}).toArray(), { relaxed: false }));
  }
  return { producedBy: label, tokens, collections };
}

/** Load stored collections into a disposable database (EJSON keeps dates and ids). */
export async function restore(db: Db, state: State) {
  const { EJSON } = BSON;
  for (const [name, docs] of Object.entries(state.collections)) {
    await db.collection(name).deleteMany({});
    if (docs.length) await db.collection(name).insertMany(EJSON.parse(JSON.stringify(docs), { relaxed: false }) as never[]);
  }
}

/**
 * Reads `state` with `root`'s code and asserts what an upgrade (or a rollback) must keep:
 * every sign-in still works, every stored document reads, accounts stay apart.
 */
export async function consume(root: string, db: Db, state: State): Promise<string[]> {
  const checked: string[] = [];
  // The current key, with the one rotated out listed as previous.
  setEnv({ SESSION_SECRET: SECRETS.SESSION_SECRET, SESSION_SECRET_PREVIOUS: SECRETS.OLD_SESSION_SECRET, NEXTAUTH_SECRET: SECRETS.NEXTAUTH_SECRET });
  const seal = await load<Seal>(root, 'lib/db/password-seal.ts');
  const local = await load<Local>(root, 'lib/local.ts');
  const widget = await load<Widget>(root, 'lib/widget-token.ts');
  const calendar = await load<Calendar>(root, 'lib/calendar-token.ts');
  const { decode } = await import('next-auth/jwt');
  const t = state.tokens;

  assert.equal(seal.openPassword(A, t.seal), PASS_A, 'sealed password');
  assert.equal(seal.openPassword(A, t.sealOldKey), PASS_A, 'password sealed with a rotated-out key');
  assert.equal(seal.openPassword(B, t.seal), null, 'a seal opens only for its own account');
  checked.push('encrypted passwords (current and rotated key)');
  assert.deepEqual(local.openLogin(t.localLogin), { universityId: A, password: PASS_A }, 'sealed local login');
  // A sealed ERP session expires a few hours after it was sealed (lib/local.ts), so a committed
  // fixture can't be opened at today's date. Its expiry is found from the token itself (it opens
  // up to that moment and never after), then it is checked on both sides of it.
  const opens = (at: number) => atTime(at, () => local.openErp(t.localErp, A)) != null;
  let open = 0;
  let closed = Date.now();
  if (opens(closed)) [open, closed] = [closed, closed + 366 * 24 * 3600_000];
  assert.ok(opens(open) && !opens(closed), 'sealed ERP session opens before its expiry and not after');
  while (closed - open > 1) {
    const mid = Math.floor((open + closed) / 2);
    if (opens(mid)) open = mid;
    else closed = mid;
  }
  const erp = atTime(open, () => local.openErp(t.localErp, A));
  assert.equal(erp?.csrf, 'csrf-synthetic', 'sealed ERP session');
  assert.equal(
    atTime(open, () => local.openErp(t.localErp, B)),
    null,
    'an ERP session opens only for its own account',
  );
  checked.push('local sign-in and sealed ERP session');
  const w = widget.verifyWidget(t.widget);
  assert.equal(w?.u, A, 'widget link');
  assert.equal(w?.s.target, 80);
  assert.deepEqual(calendar.verifyCalendar(t.calendar), { g: G1, u: A }, 'calendar link');
  checked.push('widget and calendar links');
  // Made at the same moment as the ERP session above: read as of then (it carries a 30-day expiry).
  const jwt = await atTimeAsync(open, () => decode({ token: t.nextAuthJwt, secret: SECRETS.NEXTAUTH_SECRET }));
  assert.equal(jwt?.sub, G1, 'Google session cookie');
  checked.push('Google (NextAuth) session');

  await restore(db, state);
  const users = await load<Users>(root, 'lib/db/users.ts');
  const snaps = await load<Snaps>(root, 'lib/db/snapshots.ts');
  const u1 = await users.getUser(G1);
  assert.ok(u1, 'user document');
  const views = users.viewAccounts(u1);
  assert.deepEqual(views.map((a) => a.universityId).sort(), [A, B]);
  assert.equal(views.find((a) => a.universityId === A)?.label, 'Main');
  assert.deepEqual(views.find((a) => a.universityId === B)?.term, { academicyear: '30', semesterid: '1' });
  assert.equal(users.resolvePassword(users.findAccount(u1, A)!)?.password, PASS_A);
  assert.equal(users.resolvePassword(users.findAccount(u1, B)!)?.password, PASS_B);
  assert.equal(users.prefsOf(u1).lastInstructionDay, '2027-04-30');
  assert.equal(users.prefsOf(u1).holidays.length, 1);
  checked.push('user documents, linked accounts, picked term, preferences');
  const own = await snaps.getLatestSnapshot(G1, A);
  const other = await snaps.getLatestSnapshot(G2, A);
  assert.ok(own && other);
  const view = snaps.toClientSnapshot(own);
  assert.equal(view.term.semesterid, '2');
  assert.equal(view.attendance[0].components.L.attended, 8);
  assert.equal(view.cgpa, 8);
  assert.equal(view.feeOrders.length, 1);
  assert.equal(view.classes.length, 1);
  assert.equal(snaps.toClientSnapshot(other).attendance[0].components.L.attended, 5, 'the same ERP account under another Google user stays its own');
  const odd = await snaps.getTermSnapshot(G1, A, { academicyear: '30', semesterid: '1' });
  assert.equal(odd?.term.semester, 'Odd Sem', 'an earlier term’s copy');
  checked.push('snapshots, per term and per Google user');
  return checked;
}
