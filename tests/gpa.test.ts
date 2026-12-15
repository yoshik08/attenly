/**
 * SGPA per semester and CGPA (lib/gpa.ts). The three 2025-2026 semesters are a real
 * student's grade list as the ERP prints it; each SGPA is checked on its own, then the
 * CGPA must come out at the ERP's 8.72.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awaitingResults, computeCGPA, computeSGPA, creditFailedCourses, gradePointOf, groupBySemester, roundGpa, type GradeRow } from '../lib/gpa';
import { computeGpa, parseCgpa, parseCgpaTotals } from '../lib/erp/parsers';

const row = (academicYear: string, semester: string, courseCode: string, grade: string, gradePoint: number, credits: number): GradeRow => ({
  courseCode,
  courseName: courseCode,
  grade,
  gradePoint,
  credits,
  academicYear,
  semester,
});

const ODD = [
  row('2025-2026', 'Odd Sem', '25EC2101E', 'B', 6, 3),
  row('2025-2026', 'Odd Sem', '25MT1002E', 'A', 8, 4),
  row('2025-2026', 'Odd Sem', '25CS1105E', 'A+', 9, 4.5),
  row('2025-2026', 'Odd Sem', '25UC1102E', 'O', 10, 2),
  row('2025-2026', 'Odd Sem', '25UC1203E', 'O', 10, 2),
  row('2025-2026', 'Odd Sem', '25UC0034', 'P', 10, 0),
];
const EVEN = [
  row('2025-2026', 'Even Sem', '25MT1205E', 'B+', 7, 4),
  row('2025-2026', 'Even Sem', '25CS1104E', 'O', 10, 3.5),
  row('2025-2026', 'Even Sem', '25CS1204E', 'A+', 9, 4),
  row('2025-2026', 'Even Sem', '25UC1204E', 'O', 10, 2),
  row('2025-2026', 'Even Sem', '25UC0035', 'P', 8, 0),
];
const TERM3 = [
  row('2025-2026', 'Term3', '25CS1201E', 'O', 10, 3),
  row('2025-2026', 'Term3', '25FL1302E', 'A+', 9, 2),
  row('2025-2026', 'Term3', '25MT1306E', 'A', 8, 4),
  row('2025-2026', 'Term3', '25CS1305E', 'A+', 9, 4),
  row('2025-2026', 'Term3', '25CS1308E', 'A+', 9, 3),
  row('2025-2026', 'Term3', '25UC0036', 'P', 10, 0),
];
// The ERP lists courses by code, all semesters mixed together.
const ALL = [...ODD, ...EVEN, ...TERM3].sort((a, b) => a.courseCode.localeCompare(b.courseCode));

test('2025-2026 Odd Sem: 130.5 / 15.5 = 8.4193… → 8.42', () => {
  assert.deepEqual(computeSGPA(ODD), { gpa: 8.42, credits: 15.5, points: 130.5, counted: 5 });
});

test('2025-2026 Even Sem: 119 / 13.5 = 8.8148… → 8.81', () => {
  assert.deepEqual(computeSGPA(EVEN), { gpa: 8.81, credits: 13.5, points: 119, counted: 4 });
});

test('2025-2026 Term3: 143 / 16 = 8.9375 → 8.94', () => {
  assert.deepEqual(computeSGPA(TERM3), { gpa: 8.94, credits: 16, points: 143, counted: 5 });
});

test('grouping the mixed list gives the same three semesters, oldest first, nothing unclassified', () => {
  const { semesters, unclassified } = groupBySemester(ALL);
  assert.deepEqual(
    semesters.map((s) => [s.academicYear, s.semester, s.gpa, s.credits, s.courses.length]),
    [
      ['2025-2026', 'Odd Sem', 8.42, 15.5, 6],
      ['2025-2026', 'Even Sem', 8.81, 13.5, 5],
      ['2025-2026', 'Term3', 8.94, 16, 6],
    ],
  );
  assert.equal(unclassified.length, 0);
});

test('cross-check: CGPA = 392.5 / 45 = 8.7222… → 8.72, the ERP’s own figure', () => {
  const c = computeCGPA(ALL);
  assert.deepEqual(c, { gpa: 8.72, credits: 45, points: 392.5, counted: 14 });
  const { semesters } = groupBySemester(ALL);
  assert.equal(semesters.reduce((n, s) => n + s.credits, 0), 45);
  assert.equal(semesters.reduce((n, s) => n + s.points, 0), 392.5);
  // The sync-time summary agrees.
  const stored = computeGpa(ALL.map((r) => ({ ...r, status: 'P' })));
  assert.equal(stored.cgpa, 8.72);
  assert.deepEqual(stored.terms.map((t) => t.sgpa), [8.42, 8.81, 8.94]);
});

test('a semester of only 0-credit courses has no SGPA (null, shown as —), never 0 or NaN', () => {
  const r = computeSGPA([row('2025-2026', 'Term3', 'X', 'P', 10, 0), row('2025-2026', 'Term3', 'Y', 'O', 10, 0)]);
  assert.equal(r.gpa, null);
  assert.equal(r.credits, 0);
});

test('an F scores 0 points but its credits count', () => {
  const r = computeSGPA([row('y', 's', 'A', 'O', 10, 4), row('y', 's', 'B', 'F', 0, 4)]);
  assert.deepEqual(r, { gpa: 5, credits: 8, points: 40, counted: 2 });
});

test('absent / undeclared results are left out until declared', () => {
  const r = computeSGPA([row('y', 's', 'A', 'A', 8, 4), row('y', 's', 'B', 'AB', 0, 4), row('y', 's', 'C', '', 0, 3)]);
  assert.deepEqual(r, { gpa: 8, credits: 4, points: 32, counted: 1 });
});

test('the printed grade point wins; the scale is the fallback', () => {
  assert.equal(gradePointOf({ grade: 'A', gradePoint: 8 }), 8);
  assert.equal(gradePointOf({ grade: 'A', gradePoint: 0 }), 8);
  assert.equal(gradePointOf({ grade: 'C', gradePoint: 0 }), 5);
  assert.equal(gradePointOf({ grade: 'P', gradePoint: 0 }), 4);
  assert.equal(gradePointOf({ grade: 'F', gradePoint: 0 }), 0);
  assert.equal(gradePointOf({ grade: 'AB', gradePoint: 0 }), null);
});

test('years never mix: the same semester name in two years is two semesters', () => {
  const { semesters } = groupBySemester([
    row('2025-2026', 'Odd Sem', 'A', 'O', 10, 4),
    row('2026-2027', 'Odd Sem', 'B', 'B', 6, 4),
  ]);
  assert.deepEqual(semesters.map((s) => [s.academicYear, s.gpa]), [
    ['2025-2026', 10],
    ['2026-2027', 6],
  ]);
});

test('a row with no semester goes into no SGPA and is listed as unclassified', () => {
  const { semesters, unclassified } = groupBySemester([row('2025-2026', 'Odd Sem', 'A', 'O', 10, 4), row('2025-2026', '', 'B', 'B', 6, 4)]);
  assert.deepEqual(semesters.map((s) => [s.semester, s.gpa, s.credits]), [['Odd Sem', 10, 4]]);
  assert.deepEqual(unclassified.map((r) => r.courseCode), ['B']);
});

test('rounding is half up and free of float drift', () => {
  assert.equal(roundGpa(130.5, 16), 8.16); // 8.15625
  assert.equal(roundGpa(32.5, 4), 8.13); // 8.125 exactly → up
  assert.equal(roundGpa(130.5, 15.5), 8.42);
  assert.equal(roundGpa(119, 13.5), 8.81);
});

test('the ERP grade list: "Reg Academic Year" and "Reg Sem" are read', () => {
  const html = `<table><thead><tr><th>#</th><th>University Id</th><th>Student Name</th><th>Course Code</th><th>Course Name</th><th>Grade</th><th>Grade Point</th><th>Credits</th><th>Promotion</th><th>Reg Academic Year</th><th>Reg Sem</th><th></th></tr></thead><tbody>
    <tr><td>1</td><td>x</td><td>y</td><td>25CS1201E</td><td>FRONT END</td><td>O</td><td>10</td><td>3</td><td>P</td><td>2025-2026</td><td>Term3</td><td></td></tr>
    <tr><td>2</td><td>x</td><td>y</td><td>25EC2101E</td><td>DIGITAL DESIGN</td><td>B</td><td>6</td><td>3</td><td>P</td><td>2025-2026</td><td>Odd Sem</td><td></td></tr>
    <tr><td>3</td><td>x</td><td>y</td><td>25UC0034</td><td>PRACTICUM</td><td>P</td><td>10</td><td>0</td><td>P</td><td>2025-2026</td><td>Odd Sem</td><td></td></tr>
  </tbody></table>`;
  const rows = parseCgpa(html);
  assert.deepEqual(rows.map((r) => [r.courseCode, r.academicYear, r.semester, r.gradePoint, r.credits]), [
    ['25CS1201E', '2025-2026', 'Term3', 10, 3],
    ['25EC2101E', '2025-2026', 'Odd Sem', 6, 3],
    ['25UC0034', '2025-2026', 'Odd Sem', 10, 0],
  ]);
  assert.deepEqual(groupBySemester(rows).semesters.map((s) => [s.semester, s.gpa]), [
    ['Odd Sem', 6],
    ['Term3', 10],
  ]);
});

test('a registered course with no grade yet: its semester is marked as waiting on it', () => {
  // Odd Sem 2026-2027 as the ERP had it: five graded, Japanese and Volleyball not on the grade list yet.
  const graded = [
    row('2026-2027', 'Odd Sem', '25CS1302E', 'O', 10, 4),
    row('2026-2027', 'Odd Sem', '25CS2103E', 'A', 8, 4),
    row('2026-2027', 'Odd Sem', '25CS2104E', 'A', 8, 4),
    row('2026-2027', 'Odd Sem', '25EC2206E', 'A+', 9, 4),
    row('2026-2027', 'Odd Sem', '25SC2107E', 'A+', 9, 4),
    row('2025-2026', 'Term3', '25FL1302E', 'A+', 9, 2),
  ];
  const reg = (academicYear: string, semester: string, code: string, title: string) => ({ academicYear, semester, code, title });
  const registered = [
    ...['25CS1302E', '25CS2103E', '25CS2104E', '25EC2206E', '25SC2107E'].map((c) => reg('2026-2027', 'Odd Sem', c, c)),
    reg('2026-2027', 'Odd Sem', '25FL2112E', 'JAPANESE LANGUAGE PROFICIENCY - 2'),
    reg('2026-2027', 'Odd Sem', '25SP2114', 'VOLLEYBALL'),
    reg('2026-2027', 'Odd Sem', '25SP2114', 'VOLLEYBALL'), // one Courses row per class type
    reg('2025-2026', 'Term3', '25FL1302E', 'JAPANESE LANGUAGE PROFICIENCY - 1'),
    reg('2026-2027', 'Even Sem', '25CS2205E', 'ADVANCED OBJECT ORIENTED PROGRAMMING'), // no grades at all yet: not a graded semester
  ];
  const { semesters } = groupBySemester(graded);
  const waiting = awaitingResults(semesters, registered);
  assert.deepEqual([...waiting.keys()], ['2026-2027::Odd Sem']);
  assert.deepEqual(waiting.get('2026-2027::Odd Sem'), [
    { code: '25FL2112E', title: 'JAPANESE LANGUAGE PROFICIENCY - 2' },
    { code: '25SP2114', title: 'VOLLEYBALL' },
  ]);
  assert.equal(awaitingResults(semesters, []).size, 0, 'no Courses tab yet: nothing claimed');
  // Year and semester written differently on the two pages still match.
  assert.equal(awaitingResults(semesters, [reg('2026 – 2027', 'odd  sem', '25FL2112E', 'J')]).size, 1);
});

/* An F on the ERP's grade list: printed with 0 credits, counted by the ERP with its real ones. */

