/**
 * P0 audit (fix/audit-p0): one or more tests per confirmed defect, for the pure parts.
 * Each test fails on main at f31492c and passes with the fix; see docs/quality/p0.md.
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyBunkPlan, planBunkDays, type BunkDayInput } from '../lib/bunk';
import {
  componentBudget,
  DEFAULT_TCBR,
  DEFAULT_WEIGHTS,
  emptyPlan,
  sandboxPct,
  type ComponentKey,
  type SandboxPlan,
  type SubjectAttendance,
} from '../lib/math';
import { agendaOf, markedOn, nextClassOf, recordedOn, runsOn, skipCall, slotKeyOf, summarize, type SummarySettings } from '../lib/insights';
import { cleanWidgetSettings, signWidget, verifyWidget } from '../lib/widget-token';
import { scriptableWidget, widgetCourses } from '../lib/scriptable';
import { awaitingResults, creditFailedCourses, gradeDetailLookup, groupBySemester, type GradeRow } from '../lib/gpa';
import { buildEstimates, handoutsForTerm, project, type CourseEstimate } from '../lib/estimate';
import { isGridAnswer, parseAttendance, parseFeeOrderPages, parseRegister, parseTimetable, type TimetableDay, type TimetablePeriod } from '../lib/erp/parsers';
import { termIsRunning } from '../lib/terms';
import { lastTeachingWeekday, teachingWeekdays, trimesterEnd } from '../lib/program';
import { calendarClasses, timetableIcs } from '../lib/ics';
import { keepFailed, olderSnapshot, snapshotFromPull } from '../lib/local-snapshot';
import { saveWatch, serialSaves, type SaveAnswer } from '../lib/serial-saves';
import { orderStatus, paidOnline } from '../lib/fee-orders';
import type { ClientSnapshot } from '../lib/db/snapshots';
import type { FullSyncData } from '../lib/erp/full-sync';
import type { ProgramInfo } from '../lib/program';

/* ------------------------------------------------------------------ */
/* Fixtures                                                             */
/* ------------------------------------------------------------------ */

const subj = (code: string, c: Partial<Record<ComponentKey, [number, number]>>): SubjectAttendance => ({
  code,
  title: code,
  components: {
    L: { conducted: c.L?.[0] ?? 0, attended: c.L?.[1] ?? 0 },
    T: { conducted: c.T?.[0] ?? 0, attended: c.T?.[1] ?? 0 },
    P: { conducted: c.P?.[0] ?? 0, attended: c.P?.[1] ?? 0 },
    S: { conducted: c.S?.[0] ?? 0, attended: c.S?.[1] ?? 0 },
  },
});
const settings = (over: Partial<SummarySettings> = {}): SummarySettings => ({ target: 85, weights: DEFAULT_WEIGHTS, tcbr: DEFAULT_TCBR, ...over });
const period = (p: Partial<TimetablePeriod> & { period: string; subjectCode: string }): TimetablePeriod => ({
  start: '',
  end: '',
  subjectTitle: p.subjectCode,
  room: 'R1',
  faculty: '',
  type: 'L',
  ...p,
});
const row = (r: Partial<GradeRow> & { courseCode: string; grade: string; credits: number }): GradeRow => ({
  courseName: r.courseCode,
  gradePoint: 0,
  academicYear: '2026-2027',
  semester: 'Odd Sem',
  ...r,
});

/* ------------------------------------------------------------------ */
/* P0-01 Applying a bunk plan keeps classes marked not taken           */
/* ------------------------------------------------------------------ */

test('P0-01: an applied bunk plan forecasts exactly the figures the planner promised, not-taken classes kept', () => {
  const subjects = [subj('A', { L: [20, 18] }), subj('B', { L: [20, 19] })];
  // Two classes a day, slots "A|1" and "B|2". On day 2 B's class isn't happening (marked not taken).
  const days = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
  const slots = ['A|1', 'B|2'];
  const byClass = { '2026-12-22': { 'B|2': 'off' as const } };
  const marks = { '2026-12-25': 'holiday' as const };
  const input: BunkDayInput[] = days.map((key) => ({
    key,
    periods: slots
      .filter((s) => (byClass as Record<string, Record<string, string>>)[key]?.[s] !== 'off')
      .map((s) => ({ code: s.split('|')[0], type: 'L' as const })),
  }));
  const plan = planBunkDays({ subjects, weights: DEFAULT_WEIGHTS, tcbrOf: () => undefined, target: 85, days: input });
  assert.ok(plan.skip.length > 0, 'the plan skips some days');

  const applied = applyBunkPlan({ marks, byClass, skip: plan.skip, slotsOf: () => slots });
  // Forecast's projection (app/forecast/page.tsx plans): an absent day misses every class, a
  // present day attends each class unless it is marked absent or not taken on its own.
  const projected: Record<string, SandboxPlan> = {};
  for (const key of days) {
    const day = applied.marks[key] as 'absent' | 'holiday' | undefined;
    if (day === 'holiday') continue;
    for (const s of slots) {
      const own = applied.byClass[key]?.[s] as 'absent' | 'off' | undefined;
      const mark = day === 'absent' ? 'absent' : (own ?? 'present');
      if (mark === 'off') continue;
      const code = s.split('|')[0];
      const p = (projected[code] ??= emptyPlan());
      if (mark === 'present') p.L.attend++;
      else p.L.skip++;
    }
  }
  for (const s of subjects) assert.equal(sandboxPct(s, DEFAULT_WEIGHTS, projected[s.code] ?? emptyPlan()), plan.final[s.code], s.code);
  assert.equal(applied.marks['2026-12-25'], 'holiday', 'holidays stay');
  assert.equal(applied.byClass['2026-12-22']?.['B|2'], 'off', 'the not-taken class stays not taken');
});

