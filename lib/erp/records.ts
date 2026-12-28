/**
 * ERP data read on demand, one screen at a time: marks, mid-term papers, profile,
 * fees and circulars. None of it changes minute to minute, so it stays out of the
 * five-minute attendance sync; /api/erp/records fetches a set when a screen asks
 * and caches it (lib/db/records.ts), /api/local/records reads it for a browser
 * signed in without Google and keeps nothing.
 *
 * Everything here only reads: GET pages, and search forms posted back to their own
 * page with a year and semester. No database: the session comes from the caller.
 */
import { erpDocument, erpPage, erpSearch, erpStream, ErpRateLimited, fetchCgpaHtml, isSessionExpiredError, type AuthedSession } from './client';
import type { RecordSet } from '../record-sets';
import { personName } from '../faculty';
import { creditsReader } from '../klef';
import { staffPhotos } from '../staff-photos';
import {
  circularDocumentHref,
  feeLedgerHref,
  parseBusSeats,
  parseCgpaSummary,
  parseCirculars,
  parseComponentMarks,
  parseCounselling,
  parseCourseClasses,
  paperScanHref,
  parseDues,
  parseFeeLedger,
  parseFormTerms,
  parseGradeDetail,
  parseGradeRefs,
  parseHandout,
  parseHandoutList,
  parseInternalLinks,
  parsePaperList,
  parsePaperQuestions,
  parseProfile,
  parseSeating,
  type BusSeat,
  type CgpaSummary,
  type Circular,
  type CounsellingNote,
  type CourseClass,
  type DueLine,
  type ExamSeat,
  type FormTerm,
  type GradeDetail,
  type Handout,
  type InternalCourse,
  type LedgerRow,
  type Paper,
  type Profile,
} from './records-parse';

const ROUTES = {
  internals: 'studentinfo/studentendexamresult/getstudentinternalmarks',
  seating: 'examsection/exam-invigilator-student-room-allotment-info/stud_my_seating_plan',
  papers: 'studentinfo/studentendexamresult/view_my_answer_scripts',
  profile: 'studentinfo/studentprofileinfo/viewprofileindi',
  bus: 'transport/transport-bus-occupancy-info/student-bus-seat-info',
  counselling: 'studentinfo/studentcouncellingdairy/counselling_diary_stuview',
  dues: 'nodues/noduesstudentdocumentsinfo/my_dues_fines_student',
  circulars: 'registraroffice/registrarofficecircularsvisibilitylistinfo/tab_index_personal',
  courses: 'studentinfo/studentcoursemappingmasterinfoview/tab_index_personal',
  handouts: 'studentinfo/studentcoursemappingmasterinfoview/getstudentcourseshandouts',
} as const;

export { RECORD_MAX_AGE, RECORD_SETS, TERMED_SETS, type RecordSet } from '../record-sets';

export interface MarksData {
  /** The year × semester pairs the ERP offers this student, newest first. */
  terms: FormTerm[];
  term: FormTerm | null;
  courses: InternalCourse[];
  seating: ExamSeat[];
  /**
   * Each course's credits from its batch's programme site (lib/klef.ts), by course code: Estimate
   * CGPA's fallback for a course with no handout on the ERP. Only the codes a site lists.
   */
  credits?: Record<string, number>;
}
export interface PapersData {
  papers: Paper[];
}
export interface ProfileData {
  profile: Profile;
  bus: BusSeat[];
  counselling: CounsellingNote[];
}
export interface FeesData {
  ledger: LedgerRow[];
  dues: DueLine[];
}
export interface CircularsData {
  circulars: Circular[];
  total: number | null;
}
export interface CoursesData {
  /** Every class the student was mapped to: course × L/T/P/S, with section and faculty. */
  classes: CourseClass[];
  /** Each course's credits from its batch's programme site (lib/klef.ts), by course code. Only the codes a site lists; missing on older copies. */
  credits?: Record<string, number>;
  /** KL's own staff photos (lib/staff-photos.ts), by teacher as personName writes them. Only sure matches; missing on older copies. */
  photos?: Record<string, string>;
}
export interface HandoutsData {
  terms: FormTerm[];
  term: FormTerm | null;
  /** Each course's credits and evaluation plan (component weightages out of 100). */
  handouts: Handout[];
}
export interface GradesData {
  /** The totals My CGPA prints above its list, as printed. */
  summary: CgpaSummary | null;
  /** Each graded course's View page: internal, external and total marks, and every field the ERP shows. */
  courses: GradeDetail[];
}
export interface RecordData {
  marks: MarksData;
  papers: PapersData;
  profile: ProfileData;
  fees: FeesData;
  circulars: CircularsData;
  courses: CoursesData;
  handouts: HandoutsData;
  grades: GradesData;
}