/** The My CGPA page as the ERP serves it: the totals line above the grid, then the grid. */
function cgpaPage(totals: string, rows: [string, string, number, number, string, string][]) {
  const tr = rows
    .map(([code, grade, point, credits, year, sem], i) => `<tr data-key="${i}"><td>${i + 1}</td><td>x</td><td>y</td><td>${code}</td><td>${code} NAME</td><td>${grade}</td><td>${point}</td><td>${credits}</td><td>${grade === 'F' ? 'F' : 'P'}</td><td>${year}</td><td>${sem}</td><td><a href="#">View</a></td></tr>`)
    .join('\n');
  return `<div class="card card-body"><div id="p0" data-pjax-container="">${totals}
    <div class="d-md-flex align-items-center gap-3 mb-2"><div class="badge text-bg-success fs-5 text-white fw-medium">  CGPA : 0.00  </div></div>
    <div id="w0" class="mh-60"><div class="summary">Total <b>${rows.length}</b> items.</div>
    <table class="table table-striped table-bordered"><thead><tr><th>#</th><th>University Id</th><th>Student Name</th><th>Course Code</th><th>Course Name</th><th>Grade</th><th>Grade Point</th><th>Credits</th><th>Promotion</th><th>Reg Academic Year</th><th>Reg Sem</th><th>&nbsp;</th></tr></thead>
    <tbody>${tr}</tbody></table></div></div></div><script>const x = "Cumulative : 1";</script>`;
}
const totalsLine = (registered: number, declared: number, obtained: number, cumulative: number) =>
  `<div class="text-primary fw-medium">  Registered Credits: ${registered} ,
        Result Declared Credits : ${declared}  ,
        Obtained Credits : ${obtained}  ,
        Result Awaiting Credits : ${registered - declared}  , &nbsp;
     Cumulative : ${cumulative} </div>`;