test('P0-01: a skipped day with a class not taken keeps it not taken and the rest absent', () => {
  const applied = applyBunkPlan({
    marks: {},
    byClass: { d1: { 'A|1': 'off', 'B|2': 'absent' }, d2: { 'A|1': 'absent' } },
    skip: ['d1'],
    slotsOf: () => ['A|1', 'B|2', 'C|3'],
  });
  assert.deepEqual(applied.byClass.d1, { 'A|1': 'off', 'B|2': 'absent', 'C|3': 'absent' });
  assert.equal(applied.marks.d1, undefined);
  assert.equal(applied.byClass.d2, undefined, 'a class marked absent on its own is planned afresh');
});

/* ------------------------------------------------------------------ */
/* P0-02 The widget honours Exact percentages                           */
/* ------------------------------------------------------------------ */

test('P0-02: 16 of 19 is 84.21 and not safe under Exact percentages, 85 and safe without', () => {
  const s = subj('X', { L: [19, 16] });
  const exactSettings = cleanWidgetSettings({ ...settings(), exactPct: true, pctDecimals: 2 });
  assert.equal(exactSettings.exactPct, true);
  const exact = widgetCourses([summarize(s, exactSettings)], exactSettings.pctDecimals);
  assert.equal(exact[0].p, 84.21);
  assert.equal(exact[0].c, '#ffb23e', 'condonation band, as the app shows it');
  const oneDecimal = cleanWidgetSettings({ ...settings(), pctDecimals: 1 });
  assert.equal(widgetCourses([summarize(s, oneDecimal)], oneDecimal.pctDecimals)[0].p, 84.2);

  const rounded = cleanWidgetSettings(settings());
  const plain = widgetCourses([summarize(s, rounded)], rounded.pctDecimals);
  assert.equal(plain[0].p, 85);
  assert.equal(plain[0].c, '#34d47a', 'the ERP figure is safe');
  // The script copied from Settings bakes in the same figure.
  assert.match(scriptableWidget([summarize(s, exactSettings)], 85, null, 'https://x', null, null, 2), /"p":84\.21/);
});

test('P0-02: a token signed before Exact percentages was carried still reads as the rounded figure', () => {
  process.env.NEXTAUTH_SECRET ??= 'widget-test-secret';
  // What main signed: cleanWidgetSettings dropped exactPct, so the token's settings never had it.
  const legacy = signWidget({
    g: 'g',
    u: 'u',
    s: { target: 85, courseTargets: {}, weights: DEFAULT_WEIGHTS, tcbr: { enabled: false, perCourse: {} } } as never,
  });
  const claims = verifyWidget(legacy);
  assert.ok(claims);
  assert.equal(claims.s.exactPct, false);
  assert.equal(claims.s.pctDecimals, 0);
  const fresh = verifyWidget(signWidget({ g: 'g', u: 'u', s: cleanWidgetSettings({ ...settings(), exactPct: true, pctDecimals: 1 }) }));
  assert.equal(fresh?.s.pctDecimals, 1);
  // An older one-switch setting meant two decimals, as the app migrates it.
  assert.equal(cleanWidgetSettings({ exactPct: true }).pctDecimals, 2);
});

/* ------------------------------------------------------------------ */
/* P0-03 / P0-06 Up next skips periods already on the register          */
/* ------------------------------------------------------------------ */

test('P0-03: a timed class the register already holds today is not up next', () => {
  const now = new Date(2026, 11, 21, 9, 55); // Monday 9:55
  const timetable: TimetableDay[] = [
    {
      day: 'Mon',
      periods: [
        period({ period: 'P2', subjectCode: 'A', start: '10:00', end: '10:50' }),
        period({ period: 'P3', subjectCode: 'B', start: '11:00', end: '11:50' }),
      ],
    },
  ];
  // Attendance for period 2 was taken before its printed start.
  const marked = markedOn([{ date: '2026-12-21', code: 'A', period: '2' }], now);
  const agenda = agendaOf(timetable, now, undefined, marked);
  assert.deepEqual(
    agenda?.periods.map((p) => p.subjectCode),
    ['B'],
  );
  assert.equal(nextClassOf('A', timetable, now, undefined, marked)?.inDays, 7, 'A is next seen next week');
});

