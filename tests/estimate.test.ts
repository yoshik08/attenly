/**
 * Course handouts (lib/erp/records-parse.ts) and Estimate CGPA (lib/estimate.ts).
 * The handout HTML follows the real ERP's layout: "Label : value" rows up top, a
 * delivery plan with its own "EvaluationComponents" column, then the evaluation plan
 * as Weightage / Max Marks row pairs under rowspanned evaluation types.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHandout, parseHandoutList } from '../lib/erp/records-parse';
import { averageSoFar, buildEstimates, gradeFor, olderPendingTerms, project, projectedTotal, splitAnnounced, withPlan, type InternalLike } from '../lib/estimate';
import { HANDOUT_PLANS, handoutPlansFor } from '../lib/handout-plans';
import type { GradeRow } from '../lib/gpa';

const field = (k: string, v: string) => `<tr><td><strong>${k}</strong></td><td><strong class="course-handout">: ${v}</strong></td></tr>`;
const comp = (name: string, w: string, max: string, lead = '') =>
  `<tr>${lead}<td rowspan="2"> <b>${name}</b> </td> <td> <p >Weightage</p> </td> <td colspan= "2 "> <p>${w}</p> </td> <td rowspan= "2 " colspan= "2"> <p></p> </td> <td rowspan= "2 " colspan= "2"> <p>180</p> </td> <td colspan="2"><p>3</p></td></tr>` +
  `<tr> <td ><p >Max Marks</p> </td> <td colspan="2"> <p>${max}</p> </td> <td colspan="2"><p>10</p></td></tr>`;
const type = (label: string, n: number) => `<td rowspan=${n * 2}> <p ><b>${label.replace(/ /g, '<br/> ')}<br/>Total= 40 %</b></p></td>`;

const HANDOUT = `<html><body>
<table>${field('Course Title', 'MACHINE LEARNING')}${field('Course Code', '25SC2107E')}${field('L-T-P-S Structure ', '2-0-2-4')}<tr><td><strong>Pre-requisite</strong></td><td>: 25SC1306E-SOMETHING</td></tr>${field('Credits', '4')}</table>
<table><thead><tr><th>Sess.No.</th><th>Topic</th><th>EvaluationComponents</th></tr></thead><tbody><tr><td>1</td><td>Intro</td><td>End Semester Exam,Mid-Term Examination (Descriptive)</td></tr></tbody></table>
<table class="table table-bordered"><thead class="table-info"><tr><th><b>Evaluation Type</b></th><th><b>Evaluation Component</b></th><th colspan="3"><b>Weightage/Marks</b></th><th colspan="2">CO1</th></tr></thead><br><p><b>EVALUATION PLAN:</b></p>
${comp('Term End Project Defence &amp; Demonstration', '16', '60', type('End Semester Summative Evaluation', 2))}${comp('End Semester Exam', '24', '90')}</tr>
${comp('Hackathon', '12', '150', type('In Semester Formative Evaluation', 1))}</tr>
${comp('Mid-Term Examination (Descriptive)', '12', '45', type('In Semester Summative Evaluation', 1))}</tr>
</table></body></html>`;

test('handout: credits, L-T-P-S and the evaluation plan, not the delivery plan', () => {
  const h = parseHandout(HANDOUT);
  assert.equal(h.code, '25SC2107E');
  assert.equal(h.title, 'MACHINE LEARNING');
  assert.equal(h.credits, 4);
  assert.equal(h.ltps, '2-0-2-4');
  assert.deepEqual(h.components, [
    { type: 'End Semester Summative Evaluation', name: 'Term End Project Defence & Demonstration', weight: 16, max: 60 },
    { type: 'End Semester Summative Evaluation', name: 'End Semester Exam', weight: 24, max: 90 },
    { type: 'In Semester Formative Evaluation', name: 'Hackathon', weight: 12, max: 150 },
    { type: 'In Semester Summative Evaluation', name: 'Mid-Term Examination (Descriptive)', weight: 12, max: 45 },
  ]);
});

test('handout: a page without a plan still gives what it has', () => {
  const h = parseHandout(`<table>${field('Course Code', 'X1')}${field('Credits', '0')}</table>`);
  assert.equal(h.credits, 0);
  assert.deepEqual(h.components, []);
});

test('handouts list: course code, title and the eye icon\'s link', () => {
  const html = `<div class="summary">Total <b>2</b> items.</div><table class="table"><thead><tr><th>#</th><th>Coursecode</th><th>Coursedesc</th><th>Offerring Year</th><th>Semester</th><th>Offerd By</th><th class="action-column">&nbsp;</th></tr></thead><tbody>
<tr data-key="0"><td>1</td><td>25SC2107E</td><td>MACHINE LEARNING</td><td>2</td><td>Odd Sem</td><td>CSE-1</td><td><a class="crudjax3" href="/index.php?r=studentinfo%2Fstudentcoursemappingmasterinfoview%2Fviewhandout&amp;id=%A8%23" title="Handout"><span></span></a></td></tr>
<tr data-key="1"><td>2</td><td>25SP2114</td><td>VOLLEYBALL</td><td>2</td><td>Odd Sem</td><td>CSE-1</td><td></td></tr>
</tbody></table>`;
  assert.deepEqual(parseHandoutList(html), [
    { code: '25SC2107E', title: 'MACHINE LEARNING', href: '/index.php?r=studentinfo%2Fstudentcoursemappingmasterinfoview%2Fviewhandout&id=%A8%23' },
  ]);
});

test('grades from a total out of 100, rounded to a whole mark', () => {
  assert.deepEqual(gradeFor(89.5), { grade: 'O', point: 10 });
  assert.deepEqual(gradeFor(89.4), { grade: 'A+', point: 9 });
  assert.deepEqual(gradeFor(70), { grade: 'A', point: 8 });
  assert.deepEqual(gradeFor(44.6), { grade: 'C', point: 5 });
  assert.deepEqual(gradeFor(40), { grade: 'P', point: 4 });
  assert.deepEqual(gradeFor(39.4), { grade: 'F', point: 0 });
});

const ML: InternalLike = {
  code: '25SC2107E',
  title: 'MACHINE LEARNING',
  components: [
    { name: 'Mid-Term Examination (Descriptive)', marked: true, weight: 12, weighted: 6.8 },
    { name: 'Hackathon', marked: true, weight: 12, weighted: 11.44 },
  ],
};

test('estimate: marked internals count as they are, the handout\'s other components are asked for', () => {
  const [c] = buildEstimates([ML], [parseHandout(HANDOUT)]);
  assert.equal(c.secured, 18.24);
  assert.equal(c.credits, 4);
  assert.ok(c.fromHandout);
  assert.deepEqual(
    c.unknown.map((u) => [u.name, u.weight]),
    [
      ['Term End Project Defence & Demonstration', 16],
      ['End Semester Exam', 24],
    ],
  );
  // 18.24 + 16 × 50% + 24 × 100% = 50.24
  assert.equal(projectedTotal(c, { endsemesterexam: 100 }, 50), 50.24);
  assert.equal(averageSoFar([c]), 76);
});

test('estimate: with no handout, unmarked internals and the rest of 100 become bars; credits are asked for', () => {
  const [c] = buildEstimates(
    [{ ...ML, components: [...ML.components, { name: 'MOOCs Progress Review', marked: false, weight: 8, weighted: null }] }],
    [],
  );
  assert.equal(c.credits, null);
  assert.ok(!c.fromHandout);
  assert.deepEqual(
    c.unknown.map((u) => [u.key, u.weight]),
    [
      ['moocsprogressreview', 8],
      ['rest', 68],
    ],
  );
});

test('estimate: SGPA from the projected grades, CGPA with the past semesters (0-credit courses count nowhere)', () => {
  const handouts = [parseHandout(HANDOUT), { code: '25SP2114', title: 'VOLLEYBALL', credits: 0, ltps: '', components: [{ type: '', name: 'Viva', weight: 100, max: 40 }] }];
  const courses = buildEstimates([ML], handouts);
  assert.equal(courses.length, 2, 'a course only in the handouts is estimated too');
  const past: GradeRow[] = [
    { courseCode: 'A1', courseName: 'A1', grade: 'A+', gradePoint: 9, credits: 4, academicYear: '2025-2026', semester: 'Odd Sem' },
    // A stale row for this term's course is replaced by the projection.
    { courseCode: '25SC2107E', courseName: 'ML', grade: 'F', gradePoint: 0, credits: 4, academicYear: '2026-2027', semester: 'Odd Sem' },
  ];
  // ML: 18.24 + 40 × 100% = 58.24 → B (6). Credits 4 → SGPA 6.00; CGPA (36 + 24) / 8 = 7.50.
  const p = project(courses, {}, {}, past, 100);
  assert.equal(p.courses[0].grade, 'B');
  assert.equal(p.sgpa, 6);
  assert.equal(p.cgpa, 7.5);
  assert.equal(p.termCredits, 4);
  // Credits typed in for a course without them.
  const noCredits = buildEstimates([ML], []);
  assert.equal(project(noCredits, {}, {}, [], 100).sgpa, null);
  assert.equal(project(noCredits, {}, { '25SC2107E': 3 }, [], 100).termCredits, 3);
});

const graded = (code: string, grade: string, academicYear: string, semester: string): GradeRow => ({
  courseCode: code,
  courseName: code,
  grade,
  gradePoint: grade === 'F' ? 0 : 9,
  credits: 4,
  academicYear,
  semester,
});

test('estimate: a course already graded on the ERP is left out; one still to be declared stays', () => {
  const courses = buildEstimates(
    [
      { code: '25SC2107E', title: 'ML', components: [] },
      { code: '25FL2112E', title: 'Japanese 2', components: [] },
      { code: '25CS2104E', title: 'OS', components: [] },
    ],
    [],
  );
  const past = [
    graded('25SC2107E', 'A+', '2026-2027', 'Odd Sem'),
    // Failed in an earlier term and taken again: still to be estimated.
    graded('25CS2104E', 'F', '2025-2026', 'Even Sem'),
  ];
  const { pending, announced } = splitAnnounced(courses, past, { yearLabel: '2026-2027', semester: 'Odd Sem' });
  assert.deepEqual(pending.map((c) => c.code), ['25FL2112E', '25CS2104E']);
  assert.deepEqual(announced, [{ code: '25SC2107E', title: 'ML', grade: 'A+' }]);
  // An F for this very term is its result.
  const again = splitAnnounced(courses, [graded('25CS2104E', 'F', '2026 – 2027', 'odd sem')], { yearLabel: '2026-2027', semester: 'Odd Sem' });
  assert.deepEqual(again.announced.map((a) => a.code), ['25CS2104E']);
});

test('estimate: earlier terms with courses still to be declared, newest first, from where they were registered', () => {
  const registered = [
    { academicYear: '2026-2027', semester: 'Odd Sem', code: '25FL2112E' },
    { academicYear: '2026-2027', semester: 'Odd Sem', code: '25FL2112E' },
    { academicYear: '2026-2027', semester: 'Odd Sem', code: '25SP2114' },
    { academicYear: '2026-2027', semester: 'Even Sem', code: '25CS2205E' },
    { academicYear: '2025-2026', semester: 'Term3', code: '25XX0001' },
    { academicYear: '2026-2027', semester: 'Odd Sem', code: '25SC2107E' },
  ];
  assert.deepEqual(olderPendingTerms(['25SP2114', '25fl2112e', '25CS2205E', '25XX0001'], registered), [
    { yearLabel: '2026-2027', semester: 'Even Sem', codes: ['25CS2205E'] },
    { yearLabel: '2026-2027', semester: 'Odd Sem', codes: ['25FL2112E', '25SP2114'] },
    { yearLabel: '2025-2026', semester: 'Term3', codes: ['25XX0001'] },
  ]);
});

test('estimate: a course with no handout takes its credits from the programme site', () => {
  const [c] = buildEstimates([{ code: '25cs2205e', title: 'AOOP', components: [] }], [], { '25CS2205E': 4 });
  assert.equal(c.credits, 4);
});

test('components without a weight on the ERP take it from the handout; the ERP’s own figures stay', () => {
  const plan = parseHandout(HANDOUT).components;
  const mid = { name: 'Mid-Term Examination (Descriptive)', marked: true, summed: true, total: 20.5, max: null, weight: null, weighted: null };
  // 20.5 of 45, worth 12.
  assert.deepEqual(withPlan([mid], plan), [{ ...mid, max: 45, weight: 12, weighted: 5.467 }]);
  // No plan, or a maximum the marks don't fit in: left as they are.
  assert.deepEqual(withPlan([mid], []), [mid]);
  assert.deepEqual(withPlan([{ ...mid, total: 50 }], plan), [{ ...mid, total: 50 }]);
  const own = { name: 'Mid-Term Examination (Descriptive)', marked: true, total: 30, max: 45, weight: 20, weighted: 13.333 };
  assert.deepEqual(withPlan([own], plan), [own]);
  // Not marked yet: what it is worth, and still no marks.
  const none = { name: 'Hackathon', marked: false };
  assert.deepEqual(withPlan([none], plan), [{ ...none, max: 150, weight: 12 }]);
  assert.deepEqual(withPlan([{ ...none, weight: 10 }], plan), [{ ...none, max: 150, weight: 10 }]);
  // The -1 an older cached copy kept is no weight.
  assert.deepEqual(withPlan([{ ...none, max: -1, weight: -1 }], plan), [{ ...none, max: 150, weight: 12 }]);
  const unlisted = { name: 'Quiz', marked: false };
  assert.deepEqual(withPlan([unlisted], plan), [unlisted]);
});

test('copied handout plans: each course’s internals come to 60, and the names are the ERP’s', () => {
  for (const [code, plan] of Object.entries(HANDOUT_PLANS)) assert.equal(plan.reduce((a, p) => a + p.weight, 0), 60, code);
  // Generative AI as the ERP lists it, its mid-term still being marked.
  const names = ['MOOCs Completion & Certification', 'In-Term Practical Examination', 'Mid-Term Examination (Descriptive)', 'AI-Enabled Adaptive Learning Engagement', 'Project Continuous Evaluation', 'Skilling Continuous Evaluation'];
  const comps = names.map((name) => ({ name, marked: false, ...(name.startsWith('Mid') && { marked: true, summed: true, total: 20.5, max: 45, weight: null, weighted: null }) }));
  const out = withPlan(comps, HANDOUT_PLANS['25CS2207E']) as { weight?: number | null; weighted?: number | null }[];
  assert.deepEqual(out.map((c) => c.weight), [6, 6, 12, 20, 8, 8]);
  assert.equal(out[2].weighted, 5.467);
});

test('copied handout plans are for Y25 trimester students in Even Sem 2026-2027 only', () => {
  const term = { yearLabel: '2026-2027', semester: 'Even Sem' };
  const mine = ['25CS2205E', '25CS2206E', '25CS2207E', '25CS2208E', '25UC0032E', '25UC0037'];
  assert.equal(handoutPlansFor(term, mine), HANDOUT_PLANS);
  // Another term or year; another batch; a semester student, even with one trimester elective; no term.
  assert.deepEqual(handoutPlansFor({ ...term, semester: 'Odd Sem' }, mine), {});
  assert.deepEqual(handoutPlansFor({ ...term, yearLabel: '2027-2028' }, mine), {});
  assert.deepEqual(handoutPlansFor(term, ['26CS1101E', '26CS1102E', '25CS2207E']), {});
  assert.deepEqual(handoutPlansFor(term, ['25CS2207E', '25CS2210', '25MT2005', '25EC2101']), {});
  assert.deepEqual(handoutPlansFor(null, mine), {});
});
