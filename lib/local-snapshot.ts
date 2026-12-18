/**
 * A no-Google sync's snapshot. The cloud builds one from a pull and keeps the previous
 * values of any dataset that failed (lib/db/snapshots.ts, saveFullSnapshot); a browser
 * signed in without Google does the same with its own copy. Pure: the server builds,
 * the browser keeps.
 */
import type { ClientSnapshot } from './db/snapshots';
import type { Dataset, FullSyncData } from './erp/full-sync';
import { termFromIds, type TermOptions } from './terms';
import type { ProgramInfo } from './program';

/** Carries the refreshed sealed ERP session back to the browser on every local answer. */
export const LOCAL_ERP_HEADER = 'X-Attenly-Erp';

/** A year and semester as the ERP's forms take them. */
export interface TermIds {
  academicyear: string;
  semesterid: string;
}

const TERM_ID = /^[A-Za-z0-9 _-]{1,32}$/;

/** `value` when it is a well-formed year and semester, else null. */
export function termIdsOf(value: unknown): TermIds | null {
  const t = value as { academicyear?: unknown; semesterid?: unknown } | null;
  if (!t || typeof t.academicyear !== 'string' || typeof t.semesterid !== 'string') return null;
  if (!TERM_ID.test(t.academicyear) || !TERM_ID.test(t.semesterid)) return null;
  return { academicyear: t.academicyear, semesterid: t.semesterid };
}

export function sameTerm(a: { academicyear?: string; semesterid?: string } | null | undefined, b: { academicyear?: string; semesterid?: string } | null | undefined): boolean {
  return Boolean(a && b && a.academicyear === b.academicyear && a.semesterid === b.semesterid);
}

/** What one pull from the ERP looks like to the browser, before anything older is kept. */
export function snapshotFromPull(universityId: string, data: FullSyncData, termOptions?: TermOptions | null, program?: ProgramInfo | null): ClientSnapshot {
  const options = termOptions ?? null;
  const term = data.term.yearLabel || !options ? data.term : { ...termFromIds(data.term, options), semester: data.term.semester || termFromIds(data.term, options).semester };
  return {
    universityId,
    term,
    syncedAt: data.syncedAt,
    attendance: data.attendance,
    timetable: data.timetable,
    internals: data.internals,
    results: data.results,
    cgpaRows: data.cgpaRows,
    cgpa: data.cgpa,
    sgpaTerms: data.sgpaTerms,
    feeOrders: data.feeOrders,
    classes: data.classes,
    termOptions: options,
    issues: data.issues ?? {},
    attendanceSyncedAt: data.failed.includes('attendance') ? null : data.syncedAt,
    program: program ?? null,
  };
}

/**
 * The new snapshot, with every dataset that failed this pull carried over from the
 * previous one when both are the same term, so a flaky ERP page never blanks good data.
 */
export function keepFailed(previous: ClientSnapshot | null, next: ClientSnapshot, failed: readonly Dataset[]): ClientSnapshot {
  if (!previous || previous.universityId !== next.universityId) return next;
  const kept = (d: Dataset) => failed.includes(d);
  if (!sameTerm(previous.term, next.term)) {
    // CGPA and fee orders belong to the account, not the term: keep them across a term change.
    return {
      ...next,
      cgpaRows: kept('cgpa') ? previous.cgpaRows : next.cgpaRows,
      cgpa: kept('cgpa') ? previous.cgpa : next.cgpa,
      sgpaTerms: kept('cgpa') ? previous.sgpaTerms : next.sgpaTerms,
      feeOrders: kept('fees') ? previous.feeOrders : next.feeOrders,
      termOptions: next.termOptions ?? previous.termOptions,
    };
  }
  return {
    ...next,
    attendance: kept('attendance') ? previous.attendance : next.attendance,
    // Kept attendance is only as new as the sync that last read it.
    attendanceSyncedAt: kept('attendance') ? previous.attendanceSyncedAt : next.attendanceSyncedAt,
    timetable: kept('timetable') ? previous.timetable : next.timetable,
    internals: kept('internals') ? previous.internals : next.internals,
    results: kept('results') ? previous.results : next.results,
    cgpaRows: kept('cgpa') ? previous.cgpaRows : next.cgpaRows,
    cgpa: kept('cgpa') ? previous.cgpa : next.cgpa,
    sgpaTerms: kept('cgpa') ? previous.sgpaTerms : next.sgpaTerms,
    feeOrders: kept('fees') ? previous.feeOrders : next.feeOrders,
    // An empty History from before never wins over the registers this pull did read.
    classes: kept('registers') && (previous.classes.length > 0 || next.classes.length === 0) ? previous.classes : next.classes,
    termOptions: next.termOptions ?? previous.termOptions,
    // The programme is read from the attendance's course codes: with attendance kept from
    // before, this pull couldn't tell, so the one found with that attendance stays.
    program: kept('attendance') && !next.program ? (previous.program ?? null) : betterProgram(next.program, previous.program),
  };
}

/**
 * The programme to keep for the same term: this sync's, unless it knows less (the batch's
 * site couldn't be read this time) than the last one did for the same batch.
 */
export function betterProgram(next: ProgramInfo | null | undefined, previous: ProgramInfo | null | undefined): ProgramInfo | null {
  if (next && !next.term && previous?.term && previous.batch === next.batch) return previous;
  return next ?? null;
}

/**
 * Whether `incoming` is older than the copy already shown or stored for the same account and
 * term: an answer that left before a newer one landed (two tabs, a load racing a sync). It
 * then replaces nothing. Another account or another term is never "older": it is a switch.
 */
export function olderSnapshot(
  incoming: Pick<ClientSnapshot, 'universityId' | 'term' | 'syncedAt'> | null | undefined,
  current: Pick<ClientSnapshot, 'universityId' | 'term' | 'syncedAt'> | null | undefined,
): boolean {
  if (!incoming || !current || incoming.universityId !== current.universityId || !sameTerm(incoming.term, current.term)) return false;
  const a = Date.parse(incoming.syncedAt);
  const b = Date.parse(current.syncedAt);
  return Number.isFinite(a) && Number.isFinite(b) && a < b;
}