/** Runs `fn` over `items`, at most `n` at a time, keeping order. */
async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

const sameTerm = (t: FormTerm, ay?: string, sem?: string) => Boolean(ay && sem && t.academicyear === ay && t.semesterid === sem);

/** The term asked for when the form offers it, else the newest regular semester. */
const pickTerm = (terms: FormTerm[], want: { ay?: string; sem?: string }) =>
  terms.find((t) => sameTerm(t, want.ay, want.sem)) ?? terms.find((t) => !/term\s*3|summer/i.test(t.semester)) ?? terms[0] ?? null;

async function readMarks(session: AuthedSession, want: { ay?: string; sem?: string }): Promise<MarksData> {
  // Exam seating is a page of its own: when it fails, the marks still show (without seats).
  const seatingRead = erpPage(session, ROUTES.seating).catch((e: unknown) => {
    if (isSessionExpiredError(e) || e instanceof ErpRateLimited) throw e;
    console.warn('[records] seating page failed:', e instanceof Error ? e.message : e);
    return null;
  });
  const [form, seatingPage] = await Promise.all([erpPage(session, ROUTES.internals), seatingRead]);
  const terms = parseFormTerms(form.html);
  const term = pickTerm(terms, want);
  const seating = seatingPage ? parseSeating(seatingPage.html) : [];
  if (!term) return { terms, term: null, courses: [], seating };
  const list = await erpSearch(
    session,
    ROUTES.internals,
    { 'DynamicModel[academicyear]': term.academicyear, 'DynamicModel[semester]': term.semesterid, 'DynamicModel[semesterid]': term.semesterid },
    form.html,
  );
  const links = parseInternalLinks(list.html);
  const flat = links.flatMap((c, ci) => c.components.map((comp) => ({ ci, comp })));
  // Credits for the estimate, read alongside the marks; never in the way of them.
  const credits = creditsReader({ waitMs: 4_000 })(links.map((c) => c.code)).catch(() => ({}) as Record<string, number>);
  const marks = await pool(flat, 6, async ({ comp }) => parseComponentMarks((await erpPage(session, comp.href)).html, comp.name));
  const courses: InternalCourse[] = links.map((c) => ({ code: c.code, title: c.title, components: [] }));
  flat.forEach(({ ci, comp }, i) => {
    const m = marks[i];
    courses[ci].components.push(m ? { name: comp.name, marked: m.total != null || m.weighted != null, ...m } : { name: comp.name, marked: false });
  });
  return { terms, term, courses, seating, credits: await credits };
}

/** Courses › Handouts for a term: every course's handout, for its credits and evaluation plan. */
async function readHandouts(session: AuthedSession, want: { ay?: string; sem?: string }): Promise<HandoutsData> {
  const form = await erpPage(session, ROUTES.handouts);
  const terms = parseFormTerms(form.html);
  const term = pickTerm(terms, want);
  if (!term) return { terms, term: null, handouts: [] };
  const list = await erpSearch(
    session,
    ROUTES.handouts,
    { 'DynamicModel[academicyear]': term.academicyear, 'DynamicModel[semester]': term.semesterid },
    form.html,
  );
  const refs = parseHandoutList(list.html);
  // A handout that fails to load still leaves its course listed, without a plan.
  const handouts = await pool(refs, 4, async (ref) => {
    try {
      const h = parseHandout((await erpPage(session, ref.href)).html);
      return { ...h, code: h.code || ref.code, title: h.title || ref.title };
    } catch (e) {
      if (isSessionExpiredError(e) || e instanceof ErpRateLimited) throw e;
      return { code: ref.code, title: ref.title, credits: null, ltps: '', components: [] };
    }
  });
  return { terms, term, handouts };
}

async function readPapers(session: AuthedSession): Promise<PapersData> {
  const refs = parsePaperList((await erpPage(session, ROUTES.papers)).html);
  const papers = await pool(refs, 6, async ({ href, ...ref }) => {
    const html = href ? (await erpPage(session, href)).html : '';
    const questions = parsePaperQuestions(html);
    // Only the ERP's real per-question marks are shown; no reconstructed paper total.
    return { ...ref, questions, hasScan: Boolean(paperScanHref(html)) };
  });
  return { papers };
}

async function readProfile(session: AuthedSession): Promise<ProfileData> {
  const [profile, bus, counselling] = await Promise.all([
    erpPage(session, ROUTES.profile),
    erpPage(session, ROUTES.bus),
    erpPage(session, ROUTES.counselling),
  ]);
  return { profile: parseProfile(profile.html), bus: parseBusSeats(bus.html), counselling: parseCounselling(counselling.html) };
}