const PASSED: [string, string, number, number, string, string][] = [
  ['25CS1302E', 'O', 10, 4, '2026-2027', 'Odd Sem'],
  ['25CS2103E', 'A+', 9, 4, '2026-2027', 'Odd Sem'],
  ['25EC2206E', 'A+', 9, 4, '2026-2027', 'Odd Sem'],
  ['25SC2107E', 'A+', 9, 4, '2026-2027', 'Odd Sem'],
  ['25MT1002E', 'A', 8, 4, '2025-2026', 'Odd Sem'],
  ['25UC0034', 'P', 9, 0, '2025-2026', 'Odd Sem'],
];

test('the totals above the grid are read; script text is not', () => {
  assert.deepEqual(parseCgpaTotals(cgpaPage(totalsLine(82, 24, 20, 180), PASSED)), { declaredCredits: 24, cumulative: 180 });
  assert.equal(parseCgpaTotals('<table></table><script>const t = "Result Declared Credits : 4 Cumulative : 2";</script>'), null);
});

test('an F printed with 0 credits counts with the credits the ERP declared for it', () => {
  // Points 4·10 + 4·9 + 4·9 + 4·9 + 4·8 = 180 over 20 printed credits, but the ERP declares 24:
  // the F's 4 credits count with 0 points, so CGPA 180 / 24 = 7.50, not 180 / 20 = 9.00.
  const rows = parseCgpa(cgpaPage(totalsLine(82, 24, 20, 180), [...PASSED, ['25CS2104E', 'F', 0, 0, '2026-2027', 'Odd Sem']]));
  assert.equal(rows.find((r) => r.courseCode === '25CS2104E')?.credits, 4);
  const { cgpa, terms } = computeGpa(rows);
  assert.equal(cgpa, 7.5);
  assert.deepEqual(terms.map((t) => [t.semester, t.academicYear, t.sgpa, t.credits]), [
    ['Odd Sem', '2025-2026', 8, 4],
    ['Odd Sem', '2026-2027', 7.4, 20], // 148 / 20, not 148 / 16 = 9.25
  ]);
});

