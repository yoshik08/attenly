/**
 * Characterization of how a sync's snapshot is merged with the one before it, for both
 * kinds of sign-in, without a database server:
 *  - the cloud (lib/db/snapshots.ts saveFullSnapshot), run against a small in-memory
 *    stand-in for the `snapshots` collection,
 *  - signing in without Google (lib/local-snapshot.ts keepFailed and snapshotFromPull),
 *  - what the browser is handed from a stored document (toClientSnapshot), old ones included,
 *  - when a snapshot counts as fresh, when two terms are the same term, and when a pull
 *    got nothing usable at all.
 *   npm test
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FullSyncData } from '../lib/erp/full-sync';
import type { SubjectAttendance } from '../lib/math';
import type { ClassRecord, CgpaRow, FeeOrder, TimetableDay } from '../lib/erp/parsers';
import type { ProgramInfo } from '../lib/program';
import * as snapshots from '../lib/db/snapshots';
import * as local from '../lib/local-snapshot';
import { labelledTerm, sameTermIds, termFromIds, termIdsOf } from '../lib/terms';
import { FRESH_MS, freshAt } from '../lib/freshness';
import { MANUAL_SLOW_MESSAGE, nothingUsable } from '../lib/sync-codes';

/* ------------------------------------------------------------------ */
/* An in-memory `snapshots` collection: only what lib/db/snapshots.ts calls */
/* ------------------------------------------------------------------ */

type Doc = Record<string, unknown> & { _id?: number };
let docs: Doc[] = [];
let nextId = 1;

const at = (doc: Doc, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v == null ? v : (v as Record<string, unknown>)[k]), doc);
const matches = (doc: Doc, filter: Record<string, unknown>) => Object.entries(filter).every(([k, v]) => at(doc, k) === v);
const copy = <T>(v: T): T => structuredClone(v);

const collection = {
  createIndex: async () => 'ok',
  find(filter: Record<string, unknown>, opts?: { projection?: Record<string, 0> }) {
    let rows = docs.filter((d) => matches(d, filter));
    return {
      sort(spec: Record<string, 1 | -1>) {
        const [[key, dir]] = Object.entries(spec);
        rows = [...rows].sort((a, b) => dir * (new Date(at(a, key) as Date).getTime() - new Date(at(b, key) as Date).getTime()));
        return this;
      },
      limit(n: number) {
        rows = rows.slice(0, n);
        return this;
      },
      async next() {
        const d = rows[0];
        if (!d) return null;
        const out = copy(d);
        for (const k of Object.keys(opts?.projection ?? {})) delete out[k];
        return out;
      },
    };
  },
  async updateOne(filter: Record<string, unknown>, update: { $set: Doc; $unset?: Record<string, ''> }, opts?: { upsert?: boolean }) {
    let d = docs.find((x) => matches(x, filter));
    if (!d) {
      if (!opts?.upsert) return { matchedCount: 0 };
      d = { _id: nextId++ };
      docs.push(d);
    }
    Object.assign(d, copy(update.$set));
    for (const k of Object.keys(update.$unset ?? {})) delete d[k];
    return { matchedCount: 1 };
  },
  async deleteMany(filter: Record<string, unknown>) {
    const before = docs.length;
    docs = docs.filter((d) => !matches(d, filter));
    return { deletedCount: before - docs.length };
  },
};

// lib/db/mongo.ts connects lazily and caches the client on globalThis: hand it this one.
process.env.MONGODB_URI = 'mongodb://in-memory.invalid';
(globalThis as { __attenlyMongo?: unknown }).__attenlyMongo = Promise.resolve({ db: () => ({ collection: () => collection }) });
delete process.env.ATTENLY_SGPA_OVERRIDE_ACCOUNT;