async function readFees(session: AuthedSession): Promise<FeesData> {
  // The ledger's link carries a per-student id; every page's menu has it.
  const dues = await erpPage(session, ROUTES.dues);
  const href = feeLedgerHref(dues.html);
  if (!href) return { ledger: [], dues: parseDues(dues.html) };
  const ledger = await erpPage(session, href);
  // The ledger page may leave out the dues summary: then the dues page's own stand.
  const ledgerDues = parseDues(ledger.html);
  return { ledger: parseFeeLedger(ledger.html), dues: ledgerDues.length > 0 ? ledgerDues : parseDues(dues.html) };
}

/** The Courses tab, every page of it (the ERP serves at most 50 rows a page). */
async function readCourses(session: AuthedSession): Promise<CoursesData> {
  const route = `/index.php?r=${encodeURIComponent(ROUTES.courses)}&per-page=50`;
  const first = parseCourseClasses((await erpPage(session, route)).html);
  // Page size from what the ERP actually served (it caps per-page; 50 today).
  const per = first.classes.length || 50;
  const pages = Math.min(10, Math.ceil((first.total ?? per) / per));
  const rest = await pool(
    Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2),
    4,
    async (n) => parseCourseClasses((await erpPage(session, `${route}&page=${n}`)).html).classes,
  );
  const classes = [...first.classes, ...rest.flat()];
  // Extras for the cards on Attendance: neither may hold up the classes for long, or fail them.
  const [credits, photos] = await Promise.all([
    creditsReader({ waitMs: 4_000 })(classes.map((c) => c.code)).catch(() => ({}) as Record<string, number>),
    staffPhotos(classes.map((c) => personName(c.faculty)).filter(Boolean), { waitMs: 8_000 }),
  ]);
  return { classes, credits, photos };
}

/** My CGPA: its totals, and the marks behind every grade (one View page per course, a few at a time). */
async function readGrades(session: AuthedSession): Promise<GradesData> {
  const { html } = await fetchCgpaHtml(session);
  const refs = parseGradeRefs(html);
  const details = await pool(refs, 4, async (ref) => {
    try {
      const d = parseGradeDetail((await erpPage(session, ref.href)).html);
      // The row's own year and semester when the page leaves them out.
      return d ? { ...d, academicYear: d.academicYear || ref.academicYear, semester: d.semester || ref.semester } : null;
    } catch (e) {
      if (isSessionExpiredError(e) || e instanceof ErpRateLimited) throw e;
      return null;
    }
  });
  return { summary: parseCgpaSummary(html), courses: details.filter((d): d is GradeDetail => d != null) };
}

async function readCirculars(session: AuthedSession): Promise<CircularsData> {
  return parseCirculars((await erpPage(session, ROUTES.circulars)).html);
}

export async function readRecord<S extends RecordSet>(
  session: AuthedSession,
  set: S,
  opts: { ay?: string; sem?: string } = {},
): Promise<RecordData[S]> {
  switch (set) {
    case 'marks':
      return (await readMarks(session, opts)) as RecordData[S];
    case 'papers':
      return (await readPapers(session)) as RecordData[S];
    case 'profile':
      return (await readProfile(session)) as RecordData[S];
    case 'fees':
      return (await readFees(session)) as RecordData[S];
    case 'courses':
      return (await readCourses(session)) as RecordData[S];
    case 'handouts':
      return (await readHandouts(session, opts)) as RecordData[S];
    case 'grades':
      return (await readGrades(session)) as RecordData[S];
    default:
      return (await readCirculars(session)) as RecordData[S];
  }
}

/** One circular's document, looked up by its id on the current list (the ERP's links change per load). */
export async function readCircularDocument(session: AuthedSession, id: string) {
  const href = circularDocumentHref((await erpPage(session, ROUTES.circulars)).html, id);
  if (!href) return null;
  return erpDocument(session, href);
}

export interface PaperKey {
  courseCode: string;
  exam: string;
  academicYear: string;
  semester: string;
}

/**
 * One booklet's scanned answer script, streamed. The ERP's links change on every load,
 * so the booklet is found again on a fresh list by course, exam and term.
 */
export async function readPaperScan(session: AuthedSession, key: PaperKey) {
  const refs = parsePaperList((await erpPage(session, ROUTES.papers)).html);
  const ref = refs.find(
    (r) => r.courseCode === key.courseCode && r.exam === key.exam && r.academicYear === key.academicYear && r.semester === key.semester,
  );
  if (!ref?.href) return null;
  const scan = paperScanHref((await erpPage(session, ref.href)).html);
  if (!scan) return null;
  return erpStream(session, scan);
}