test('P0-06: zero-padded register periods match the timetable’s', () => {
  assert.equal(slotKeyOf('A', '01'), slotKeyOf('A', 'P1'));
  assert.equal(slotKeyOf('A', '10'), 'A|10');
  assert.ok(recordedOn([{ date: '2026-12-21', code: 'A', period: '01' }], '2026-12-21').has(slotKeyOf('A', 'P1')));
  const now = new Date(2026, 11, 21, 8, 0);
  const timetable: TimetableDay[] = [{ day: 'Mon', periods: [period({ period: 'P1', subjectCode: 'A', start: '09:00', end: '09:50' })] }];
  const marked = markedOn([{ date: '2026-12-21', code: 'A', period: '01' }], now);
  assert.equal(agendaOf(timetable, now, undefined, marked)?.inDays, 7);
});

/* ------------------------------------------------------------------ */
/* P0-04 Sunday classes                                                 */
/* ------------------------------------------------------------------ */

test('P0-04: a timetable with Sunday classes teaches on Sunday', () => {
  const days = [
    { day: 'Mon', periods: [1] },
    { day: 'Sun', periods: [1] },
  ];
  assert.deepEqual(teachingWeekdays(days), [1, 7]);
  assert.equal(lastTeachingWeekday(days), 7);
  // A trimester week ends on its Sunday, not the Saturday before it.
  const program = { trimester: 4, weeks: 2 } as unknown as ProgramInfo;
  const end = trimesterEnd(program, ['2026-12-14'], '2026-12-15', { lastWeekday: 7, weekdays: [1, 7] });
  assert.equal(end?.day, '2026-12-27', 'the second teaching week’s Sunday');
  // Without Sunday classes nothing changes.
  assert.equal(
    lastTeachingWeekday([
      { day: 'Mon', periods: [1] },
      { day: 'Sat', periods: [1] },
    ]),
    6,
  );
});

/* ------------------------------------------------------------------ */
/* P0-05 A break splits consecutive periods                             */
/* ------------------------------------------------------------------ */

test('P0-05: consecutive period numbers across a lunch break are two classes', () => {
  const p4 = period({ period: 'P4', subjectCode: 'A', start: '11:30', end: '12:20' });
  const p5 = period({ period: 'P5', subjectCode: 'A', start: '1:20', end: '2:10' });
  const p6 = period({ period: 'P6', subjectCode: 'A', start: '2:10', end: '3:00' });
  assert.equal(runsOn(p4, p5), false);
  assert.equal(runsOn(p5, p6), true);
  const { classes } = calendarClasses([{ day: 'Mon', periods: [p4, p5, p6] }]);
  assert.deepEqual(
    classes.map((c) => [c.from, c.to]),
    [
      [4, 4],
      [5, 6],
    ],
  );
});

/* ------------------------------------------------------------------ */
/* P0-08 Summary verdict and skip calls agree                           */
/* ------------------------------------------------------------------ */

test('P0-08: a scheduled skilling class with no register entry yet counts in the verdict, as in the skip call', () => {
  const s = subj('X', { L: [40, 34] });
  const timetable: TimetableDay[] = [{ day: 'Mon', periods: [period({ period: 'P1', subjectCode: 'X', type: 'S' })] }];
  const sum = summarize(s, settings(), timetable);
  const call = skipCall(s, settings(), 'S');
  assert.equal(call.skippable, true, 'missing the first skilling session keeps 85');
  assert.equal(sum.verdict, '1 skilling session to spare.');
  // The card still shows no budget for a type with nothing recorded.
  assert.equal(sum.components.find((c) => c.k === 'S')?.budget, null);
});

/* ------------------------------------------------------------------ */
/* P0-09 Catch-up beyond the search cap is still a count                */
/* ------------------------------------------------------------------ */

test('P0-09: a finite catch-up past 999 classes is counted, not called out of reach', () => {
  const s = subj('X', { L: [200, 100] }); // 50%
  const b = componentBudget(s, DEFAULT_WEIGHTS, 99, 'L');
  // ceil(100·(100 + n) / (200 + n)) ≥ 99 needs 100(100+n) > 98(200+n): n > 4800.
  assert.equal(b?.needed, 4801);
  // Skilling weighs a quarter: (2100 + 25n) / (4100 + 25n) has to pass 94%, n > 1169.33.
  assert.equal(componentBudget(subj('X', { L: [40, 20], S: [4, 4] }), DEFAULT_WEIGHTS, 95, 'S')?.needed, 1170);
  // Exact 100 with a class missed really is out of reach.
  assert.equal(componentBudget(subj('X', { L: [10, 9] }), DEFAULT_WEIGHTS, 100, 'L', undefined, true)?.needed, Number.POSITIVE_INFINITY);
  // Small budgets are unchanged.
  assert.equal(componentBudget(subj('X', { L: [40, 30] }), DEFAULT_WEIGHTS, 85, 'L')?.needed, 23);
});

