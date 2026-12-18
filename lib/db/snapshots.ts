import { getDb } from './mongo';
import type { FullSyncData, SyncTerm } from '../erp/full-sync';
import type { SubjectAttendance } from '../math';
import type { CgpaRow, ClassRecord, FeeOrder, InternalRow, ResultRow, TimetableDay } from '../erp/parsers';
import { termFromIds, type TermOptions } from '../terms';
import { cleanProgram, type ProgramInfo } from '../program';
import { withPersonalGpaDisplay } from '../gpa-display';

/**
 * One synced term for one ERP account. Older documents may still carry a
 * `creds` field from the Oct 2026 build; it is never read, never returned,
 * and removed on the next save.
 */
export interface SnapshotDoc {
  universityId: string;
  googleId?: string;
  term: SyncTerm;
  termKey: string;
  syncedAt: Date;
  attendance: SubjectAttendance[];
  timetable: TimetableDay[];
  internals: InternalRow[];
  results: ResultRow[];
  cgpaRows: CgpaRow[];
  cgpa: number | null;
  sgpaTerms: FullSyncData['sgpaTerms'];
  /** Every online fee order (Payments). */
  feeOrders: FeeOrder[];
  /** One record per conducted class (History). */
  classes: ClassRecord[];
  termOptions?: { years: { id: string; label: string }[]; semesters: { id: string; label: string }[] };
  /** Why a dataset is missing or old after the latest sync (e.g. the ERP's attendance register is down). */
  issues?: FullSyncData['issues'];
  /** When the attendance shown was last read from the ERP; null when it never was for this term. */
  attendanceSyncedAt?: Date | null;
  /** The trimester programme the term's courses belong to (lib/program.ts); null for anyone else. */
  program?: ProgramInfo | null;
  creds?: string;
}

/** What the browser receives. */
export interface ClientSnapshot {
  universityId: string;
  term: SyncTerm;
  syncedAt: string;
  attendance: SubjectAttendance[];
  timetable: TimetableDay[];
  internals: InternalRow[];
  results: ResultRow[];
  cgpaRows: CgpaRow[];
  cgpa: number | null;
  sgpaTerms: FullSyncData['sgpaTerms'];
  displayCgpa?: number;
  sgpaDisplayOverride?: number;
  /** Every online fee order (Payments). */
  feeOrders: FeeOrder[];
  /** One record per conducted class (History). */
  classes: ClassRecord[];
  /** The ERP's academic years and semesters, for choosing another term. */
  termOptions: TermOptions | null;
  /** Why a dataset is missing or old after the latest sync. */
  issues: FullSyncData['issues'];
  /** When the attendance shown was last read from the ERP (null: never, for this term). */
  attendanceSyncedAt: string | null;
  /** The trimester programme of the term's courses, from KL's batch sites; null when the student isn't in one. */
  program: ProgramInfo | null;
}

export function termKey(term: { academicyear?: string; semesterid?: string; semester?: string }): string {
  return [term.academicyear ?? '', term.semesterid ?? '', term.semester ?? ''].join('::');
}

/**
 * Two terms are the same term when the ERP's year and semester ids are: the semester's
 * label ("Odd Sem", "Odd Semester") is only how the ERP words it that day.
 */
function sameIds(a: { academicyear?: string; semesterid?: string } | null | undefined, b: { academicyear?: string; semesterid?: string }): boolean {
  return Boolean(a && a.academicyear === b.academicyear && a.semesterid === b.semesterid);
}

let indexed = false;
const snapshots = async () => {
  const col = (await getDb()).collection<SnapshotDoc>('snapshots');
  if (!indexed) {
    indexed = true;
    // "Latest snapshot of this account" is the app's hottest query; never let it scan.
    // Fire and forget: creating an existing index is a no-op, and a failure only costs speed.
    col.createIndex({ googleId: 1, universityId: 1, syncedAt: -1 }).catch(() => {
      indexed = false;
    });
  }
  return col;
};

export function toClientSnapshot(doc: Omit<SnapshotDoc, 'creds'>): ClientSnapshot {
  const options = doc.termOptions ?? null;
  // Older snapshots stored only the ERP's internal year id ("30"); add its label.
  const term = doc.term.yearLabel || !options ? doc.term : { ...termFromIds(doc.term, options), semester: doc.term.semester || termFromIds(doc.term, options).semester };
  return withPersonalGpaDisplay({
    universityId: doc.universityId,
    term,
    syncedAt: new Date(doc.syncedAt).toISOString(),
    attendance: doc.attendance ?? [],
    timetable: doc.timetable ?? [],
    internals: doc.internals ?? [],
    results: doc.results ?? [],
    cgpaRows: doc.cgpaRows ?? [],
    cgpa: doc.cgpa ?? null,
    sgpaTerms: doc.sgpaTerms ?? [],
    feeOrders: doc.feeOrders ?? [],
    classes: doc.classes ?? [],
    termOptions: options,
    issues: doc.issues ?? {},
    attendanceSyncedAt:
      doc.attendanceSyncedAt !== undefined
        ? doc.attendanceSyncedAt && new Date(doc.attendanceSyncedAt).toISOString()
        : new Date(doc.syncedAt).toISOString(),
    program: cleanProgram(doc.program),
  });
}