beforeEach(() => {
  docs = [];
  nextId = 1;
});

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const G = 'google-1';
const U = '2500000001';
const EVEN = { academicyear: '30', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' };
const ODD = { academicyear: '30', semesterid: '1', semester: 'Odd Sem', yearLabel: '2026-2027' };
const OPTIONS = {
  years: [{ id: '30', label: '2026-2027' }],
  semesters: [
    { id: '1', label: 'Odd Sem' },
    { id: '2', label: 'Even Sem' },
  ],
};

const course = (code: string, attended: number): SubjectAttendance => ({
  code,
  title: code,
  components: { L: { conducted: 10, attended }, T: { conducted: 0, attended: 0 }, P: { conducted: 0, attended: 0 }, S: { conducted: 0, attended: 0 } },
});
const day = (code: string): TimetableDay => ({
  day: 'Mon',
  periods: [{ period: '1', start: '09:00', end: '09:50', subjectCode: code, subjectTitle: code, room: 'R1', faculty: 'F', type: 'L' }],
});
const grade = (code: string): CgpaRow => ({
  courseCode: code,
  courseName: code,
  grade: 'A',
  gradePoint: 9,
  credits: 4,
  status: 'Pass',
  academicYear: '2025-2026',
  semester: 'Odd Sem',
});
const fee = (orderNo: string) =>
  ({
    orderNo,
    academicYear: '2026-2027',
    semester: 'Odd Sem',
    head: 'Tuition',
    subHead: '',
    gateway: 'X',
    currency: 'INR',
    amount: 100,
  }) as unknown as FeeOrder;
const rec = (date: string): ClassRecord => ({ date, code: 'A', period: '1', component: 'L', present: true });
const PROGRAM: ProgramInfo = { batch: '25', mode: 'pbl', branch: 'CSE', term: 'T05', trimester: 5, weeks: 12, source: null } as ProgramInfo;

function pull(over: Partial<FullSyncData> & { syncedAt: string }): FullSyncData {
  return {
    term: EVEN,
    attendance: [course('A', 8)],
    timetable: [day('A')],
    internals: [],
    results: [],
    cgpaRows: [grade('X')],
    cgpa: 9,
    sgpaTerms: [{ key: 'k', academicYear: '2025-2026', semester: 'Odd Sem', sgpa: 9, credits: 4 }],
    feeOrders: [fee('F1')],
    classes: [rec('2026-12-01')],
    failed: [],
    issues: {},
    ...over,
  };
}

const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-01T10:10:00.000Z';
const T3 = '2026-12-01T10:20:00.000Z';

async function save(data: FullSyncData, google = G, uid = U, program?: ProgramInfo | null) {
  const previous = await snapshots.getLatestSnapshot(google, uid);
  return snapshots.saveFullSnapshot({ universityId: uid, googleId: google, data, previous, termOptions: OPTIONS, program });
}

/* ------------------------------------------------------------------ */
/* Cloud: saveFullSnapshot                                             */
/* ------------------------------------------------------------------ */

test('cloud: a first sync stores what it read, dated by the sync, one document per term', async () => {
  const doc = await save(pull({ syncedAt: T1 }));
  assert.equal(docs.length, 1);
  assert.equal(doc.termKey, '30::2::Even Sem');
  assert.equal(snapshots.termKey(EVEN), '30::2::Even Sem');
  assert.deepEqual(doc.attendance, [course('A', 8)]);
  assert.deepEqual(doc.attendanceSyncedAt, new Date(T1));
  assert.deepEqual(doc.syncedAt, new Date(T1));
  assert.equal(doc.program, null);
  assert.deepEqual(doc.termOptions, OPTIONS);
  assert.deepEqual(doc.issues, {});
  assert.equal(docs[0].googleId, G);
});

test('cloud: a failed dataset keeps the same term’s last copy; kept attendance stays dated to its read', async () => {
  await save(pull({ syncedAt: T1 }));
  const doc = await save(pull({ syncedAt: T2, attendance: [], timetable: [], failed: ['attendance', 'timetable'], issues: { attendance: 'down' } }));
  assert.equal(docs.length, 1, 'the term’s document is updated, not duplicated');
  assert.deepEqual(doc.attendance, [course('A', 8)]);
  assert.deepEqual(doc.timetable, [day('A')]);
  assert.deepEqual(doc.attendanceSyncedAt, new Date(T1));
  assert.deepEqual(doc.syncedAt, new Date(T2));
  assert.deepEqual(doc.issues, { attendance: 'down' });
  // A dataset that did not fail is taken as read, even when it came back empty.
  const again = await save(pull({ syncedAt: T3, feeOrders: [] }));
  assert.deepEqual(again.feeOrders, []);
  assert.deepEqual(again.attendanceSyncedAt, new Date(T3));
});

test('cloud: an old document without attendanceSyncedAt dates kept attendance by its own sync', async () => {
  await save(pull({ syncedAt: T1 }));
  delete docs[0].attendanceSyncedAt;
  const doc = await save(pull({ syncedAt: T2, attendance: [], failed: ['attendance'] }));
  assert.deepEqual(doc.attendanceSyncedAt, new Date(T1));
});

test('cloud: an empty old copy never wins over what a failed read did return', async () => {
  await save(pull({ syncedAt: T1, classes: [] }));
  const doc = await save(pull({ syncedAt: T2, classes: [rec('2026-12-02')], failed: ['registers'] }));
  assert.deepEqual(doc.classes, [rec('2026-12-02')]);
  const kept = await save(pull({ syncedAt: T3, classes: [], failed: ['registers'] }));
  assert.deepEqual(kept.classes, [rec('2026-12-02')]);
});

test('cloud: a term change starts term data clean, but CGPA and fee orders carry over a failed read', async () => {
  await save(pull({ syncedAt: T1 }));
  const doc = await save(
    pull({
      syncedAt: T2,
      term: ODD,
      attendance: [],
      timetable: [],
      cgpaRows: [],
      cgpa: null,
      sgpaTerms: [],
      feeOrders: [],
      failed: ['attendance', 'timetable', 'cgpa', 'fees'],
    }),
  );
  assert.equal(docs.length, 2, 'one document per term');
  assert.deepEqual(doc.attendance, []);
  assert.deepEqual(doc.timetable, []);
  assert.equal(doc.attendanceSyncedAt, null, 'never read for this term');
  assert.deepEqual(doc.cgpaRows, [grade('X')]);
  assert.equal(doc.cgpa, 9);
  assert.equal(doc.sgpaTerms.length, 1);
  assert.deepEqual(doc.feeOrders, [fee('F1')]);
});

test('cloud: switching back to a term reads that term’s own saved copy for what failed', async () => {
  await save(pull({ syncedAt: T1 }));
  await save(pull({ syncedAt: T2, term: ODD, attendance: [course('B', 3)] }));
  const doc = await save(pull({ syncedAt: T3, attendance: [], failed: ['attendance'] }));
  assert.equal(docs.length, 2);
  assert.deepEqual(doc.attendance, [course('A', 8)], 'Even Sem’s own copy, not the newer Odd Sem one');
  assert.deepEqual(doc.attendanceSyncedAt, new Date(T1));
});

test('cloud: the same ids under a new semester label update the term’s document', async () => {
  await save(pull({ syncedAt: T1 }));
  const doc = await save(pull({ syncedAt: T2, term: { ...EVEN, semester: 'Even Semester' }, attendance: [], failed: ['attendance'] }));
  assert.equal(docs.length, 1);
  assert.equal(docs[0].termKey, '30::2::Even Semester');
  assert.deepEqual(doc.attendance, [course('A', 8)]);
});

test('cloud: CGPA read this sync wins; a failed CGPA keeps rows, CGPA and SGPAs together', async () => {
  await save(pull({ syncedAt: T1 }));
  const fresh = await save(pull({ syncedAt: T2, cgpaRows: [grade('Y')], cgpa: 8 }));
  assert.equal(fresh.cgpa, 8);
  const kept = await save(pull({ syncedAt: T3, cgpaRows: [], cgpa: null, sgpaTerms: [], failed: ['cgpa'] }));
  assert.deepEqual(kept.cgpaRows, [grade('Y')]);
  assert.equal(kept.cgpa, 8);
  assert.equal(kept.sgpaTerms.length, 1);
});

test('cloud: a creds field an older build left on a snapshot is dropped on save and never read', async () => {
  await save(pull({ syncedAt: T1 }));
  docs[0].creds = 'plain';
  assert.equal('creds' in ((await snapshots.getLatestSnapshot(G, U)) as object), false);
  await save(pull({ syncedAt: T2 }));
  assert.equal('creds' in docs[0], false);
});

test('cloud: one ERP account under two Google users, and two accounts under one, never share a document', async () => {
  await save(pull({ syncedAt: T1 }));
  await save(pull({ syncedAt: T2, attendance: [], failed: ['attendance'] }), 'google-2');
  await save(pull({ syncedAt: T2, attendance: [course('Z', 1)] }), G, '2500000002');
  assert.equal(docs.length, 3);
  const other = await snapshots.getLatestSnapshot('google-2', U);
  assert.deepEqual(other!.attendance, [], 'nothing of the first user’s copy');
  assert.equal(other!.attendanceSyncedAt, null);
  assert.deepEqual((await snapshots.getLatestSnapshot(G, U))!.attendance, [course('A', 8)]);
  assert.equal(await snapshots.deleteSnapshots(G, U), 1);
  assert.equal(docs.length, 2);
});

test('cloud: the programme handed in is stored as is', async () => {
  const doc = await save(pull({ syncedAt: T1 }), G, U, PROGRAM);
  assert.deepEqual(doc.program, PROGRAM);
});

/* ------------------------------------------------------------------ */
/* What the browser is handed from a stored document                   */
/* ------------------------------------------------------------------ */

test('a stored document as the browser gets it, an old one with fields missing included', () => {
  const old = {
    universityId: U,
    term: { academicyear: '30', semesterid: '2', semester: '' },
    termKey: '30::2::',
    syncedAt: new Date(T1),
    termOptions: OPTIONS,
  } as unknown as snapshots.SnapshotDoc;
  const view = snapshots.toClientSnapshot(old);
  assert.deepEqual(view.term, { academicyear: '30', semesterid: '2', semester: 'Even Sem', yearLabel: '2026-2027' }, 'labels from the ERP’s lists');
  assert.equal(view.syncedAt, T1);
  assert.equal(view.attendanceSyncedAt, T1, 'no attendanceSyncedAt: as new as the sync');
  for (const k of ['attendance', 'timetable', 'internals', 'results', 'cgpaRows', 'sgpaTerms', 'feeOrders', 'classes'] as const)
    assert.deepEqual(view[k], [], k);
  assert.equal(view.cgpa, null);
  assert.deepEqual(view.issues, {});
  assert.equal(view.program, null);
  assert.equal('creds' in view, false);
  assert.equal(view.displayCgpa, undefined);

  const never = snapshots.toClientSnapshot({ ...old, attendanceSyncedAt: null, termOptions: undefined });
  assert.equal(never.attendanceSyncedAt, null);
  assert.equal(never.termOptions, null);
  assert.deepEqual(never.term, old.term, 'without lists the term is left as stored');

  const labelled = snapshots.toClientSnapshot({ ...old, term: { ...EVEN, semester: 'Even Semester' } });
  assert.equal(labelled.term.semester, 'Even Semester', 'a term with its year label is left as stored');

  const blankSem = snapshots.toClientSnapshot({ ...old, term: { academicyear: '30', semesterid: '9', semester: 'Summer' } });
  assert.deepEqual(
    blankSem.term,
    { academicyear: '30', semesterid: '9', semester: 'Summer', yearLabel: '2026-2027' },
    'its own label when the lists don’t have the semester',
  );
});

/* ------------------------------------------------------------------ */
/* Signing in without Google: the browser keeps the older copy          */
/* ------------------------------------------------------------------ */

test('local: a pull as the browser gets it', () => {
  const unlabelled = pull({ syncedAt: T1, term: { academicyear: '30', semesterid: '1', semester: '' } });
  const s = local.snapshotFromPull(U, unlabelled, OPTIONS, PROGRAM);
  assert.deepEqual(s.term, { ...ODD });
  assert.equal(s.attendanceSyncedAt, T1);
  assert.deepEqual(s.termOptions, OPTIONS);
  assert.deepEqual(s.program, PROGRAM);
  const failed = local.snapshotFromPull(U, { ...unlabelled, failed: ['attendance'], issues: undefined as never });
  assert.equal(failed.attendanceSyncedAt, null);
  assert.deepEqual(failed.issues, {});
  assert.equal(failed.termOptions, null);
  assert.equal(failed.program, null);
  assert.deepEqual(failed.term, unlabelled.term, 'no lists: the term as pulled');
});

test('local: failed datasets keep the same term’s copy; another account or no copy takes the pull', () => {
  const first = local.snapshotFromPull(U, pull({ syncedAt: T1 }), OPTIONS, PROGRAM);
  const next = local.snapshotFromPull(U, pull({ syncedAt: T2, attendance: [], timetable: [], internals: [], failed: ['attendance', 'timetable'] }), null, null);
  const kept = local.keepFailed(first, next, ['attendance', 'timetable']);
  assert.equal(kept.attendance, first.attendance);
  assert.equal(kept.attendanceSyncedAt, T1);
  assert.equal(kept.timetable, first.timetable);
  assert.equal(kept.syncedAt, T2);
  assert.deepEqual(kept.termOptions, OPTIONS, 'the lists fall back to the older copy');
  // P0-24 (integration): this pull couldn't read attendance, so it couldn't tell the programme;
  // the one found with the attendance kept from before stays with it. Before P0 this was null.
  assert.deepEqual(kept.program, PROGRAM, 'attendance kept from before keeps its programme');
  assert.equal(local.keepFailed(first, next, ['timetable']).program, null, 'a pull with no programme that read attendance has none');
  const partial = local.keepFailed(first, { ...next, program: { ...PROGRAM, term: null } }, []);
  assert.deepEqual(partial.program, PROGRAM, 'one that knows less for the same batch keeps the older one');
  assert.equal(local.keepFailed(null, next, ['attendance']), next);
  assert.equal(local.keepFailed({ ...first, universityId: '2500000002' }, next, ['attendance']), next, 'account switch: nothing carries over');
});

test('local: History keeps an older copy only when it had classes or the pull has none', () => {
  const first = local.snapshotFromPull(U, pull({ syncedAt: T1, classes: [] }));
  const next = local.snapshotFromPull(U, pull({ syncedAt: T2, classes: [rec('2026-12-02')] }));
  assert.deepEqual(local.keepFailed(first, next, ['registers']).classes, [rec('2026-12-02')]);
  const none = local.snapshotFromPull(U, pull({ syncedAt: T2, classes: [] }));
  assert.equal(local.keepFailed(first, none, ['registers']).classes, first.classes);
});

test('local: a semester switch keeps only CGPA and fee orders, and only when their read failed', () => {
  const first = local.snapshotFromPull(U, pull({ syncedAt: T1 }), OPTIONS, PROGRAM);
  const other = local.snapshotFromPull(
    U,
    pull({ syncedAt: T2, term: ODD, attendance: [], cgpaRows: [], cgpa: null, sgpaTerms: [], feeOrders: [] }),
    null,
    null,
  );
  const kept = local.keepFailed(first, other, ['attendance', 'cgpa', 'fees']);
  assert.deepEqual(kept.attendance, []);
  assert.equal(kept.cgpaRows, first.cgpaRows);
  assert.equal(kept.cgpa, 9);
  assert.equal(kept.sgpaTerms, first.sgpaTerms);
  assert.equal(kept.feeOrders, first.feeOrders);
  assert.deepEqual(kept.termOptions, OPTIONS);
  assert.equal(kept.program, null, 'the programme belongs to the term');
  assert.deepEqual(local.keepFailed(first, other, []).feeOrders, []);
});

test('local: a programme that knows less than the last one for the same batch keeps the last one', () => {
  const partial = { ...PROGRAM, term: null };
  assert.equal(local.betterProgram(partial, PROGRAM), PROGRAM);
  assert.equal(local.betterProgram(partial, { ...PROGRAM, batch: '26' }), partial);
  assert.equal(local.betterProgram(null, PROGRAM), null);
  assert.equal(local.betterProgram(undefined, undefined), null);
});

test('term ids from the browser are checked before use', () => {
  assert.deepEqual(local.termIdsOf({ academicyear: '30', semesterid: '2', extra: 1 }), { academicyear: '30', semesterid: '2' });
  assert.equal(local.termIdsOf({ academicyear: '30' }), null);
  assert.equal(local.termIdsOf({ academicyear: '30:1', semesterid: '2' }), null);
  assert.equal(local.termIdsOf(null), null);
  // The cloud's semester pick (/api/erp/accounts) is checked by the same rule.
  assert.equal(local.termIdsOf, termIdsOf);
  assert.deepEqual(termIdsOf({ academicyear: '2026-27', semesterid: 'Odd Sem' }), { academicyear: '2026-27', semesterid: 'Odd Sem' });
  for (const bad of [
    undefined,
    '',
    'x',
    0,
    [],
    { academicyear: '', semesterid: '1' },
    { academicyear: '30', semesterid: 2 },
    { academicyear: 'x'.repeat(33), semesterid: '1' },
  ]) {
    assert.equal(termIdsOf(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(termFromIds({ academicyear: '31', semesterid: '2' }, OPTIONS), { academicyear: '31', semesterid: '2', semester: 'Even Sem' });
});

test('two terms are the same term by their ids, whatever their labels say', () => {
  const relabelled = { ...EVEN, semester: 'Even Semester', yearLabel: undefined };
  assert.equal(sameTermIds(EVEN, relabelled), true);
  assert.equal(sameTermIds(EVEN, ODD), false);
  assert.equal(sameTermIds(EVEN, { ...EVEN, academicyear: '31' }), false);
  assert.equal(sameTermIds(null, EVEN), false);
  assert.equal(sameTermIds(EVEN, undefined), false);
  assert.deepEqual(labelledTerm({ academicyear: '30', semesterid: '1', semester: '' }, OPTIONS), ODD);
  assert.deepEqual(labelledTerm({ academicyear: '30', semesterid: '1', semester: 'Odd Semester' }, OPTIONS), { ...ODD, semester: 'Odd Semester' });
  const bare = { academicyear: '30', semesterid: '1', semester: '' };
  assert.equal(labelledTerm(bare, null), bare);
  assert.equal(labelledTerm(EVEN, OPTIONS), EVEN);
});

test('fresh: a snapshot counts from its sync, or from the older read of attendance it kept', () => {
  assert.equal(FRESH_MS, 180_000);
  const synced = Date.parse(T2);
  // As the server stores it (Dates) and as the browser gets it (strings), alike.
  assert.equal(freshAt({ syncedAt: new Date(T2) }), synced, 'stored before attendanceSyncedAt existed');
  assert.equal(freshAt({ syncedAt: T2, attendanceSyncedAt: T2 }), synced);
  assert.equal(freshAt({ syncedAt: new Date(T2), attendanceSyncedAt: new Date(T1) }), Date.parse(T1), 'kept attendance is as old as its read');
  assert.equal(freshAt({ syncedAt: T2, attendanceSyncedAt: T1 }), Date.parse(T1));
  assert.equal(freshAt({ syncedAt: T2, attendanceSyncedAt: null }), 0, 'never read for this term: never fresh');
  // What the browser is handed keeps the server's answer.
  const stored = { universityId: U, term: EVEN, termKey: '', syncedAt: new Date(T2), attendanceSyncedAt: new Date(T1) } as unknown as snapshots.SnapshotDoc;
  assert.equal(freshAt(snapshots.toClientSnapshot(stored)), freshAt(stored));
  const old = { ...stored, attendanceSyncedAt: undefined };
  assert.equal(freshAt(snapshots.toClientSnapshot(old)), freshAt(old));
});

test('a pull got nothing usable only when attendance, timetable and CGPA all failed', () => {
  assert.equal(nothingUsable(['attendance', 'timetable', 'cgpa']), true);
  assert.equal(nothingUsable(['attendance', 'timetable', 'cgpa', 'fees', 'registers']), true);
  assert.equal(nothingUsable(['attendance', 'timetable', 'fees', 'registers', 'internals', 'results']), false, 'CGPA read: something to show');
  assert.equal(nothingUsable([]), false);
  assert.equal(MANUAL_SLOW_MESSAGE, 'The ERP is slow right now. Attenly kept the numbers it has. Force sync waits for it as long as it takes.');
});