/* ------------------------------------------------------------------ */
/* P0-10 / P0-11 / P0-12 Estimate CGPA                                  */
/* ------------------------------------------------------------------ */

const estimate = (code: string, credits: number | null, secured: number, from?: string): CourseEstimate => ({
  code,
  title: code,
  credits,
  known: [{ name: 'All', weight: 100, weighted: secured }],
  unknown: [],
  secured,
  fromHandout: true,
  ...(from ? { from } : {}),
});
const TERM = { yearLabel: '2026-2027', semester: 'Odd Sem' };

test('P0-10: the term’s SGPA includes its announced grades', () => {
  const past = [row({ courseCode: 'DONE', grade: 'O', gradePoint: 10, credits: 3, academicYear: '2026 – 2027', semester: 'odd sem' })];
  const p = project([estimate('EST', 3, 55)], {}, {}, past, 75, TERM); // 55 → B, 6 points
  assert.equal(p.sgpa, 8);
  assert.equal(p.termCredits, 6);
  assert.equal(p.cgpa, 8);
});

test('P0-11: an earlier term’s pending course counts in the CGPA only', () => {
  const past = [row({ courseCode: 'OLD1', grade: 'A', gradePoint: 8, credits: 4, academicYear: '2025-2026', semester: 'Even Sem' })];
  const p = project([estimate('NOW', 3, 95), estimate('LATE', 2, 45, 'Even Sem 2025-2026')], {}, {}, past, 75, TERM);
  assert.equal(p.sgpa, 10, 'only this term’s course');
  assert.equal(p.termCredits, 3);
  // CGPA: 8×4 + 10×3 + 5×2 = 72 over 9.
  assert.equal(p.cgpa, 8);
});

test('P0-12: a retake without credits leaves the earlier failure counted', () => {
  const past = [
    row({ courseCode: 'PASS', grade: 'A', gradePoint: 8, credits: 4, academicYear: '2025-2026' }),
    row({ courseCode: 'RETAKE', grade: 'F', gradePoint: 0, credits: 4, academicYear: '2025-2026' }),
  ];
  const p = project([estimate('RETAKE', null, 95)], {}, {}, past, 75, TERM);
  assert.equal(p.cgpa, 4, 'the F still counts: 32 points over 8 credits');
  // With its credits known, the projection replaces the failure.
  assert.equal(project([estimate('RETAKE', 4, 95)], {}, {}, past, 75, TERM).cgpa, 9);
});

/* ------------------------------------------------------------------ */
/* P0-13 / P0-14 Undeclared grades                                      */
/* ------------------------------------------------------------------ */

test('P0-13: a withheld or incomplete grade is still awaited, not a result', () => {
  const rows = [
    row({ courseCode: 'A', grade: 'O', gradePoint: 10, credits: 3 }),
    row({ courseCode: 'B', grade: 'I', credits: 3 }),
    row({ courseCode: 'C', grade: 'Withheld', credits: 3 }),
  ];
  const { semesters } = groupBySemester(rows);
  const awaited = awaitingResults(semesters, [
    { academicYear: '2026-2027', semester: 'Odd Sem', code: 'B', title: 'B' },
    { academicYear: '2026-2027', semester: 'Odd Sem', code: 'C', title: 'C' },
  ]);
  assert.deepEqual(
    awaited.get(semesters[0].key)?.map((c) => c.code),
    ['B', 'C'],
  );
  assert.equal(semesters[0].gpa, 10, 'and it never counts in the SGPA');
});

test('P0-14: an undeclared retake doesn’t clear a failure when the ERP’s totals are missing', () => {
  const rows = [
    row({ courseCode: 'MATH', grade: 'A', gradePoint: 8, credits: 4, academicYear: '2025-2026' }),
    row({ courseCode: 'PHY', grade: 'F', gradePoint: 0, credits: 0, academicYear: '2025-2026' }),
    row({ courseCode: 'PHY', grade: 'Not Declared', gradePoint: 0, credits: 4 }),
  ];
  const fixed = creditFailedCourses(rows, null, { PHY: 4 });
  assert.equal(fixed[1].credits, 4, 'the F keeps its credits until the retake is declared');
  const passed = creditFailedCourses([...rows.slice(0, 2), row({ courseCode: 'PHY', grade: 'B', gradePoint: 6, credits: 4 })], null, { PHY: 4 });
  assert.equal(passed[1].credits, 0, 'a declared pass clears it, as before');
});

/* ------------------------------------------------------------------ */
/* P0-15 One semester however it is spelt                              */
/* ------------------------------------------------------------------ */