test('no F: the totals change nothing (a student who passed everything reads as before)', () => {
  const page = cgpaPage(totalsLine(82, 20, 20, 180), PASSED);
  const rows = parseCgpa(page);
  assert.deepEqual(rows.map((r) => r.credits), [4, 4, 4, 4, 4, 0]);
  assert.equal(computeGpa(rows).cgpa, 9);
});

test('an F left as printed when the totals cannot be trusted for it', () => {
  const failed: [string, string, number, number, string, string] = ['25CS2104E', 'F', 0, 0, '2026-2027', 'Odd Sem'];
  const f = (html: string) => parseCgpa(html).find((r) => r.courseCode === '25CS2104E')?.credits;
  // No totals line (an older page, the mock ERP).
  assert.equal(f(cgpaPage('', [...PASSED, failed])), 0);
  // The grid's points don't add up to Cumulative: it isn't the whole list (a page of it, say).
  assert.equal(f(cgpaPage(totalsLine(82, 28, 24, 216), [...PASSED, failed])), 0);
  // Nothing missing: the ERP doesn't count this F.
  assert.equal(f(cgpaPage(totalsLine(82, 20, 20, 180), [...PASSED, failed])), 0);
});

test('several Fs the site doesn’t list share the missing credits in halves; the CGPA is exact', () => {
  const rows = [row('y', 's', 'A', 'O', 10, 4), row('y', 's', 'B', 'F', 0, 0), row('y', 's', 'C', 'F', 0, 0)];
  const credited = creditFailedCourses(rows, { declaredCredits: 11, cumulative: 40 });
  assert.deepEqual(credited.map((r) => r.credits), [4, 3.5, 3.5]);
  assert.equal(computeCGPA(credited).gpa, roundGpa(40, 11));
  const odd = creditFailedCourses(rows, { declaredCredits: 14, cumulative: 40 });
  assert.deepEqual(odd.map((r) => r.credits), [4, 5, 5]);
  assert.equal(creditFailedCourses(rows, null), rows);
});