/** Latest snapshot for one of a Google user's ERP accounts. */
export async function getLatestSnapshot(googleId: string, universityId: string): Promise<SnapshotDoc | null> {
  return (await snapshots())
    .find({ googleId, universityId }, { projection: { creds: 0 } })
    .sort({ syncedAt: -1 })
    .limit(1)
    .next();
}

/** The latest snapshot of one term (by its ERP ids) for an account, whatever its label said. */
export async function getTermSnapshot(googleId: string, universityId: string, term: { academicyear: string; semesterid: string }): Promise<SnapshotDoc | null> {
  return (await snapshots())
    .find({ googleId, universityId, 'term.academicyear': term.academicyear, 'term.semesterid': term.semesterid }, { projection: { creds: 0 } })
    .sort({ syncedAt: -1 })
    .limit(1)
    .next();
}

/**
 * Persist a sync. Datasets that failed this run keep the values from the last
 * snapshot of the same term (the latest one, or the term's own saved copy when
 * the sync is for another term), so a flaky ERP page never blanks out good data.
 */
export async function saveFullSnapshot(input: {
  universityId: string;
  googleId: string;
  data: FullSyncData;
  previous?: SnapshotDoc | null;
  termOptions?: SnapshotDoc['termOptions'];
  program?: ProgramInfo | null;
}): Promise<SnapshotDoc> {
  const { data, previous: latest } = input;
  // The term's own last copy: the latest snapshot when it is this term, else the one saved for it.
  const previous = sameIds(latest?.term, data.term) ? latest! : await getTermSnapshot(input.googleId, input.universityId, data.term);
  const sameTerm = !!previous;
  // CGPA and fee orders belong to the account, not the term: a failed read keeps the newest
  // good copy, whichever term's snapshot holds it, even when the term changed (a new
  // semester, or switching back to one visited before, whose own copy is older).
  const accountWide = (dataset: FullSyncData['failed'][number]) => dataset === 'cgpa' || dataset === 'fees';
  const newestFirst = [latest, previous]
    .filter((d): d is SnapshotDoc => d != null)
    .sort((a, b) => new Date(b.syncedAt).getTime() - new Date(a.syncedAt).getTime());
  /** The newest snapshot that holds this account-wide set (any copy, when none holds it). */
  const accountCopy = <K extends 'cgpaRows' | 'feeOrders'>(key: K): SnapshotDoc | null =>
    newestFirst.find((d) => Array.isArray(d[key]) && d[key].length > 0) ?? newestFirst[0] ?? null;
  const keep = <K extends keyof SnapshotDoc>(dataset: FullSyncData['failed'][number], key: K, fresh: SnapshotDoc[K]) => {
    const from = accountWide(dataset) ? accountCopy(dataset === 'cgpa' ? 'cgpaRows' : 'feeOrders') : previous;
    if (!data.failed.includes(dataset) || !from) return fresh;
    const old = from[key];
    // An empty old copy (nothing read before) never wins over what this sync did read.
    if (Array.isArray(old) && old.length === 0 && Array.isArray(fresh) && fresh.length > 0) return fresh;
    return old ?? fresh;
  };
  // Kept attendance is only as new as the sync that last read it.
  const attendanceSyncedAt = !data.failed.includes('attendance')
    ? new Date(data.syncedAt)
    : sameTerm
      ? previous!.attendanceSyncedAt !== undefined
        ? previous!.attendanceSyncedAt
        : new Date(previous!.syncedAt)
      : null;

  const cgpaRows = keep('cgpa', 'cgpaRows', data.cgpaRows);
  const doc: SnapshotDoc = {
    universityId: input.universityId,
    googleId: input.googleId,
    term: data.term,
    termKey: termKey(data.term),
    syncedAt: new Date(data.syncedAt),
    attendance: keep('attendance', 'attendance', data.attendance),
    timetable: keep('timetable', 'timetable', data.timetable),
    internals: keep('internals', 'internals', data.internals),
    results: keep('results', 'results', data.results),
    cgpaRows,
    // The CGPA and SGPAs come with the rows they were computed from.
    cgpa: cgpaRows === data.cgpaRows ? data.cgpa : (accountCopy('cgpaRows')?.cgpa ?? null),
    sgpaTerms: cgpaRows === data.cgpaRows ? data.sgpaTerms : (accountCopy('cgpaRows')?.sgpaTerms ?? []),
    feeOrders: keep('fees', 'feeOrders', data.feeOrders),
    classes: keep('registers', 'classes', data.classes),
    ...(input.termOptions ? { termOptions: input.termOptions } : {}),
    issues: data.issues ?? {},
    attendanceSyncedAt,
    program: input.program ?? null,
  };
  // Keyed by the Google user too: the same ERP account under two Google
  // accounts must never overwrite (or, on removal, delete) the other's data.
  // One document per term: the one saved for these ids (under whichever label it had), else a new one.
  await (await snapshots()).updateOne(
    previous && (previous as { _id?: unknown })._id != null
      ? { _id: (previous as { _id?: unknown })._id as never }
      : { googleId: doc.googleId, universityId: doc.universityId, termKey: doc.termKey },
    { $set: doc, $unset: { creds: '' } },
    { upsert: true },
  );
  return doc;
}

/** Remove every synced term of one account (used when the account is unlinked). */
export async function deleteSnapshots(googleId: string, universityId: string): Promise<number> {
  const res = await (await snapshots()).deleteMany({ googleId, universityId });
  return res.deletedCount;
}