test('P0-15: equivalent year and semester labels are one GPA group; distinct ones stay apart', () => {
  const rows = [
    row({ courseCode: 'A', grade: 'O', gradePoint: 10, credits: 3, academicYear: '2026-2027', semester: 'Odd Sem' }),
    row({ courseCode: 'B', grade: 'B', gradePoint: 6, credits: 3, academicYear: '2026 – 2027', semester: 'odd  sem' }),
    row({ courseCode: 'C', grade: 'A', gradePoint: 8, credits: 3, academicYear: '2026‑27', semester: 'ODD SEMESTER' }),
    row({ courseCode: 'D', grade: 'A', gradePoint: 8, credits: 3, academicYear: '2026-2027', semester: 'Even Sem' }),
    row({ courseCode: 'E', grade: 'A', gradePoint: 8, credits: 3, academicYear: '2026-2027', semester: 'Term 1' }),
  ];
  const { semesters } = groupBySemester(rows);
  assert.equal(semesters.length, 3);
  const odd = semesters.find((s) => s.courses.length === 3)!;
  assert.equal(odd.gpa, 8);
  assert.equal(odd.key, '2026-2027::Odd Sem', 'keyed and labelled as first spelt');
});

/* ------------------------------------------------------------------ */
/* P0-16 Grade details by attempt                                       */
/* ------------------------------------------------------------------ */

test('P0-16: a course with two attempts never borrows the other attempt’s marks', () => {
  const rows = [
    row({ courseCode: 'CS101', grade: 'F', credits: 0, academicYear: '2025-2026' }),
    row({ courseCode: 'CS101', grade: 'B', gradePoint: 6, credits: 4, academicYear: '2026-2027' }),
  ];
  // Only the retake's page was read, its year labelled differently from the grade list.
  const details = [{ code: 'CS101', academicYear: '2026/27', semester: 'Odd Sem', total: 55 }];
  const of = gradeDetailLookup(rows, details);
  assert.equal(of(rows[0]), undefined);
  assert.equal(of(rows[1]), undefined, 'no exact match and two attempts: nothing guessed');
  // One attempt: the page is its own, whatever the label.
  const once = gradeDetailLookup([rows[1]], details);
  assert.equal(once(rows[1]), details[0]);
  // Spelt alike after normalising: found exactly.
  const exact = gradeDetailLookup(rows, [{ code: 'cs101', academicYear: '2026 – 27', semester: 'odd sem', total: 55 }]);
  assert.equal(exact(rows[1])?.total, 55);
  assert.equal(exact(rows[0]), undefined);
});

/* ------------------------------------------------------------------ */
/* P0-17 Handouts of another term                                       */
/* ------------------------------------------------------------------ */

test('P0-17: handouts read for another term are not combined with this term’s internals', () => {
  const term = { academicyear: '30', semesterid: '1' };
  const handouts = [{ code: 'A', title: 'A', credits: 4, ltps: '', components: [{ type: '', name: 'End Exam', weight: 60, max: 100 }] }];
  assert.deepEqual(handoutsForTerm(term, { term: { academicyear: '30', semesterid: '2' }, handouts }), []);
  assert.equal(handoutsForTerm(term, { term: { academicyear: '30', semesterid: '1' }, handouts }), handouts);
  assert.equal(handoutsForTerm(null, { term: { academicyear: '30', semesterid: '2' }, handouts }), handouts);
  const built = buildEstimates(
    [{ code: 'A', title: 'A', components: [{ name: 'Mid', marked: true, weight: 20, weighted: 15 }] }],
    handoutsForTerm(term, { term: { academicyear: '29', semesterid: '1' }, handouts }),
  );
  assert.equal(built[0].fromHandout, false);
  assert.equal(built[0].credits, null, 'another term’s credits are not taken');
});

/* ------------------------------------------------------------------ */
/* P0-18 Components that read alike                                    */
/* ------------------------------------------------------------------ */

test('P0-18: two components whose names normalise alike both count', () => {
  const built = buildEstimates(
    [
      {
        code: 'A',
        title: 'A',
        components: [
          { name: 'Skill Based Test', marked: true, weight: 5, weighted: 4 },
          { name: 'Skill-Based Test', marked: true, weight: 5, weighted: 3 },
          { name: 'End Exam', marked: false, weight: null, weighted: null },
        ],
      },
    ],
    [
      {
        code: 'A',
        title: 'A',
        credits: 3,
        ltps: '',
        components: [
          { type: '', name: 'Skill Based Test', weight: 5, max: 10 },
          { type: '', name: 'Skill Based Test', weight: 5, max: 10 },
          { type: '', name: 'End Exam', weight: 90, max: 100 },
        ],
      },
    ],
  );
  assert.equal(built[0].secured, 7);
  assert.deepEqual(
    built[0].unknown.map((u) => [u.key, u.weight]),
    [['endexam', 90]],
  );
});

/* ------------------------------------------------------------------ */
/* P0-19 Maintenance pages are failed reads                             */
/* ------------------------------------------------------------------ */