/* The batch site's credits (y25btech.klef.in): which F is owed what. */

// Two Fs in different semesters: only the site can say which semester loses how much.
const TWO_FS = [
  row('2025-2026', 'Term3', '25MT1306E', 'A', 8, 4),
  row('2025-2026', 'Term3', '25SC1306E', 'F', 0, 0), // 3 credits on the site
  row('2026-2027', 'Odd Sem', '25CS2103E', 'O', 10, 4),
  row('2026-2027', 'Odd Sem', '25CS2104E', 'F', 0, 0), // 4 credits on the site
];
const SITE = { '25SC1306E': 3, '25CS2104E': 4 };
const sgpas = (rows: GradeRow[]) => groupBySemester(rows).semesters.map((s) => [s.semester, s.gpa, s.credits]);

test('the site’s credits put each F’s in its own semester, when they agree with the ERP’s total', () => {
  const credited = creditFailedCourses(TWO_FS, { declaredCredits: 15, cumulative: 72 }, SITE);
  assert.deepEqual(credited.map((r) => r.credits), [4, 3, 4, 4]);
  assert.deepEqual(sgpas(credited), [
    ['Term3', 4.57, 7], // 32 / 7, where an even split (3.5 + 3.5) would say 32 / 7.5 = 4.27
    ['Odd Sem', 5, 8],
  ]);
  assert.equal(computeCGPA(credited).gpa, 4.8); // 72 / 15, the ERP's
});

test('an F the site doesn’t list (a language course) takes what the ERP’s total leaves', () => {
  const rows = [...TWO_FS, row('2026-2027', 'Odd Sem', '25FL2112E', 'F', 0, 0)];
  const credited = creditFailedCourses(rows, { declaredCredits: 17, cumulative: 72 }, SITE);
  assert.deepEqual(credited.map((r) => r.credits), [4, 3, 4, 4, 2]);
});

test('when the site disagrees with the ERP’s own total, the total wins', () => {
  // The ERP declares 6 credits for the two Fs; the site says 7.
  const credited = creditFailedCourses(TWO_FS, { declaredCredits: 14, cumulative: 72 }, SITE);
  assert.deepEqual(credited.map((r) => r.credits), [4, 3, 4, 3]);
  assert.equal(computeCGPA(credited).gpa, roundGpa(72, 14));
  // The ERP counts no F at all: none is credited.
  assert.equal(creditFailedCourses(TWO_FS, { declaredCredits: 8, cumulative: 72 }, SITE), TWO_FS);
});

test('with no totals to go by, the site’s credits alone; never for a course passed since', () => {
  const credited = creditFailedCourses(TWO_FS, null, SITE);
  assert.deepEqual(credited.map((r) => r.credits), [4, 3, 4, 4]);
  // A list that isn't all the totals cover (a page of it) is the same as none.
  assert.deepEqual(creditFailedCourses(TWO_FS, { declaredCredits: 99, cumulative: 1 }, SITE).map((r) => r.credits), [4, 3, 4, 4]);
  // Failed, then passed on a supplementary: the old F stays as printed.
  const cleared = [...TWO_FS, row('2026-2027', 'Even Sem', '25SC1306E', 'B', 6, 3)];
  assert.deepEqual(creditFailedCourses(cleared, null, SITE).map((r) => r.credits), [4, 0, 4, 4, 3]);
  // Nothing known: unchanged.
  assert.equal(creditFailedCourses(TWO_FS, null, {}), TWO_FS);
});