test('P0-19: a maintenance page is no grid answer; Yii’s empty grid is', () => {
  const maintenance = '<html><body><h1>The site is under maintenance. Please check back soon.</h1></body></html>';
  assert.equal(isGridAnswer(maintenance), false);
  assert.equal(isGridAnswer('<table class="table"><tbody><tr><td colspan="7"><div class="empty">No results found.</div></td></tr></tbody></table>'), true);
  assert.deepEqual(parseTimetable('<table class="table"><tbody><tr><td colspan="7"><div class="empty">No results found.</div></td></tr></tbody></table>'), []);
  assert.deepEqual(parseFeeOrderPages([maintenance]), [], 'the parser alone cannot tell; the sync checks isGridAnswer first');
});

/* ------------------------------------------------------------------ */
/* P0-22 Older answers never replace newer copies                       */
/* ------------------------------------------------------------------ */

const snap = (over: Partial<ClientSnapshot>): ClientSnapshot =>
  ({
    universityId: 'U1',
    term: { academicyear: '30', semesterid: '1', semester: 'Odd Sem', yearLabel: '2026-2027' },
    syncedAt: '2026-12-18T10:00:00.000Z',
    attendance: [],
    timetable: [],
    internals: [],
    results: [],
    cgpaRows: [],
    cgpa: null,
    sgpaTerms: [],
    feeOrders: [],
    classes: [],
    termOptions: null,
    issues: {},
    attendanceSyncedAt: '2026-12-18T10:00:00.000Z',
    program: null,
    ...over,
  }) as ClientSnapshot;

test('P0-22: an answer older than the shown copy of the same account and term is older', () => {
  const shown = snap({ syncedAt: '2026-12-18T10:05:00.000Z' });
  assert.equal(olderSnapshot(snap({}), shown), true);
  assert.equal(olderSnapshot(snap({ syncedAt: '2026-12-18T10:06:00.000Z' }), shown), false);
  assert.equal(olderSnapshot(snap({ universityId: 'U2' }), shown), false, 'another account is a switch');
  assert.equal(olderSnapshot(snap({ term: { academicyear: '30', semesterid: '2', semester: 'Even Sem' } }), shown), false, 'another term is a switch');
  assert.equal(olderSnapshot(snap({}), null), false);
});

/* ------------------------------------------------------------------ */
/* P0-24 A partial local sync keeps the programme                       */
/* ------------------------------------------------------------------ */

test('P0-24: attendance kept from before keeps the programme found with it', () => {
  const program = { batch: 'y25', trimester: 4, term: 'T04' } as unknown as ProgramInfo;
  const previous = snap({ attendance: [subj('25CS1101E', { L: [10, 9] })], program });
  const data = {
    term: previous.term,
    attendance: [],
    timetable: [],
    internals: [],
    results: [],
    cgpaRows: [],
    cgpa: null,
    sgpaTerms: [],
    feeOrders: [],
    classes: [],
    syncedAt: '2026-12-18T11:00:00.000Z',
    failed: ['attendance', 'registers'],
    issues: {},
  } as FullSyncData;
  // The server can't read the programme without attendance: it answers null.
  const next = keepFailed(previous, snapshotFromPull('U1', data, null, null), data.failed);
  assert.deepEqual(next.attendance, previous.attendance);
  assert.equal(next.program, program);
  // Attendance read this time: the programme found with it wins.
  const fresh = keepFailed(previous, snapshotFromPull('U1', { ...data, failed: [] }, null, null), []);
  assert.equal(fresh.program, null);
});

/* ------------------------------------------------------------------ */
/* P0-26 Overlapping preference saves                                   */
/* ------------------------------------------------------------------ */

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

test('P0-26: an earlier save failing never rolls back a newer one; saves go out in order', async () => {
  const save = serialSaves<string>();
  let shown = 'orig';
  const sent: string[] = [];
  const answers = new Map<string, ReturnType<typeof deferred<SaveAnswer<string>>>>();
  const io = {
    current: () => shown,
    show: (v: string) => (shown = v),
    send: (v: string) => {
      sent.push(v);
      const d = deferred<SaveAnswer<string>>();
      answers.set(v, d);
      return d.promise;
    },
  };
  const a = save('holidays', 'A', io);
  const b = save('holidays', 'B', io);
  assert.equal(shown, 'B');
  await Promise.resolve();
  assert.deepEqual(sent, ['A'], 'B waits for A');
  answers.get('A')!.resolve({ ok: false, error: 'offline' });
  await a;
  assert.equal(shown, 'B', 'A failing leaves the newer edit shown');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, ['A', 'B']);
  answers.get('B')!.resolve({ ok: true, saved: 'B' });
  await b;
  assert.equal(shown, 'B');
});

test('P0-26: the newest save failing goes back to the last value the server confirmed', async () => {
  const save = serialSaves<string>();
  let shown = 'orig';
  const queue: ((a: SaveAnswer<string>) => void)[] = [];
  const io = {
    current: () => shown,
    show: (v: string) => (shown = v),
    send: () => new Promise<SaveAnswer<string>>((r) => queue.push(r)),
  };
  const a = save('k', 'A', io);
  const b = save('k', 'B', io);
  await Promise.resolve();
  queue.shift()!({ ok: true, saved: 'A' });
  await a;
  assert.equal(shown, 'B', 'A’s answer doesn’t replace the newer B');
  await new Promise((r) => setTimeout(r, 0));
  queue.shift()!({ ok: false, error: 'nope' });
  await b;
  assert.equal(shown, 'A', 'back to A, which the server has; not to orig');
});

test('a read that was out while something was saved is made again, so its older answer never lands', async () => {
  const watch = saveWatch();
  let server = 'old';
  const reads: string[] = [];
  const out = deferred<void>();
  const read = watch.read(async () => {
    const answer = server;
    reads.push(answer);
    if (reads.length === 1) await out.promise;
    return answer;
  });
  // A change is saved while the first answer, put together before it, is on its way.
  await watch.save(async () => void (server = 'new'));
  out.resolve();
  assert.equal(await read, 'new');
  assert.deepEqual(reads, ['old', 'new']);
  assert.equal(await watch.read(async () => 'quiet'), 'quiet');
});

test('a read waits for the save that is still open, stops when a newer read took over, and gives up in the end', async () => {
  const watch = saveWatch();
  const saving = deferred<void>();
  let server = 'old';
  let n = 0;
  const save = watch.save(async () => {
    await saving.promise;
    server = 'new';
  });
  const get = async () => (n++, server);
  const read = watch.read(get);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(n, 1, 'asked once, then waits for the save');
  saving.resolve();
  await save;
  assert.equal(await read, 'new');
  // Nobody waits for it any more: not asked again.
  const again = deferred<void>();
  const open = watch.save(() => again.promise);
  n = 0;
  await watch.read(get, () => true);
  assert.equal(n, 1);
  again.resolve();
  await open;
  // Something saved during every single read (someone typing): the answer is taken in the end.
  n = 0;
  await watch.read(async () => {
    n++;
    await watch.save(async () => undefined);
  });
  assert.equal(n, 4);
});

/* ------------------------------------------------------------------ */
/* P0-29 / P0-30 Payments                                               */
/* ------------------------------------------------------------------ */

function feePage(rows: [string, string, number | string][], summary = '') {
  const tr = rows
    .map(
      ([no, status, amount], i) =>
        `<tr><td>${i + 1}</td><td>${no}</td><td>2026-2027</td><td>1</td><td>2</td><td>SEM FEE</td><td>TUITION</td><td>GW</td><td>INR</td><td>${amount}</td><td>2026-08-0${i + 1}</td><td>${status}</td><td>REF${i}</td><td>${status === 'success' ? `<a href="/index.php?r=feepayments%2Fstudentfeeorderdetailsinfo%2Ffee_receipt&amp;id=${no}">Receipt</a>` : ''}</td></tr>`,
    )
    .join('');
  return `${summary}<table><thead><tr><th>#</th><th>Order Number</th><th>Academic Year</th><th>Semester</th><th>Year</th><th>Head</th><th>Sub Head</th><th>Gateway Name</th><th>Currency</th><th>Amount</th><th>Order Date</th><th>Pay Status</th><th>Gateway Ref</th><th></th></tr></thead><tbody>${tr}</tbody></table>`;
}

test('P0-30: only successful orders count toward paid online, each once, across pages', () => {
  const page1 = feePage(
    [
      ['O1', 'success', '95,000.00'],
      ['O2', 'fail', 95000],
      ['O3', 'aborted', 500],
      ['O4', 'pending', 700],
    ],
    '<div class="summary">Showing 1-4 of 6 items.</div>',
  );
  // O4 moved to page 2 while it was read (a new order came in): listed twice, counted once.
  const page2 = feePage([
    ['O4', 'pending', 700],
    ['O5', 'SUCCESS', 1200],
    ['O1', 'success', '95,000.00'],
  ]);
  const orders = parseFeeOrderPages([page1, page2]);
  assert.deepEqual(
    orders.map((o) => o.orderNo),
    ['O1', 'O2', 'O3', 'O4', 'O5'],
  );
  const { paid, total } = paidOnline(orders);
  assert.deepEqual(
    paid.map((o) => o.orderNo),
    ['O1', 'O5'],
  );
  assert.equal(total, 96_200);
  assert.equal(orders.find((o) => o.orderNo === 'O2')?.receiptHref, '', 'a failed order has no receipt');
  assert.deepEqual(
    ['success', 'fail', 'aborted', 'pending', ''].map((s) => orderStatus(s).label),
    ['Paid', 'Failed', 'Aborted', 'Pending', 'Unknown'],
  );
  // Duplicates in a list the parser didn't dedupe still count once.
  assert.equal(paidOnline([orders[0], orders[0]]).total, 95_000);
});

/* ------------------------------------------------------------------ */
/* P0-31 / P0-32 Calendar history                                       */
/* ------------------------------------------------------------------ */

test('P0-31: a recorded class takes its own weekday’s timing for its period', () => {
  const timetable: TimetableDay[] = [
    { day: 'Mon', periods: [period({ period: 'P1', subjectCode: 'A', start: '09:00', end: '09:50' })] },
    { day: 'Sat', periods: [period({ period: 'P1', subjectCode: 'A', start: '08:00', end: '08:40' })] },
  ];
  const { ics } = timetableIcs({
    timetable,
    titles: {},
    from: '2026-12-01',
    until: '2026-12-31',
    seriesFrom: '2026-12-15',
    name: 'T',
    seed: 's',
    past: [{ date: '2026-12-12', code: 'A', period: '1', component: 'L' }], // a Saturday
  });
  assert.match(ics, /DTSTART;TZID=Asia\/Kolkata:20261212T080000/);
  assert.match(ics, /DTEND;TZID=Asia\/Kolkata:20261212T084000/);
});

test('P0-32: recorded classes after the calendar’s end are left out', () => {
  const timetable: TimetableDay[] = [{ day: 'Mon', periods: [period({ period: 'P1', subjectCode: 'A', start: '09:00', end: '09:50' })] }];
  const { ics } = timetableIcs({
    timetable,
    titles: {},
    from: '2026-11-01',
    until: '2026-11-30',
    seriesFrom: '2026-12-18',
    name: 'T',
    seed: 's',
    past: [
      { date: '2026-11-23', code: 'A', period: '1', component: 'L' },
      { date: '2026-12-07', code: 'A', period: '1', component: 'L' },
    ],
  });
  assert.match(ics, /20261123T090000/);
  assert.doesNotMatch(ics, /20261207T090000/);
});

/* ------------------------------------------------------------------ */
/* P0-33 / P0-34 / P0-35 / P0-36 Parsers                                */
/* ------------------------------------------------------------------ */

const register = (heads: string[], marks: string[]) =>
  `<table><thead><tr><th>Coursecode</th><th>Ltps</th>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody><tr><td>X</td><td>L</td>${marks.map((m) => `<td>${m}</td>`).join('')}</tr></tbody></table>`;

test('P0-33: a register column dated a day the calendar lacks is no class', () => {
  const rows = parseRegister(register(['31/02/26 H 1', '28/02/26 H 2', '29/02/27 H 1', '29/02/28 H 3'], ['P', 'P', 'A', 'P']), 'X', 'L');
  assert.deepEqual(
    rows.map((r) => r.date),
    ['2026-02-28', '2028-02-29'],
  );
});

test('P0-34: a register entry dated in the future doesn’t keep a term running', () => {
  const now = Date.parse('2026-12-18T06:00:00Z');
  assert.equal(termIsRunning([{ date: '2027-03-01' }], now), false);
  assert.equal(termIsRunning([{ date: '2026-12-16' }], now), true);
  assert.equal(termIsRunning([{ date: '2026-12-18' }], now), true, 'today counts');
});

test('P0-35: time-only timetable headers are periods by position, with those times', () => {
  const html = `<table><tr><th>Day</th><th>9:00 - 9:50</th><th>9:50-10:40</th><th>10:40 - 11:30</th></tr>
    <tr><td>Monday</td><td>24CS1101-L - S-1 -RoomNo-R1</td><td>24CS1102-T - S-1 -RoomNo-R2</td><td>24CS1103-P - S-1 -RoomNo-R3</td></tr>
    <tr><td>Tuesday</td><td>24CS1101-L - S-1 -RoomNo-R1</td><td>-</td><td>-</td></tr></table>`;
  const [mon] = parseTimetable(html);
  assert.deepEqual(
    mon.periods.map((p) => [p.period, p.start, p.end]),
    [
      ['P1', '9:00', '9:50'],
      ['P2', '9:50', '10:40'],
      ['P3', '10:40', '11:30'],
    ],
  );
  // Numbered labels read as before.
  const numbered = parseTimetable(html.replace('9:00 - 9:50', 'P1 (09:00-09:50)').replace('9:50-10:40', '2').replace('10:40 - 11:30', 'Period 3'));
  assert.deepEqual(
    numbered[0].periods.map((p) => p.period),
    ['P1', 'P2', 'P3'],
  );
});

test('P0-36: mixed attendance header formats keep every component', () => {
  const html = `<table><thead><tr><th>Course Code</th><th>Course Title</th><th>Lecture Conducted</th><th>Lecture Attended</th><th>T Conducted</th><th>T Attended</th><th>P Held</th><th>P Present</th></tr></thead>
    <tbody><tr><td>24CS1101</td><td>Programming</td><td>20</td><td>18</td><td>10</td><td>9</td><td>8</td><td>6</td></tr></tbody></table>`;
  const [c] = parseAttendance(html);
  assert.deepEqual(c.components.L, { conducted: 20, attended: 18 });
  assert.deepEqual(c.components.T, { conducted: 10, attended: 9 });
  assert.deepEqual(c.components.P, { conducted: 8, attended: 6 });
});
