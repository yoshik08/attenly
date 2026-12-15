/**
 * ERP parsers. The login-page fixtures are real KL ERP pages (session tokens
 * removed); the attendance/timetable fixtures are synthetic.
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  parseAttendance,
  parseTimetable,
  parseCgpa,
  computeGpa,
  parseInternals,
  parseFeeOrders,
  parseFeeOrderPages,
  gridPageCount,
  parseFeeReceipt,
  parseRegister,
  parseRegisterLinks,
  extractCsrf,
  extractCaptchaSrc,
  detectLoginForm,
  parseLoginErrors,
  parseLoginError,
  classifyLoginError,
  pickLoginMessage,
  parseTermOptions,
} from '../lib/erp/parsers';
import { answeredFields, cleanAnswer, type FeedbackForm } from '../lib/erp/feedback';
import { sealSession, unsealSession, looksRateLimited } from '../lib/erp/client';

const dir = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(join(dir, 'fixtures', name), 'utf8');

test('header-mapped attendance table: LTPS columns, total row skipped', () => {
  const rows = parseAttendance(fixture('attendance.html'));
  assert.equal(rows.length, 2);
  const cs201 = rows.find((r) => r.code === 'CS201');
  assert.ok(cs201);
  assert.equal(cs201.title, 'Data Structures and Algorithms');
  assert.deepEqual(cs201.components.L, { conducted: 28, attended: 22 });
  assert.deepEqual(cs201.components.T, { conducted: 10, attended: 7 });
});

test('KL courselist layout: one row per course and component', () => {
  const html = `<table><thead><tr><th>#</th><th>Coursecode</th><th>Coursedesc</th><th>Ltps</th><th>Section</th><th>Total Conducted</th><th>Total Attended</th><th>Percentage</th></tr></thead><tbody>
    <tr><td>1</td><td>24CS2201</td><td>Design and Analysis of Algorithms</td><td>L</td><td>S-12</td><td>40</td><td>34</td><td>85</td></tr>
    <tr><td>2</td><td>24CS2201</td><td>Design and Analysis of Algorithms</td><td>P</td><td>S-12</td><td>22</td><td>18</td><td>82</td></tr>
    <tr><td>3</td><td>24UC2203</td><td>Technical Skills</td><td>S</td><td>S-12</td><td>16</td><td>14</td><td>88</td></tr></tbody></table>`;
  const rows = parseAttendance(html);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].components.L, { conducted: 40, attended: 34 });
  assert.deepEqual(rows[0].components.P, { conducted: 22, attended: 18 });
  assert.deepEqual(rows[0].components.T, { conducted: 0, attended: 0 });
  assert.deepEqual(rows[1].components.S, { conducted: 16, attended: 14 });
});

test('an empty course list ("No results found.") is no courses, not a course', () => {
  const head = '<thead><tr><th>#</th><th>Coursecode</th><th>Coursedesc</th><th>Ltps</th><th>Section</th><th>Total Conducted</th><th>Total Attended</th><th>Percentage</th></tr></thead>';
  assert.deepEqual(parseAttendance(`<table>${head}<tbody><tr><td colspan="8"><div class="empty">No results found.</div></td></tr></tbody></table>`), []);
  // A generic grid with the same placeholder row
  assert.deepEqual(
    parseAttendance('<table><thead><tr><th>Course Code</th><th>Course Title</th><th>Conducted</th><th>Attended</th></tr></thead><tbody><tr><td colspan="4">No results found.</td></tr></tbody></table>'),
    [],
  );
});

test('unrelated HTML yields no courses and no timetable', () => {
  assert.deepEqual(parseAttendance('<html><body><p>hello</p></body></html>'), []);
  assert.deepEqual(parseTimetable('<p>Internal Server Error</p>'), []);
});

test('timetable grid: days as rows, period labels with times, breaks skipped', () => {
  const days = parseTimetable(fixture('timetable.html'));
  assert.equal(days.length, 2);
  assert.equal(days[0].day, 'Mon');
  assert.equal(days[0].periods.length, 2);
  assert.deepEqual(
    { period: days[0].periods[0].period, start: days[0].periods[0].start, end: days[0].periods[0].end, room: days[0].periods[0].room },
    { period: 'P1', start: '09:00', end: '09:50', room: 'R-304' },
  );
  assert.equal(days[0].periods[1].type, 'L');
});

test('KL timetable cells: code, type and room; HTML entities decoded', () => {
  const html = `<table><tr><th>Day</th><th>P1 (09:00-09:50)</th><th>P5 (1:40-2:30)</th></tr>
    <tr><td>Wednesday</td><td>24CS2204-L - S-12 -RoomNo-C-301</td><td>24UC2203-S - S-12 -RoomNo-R&amp;D-2</td></tr>
    <tr><td>Saturday</td><td>-</td><td>24CS2202-P&nbsp;- S-12 -RoomNo-Lab-4</td></tr></table>`;
  const days = parseTimetable(html);
  assert.equal(days.length, 2);
  assert.deepEqual(
    days[0].periods.map((p) => [p.subjectCode, p.type, p.room]),
    [
      ['24CS2204', 'L', 'C-301'],
      ['24UC2203', 'S', 'R&D-2'],
    ],
  );
  assert.equal(days[0].periods[1].start, '1:40');
  assert.deepEqual(days[1].periods.map((p) => [p.subjectCode, p.type, p.room]), [['24CS2202', 'P', 'Lab-4']]);
});

test('real ERP login page: CSRF, captcha image and login form found', () => {
  const html = fixture('erp-login.html');
  assert.equal(extractCsrf(html), 'TEST_CSRF_TOKEN');
  assert.equal(extractCaptchaSrc(html), '/index.php?r=site%2Fcaptcha&v=TEST');
  assert.equal(detectLoginForm(html), true);
  assert.deepEqual(parseLoginErrors(html), []);
  assert.equal(parseLoginError(html), null);
});

test('real ERP page, wrong captcha: both errors read, captcha wins', () => {
  const errs = parseLoginErrors(fixture('erp-login-bad-captcha.html'));
  assert.deepEqual(errs, ['Incorrect username or password.', 'The verification code is incorrect.']);
  assert.equal(classifyLoginError(errs), 'bad_captcha');
  assert.equal(pickLoginMessage(errs, 'bad_captcha'), 'The verification code is incorrect.');
});

test('real ERP page, wrong password only: bad credentials', () => {
  const errs = parseLoginErrors(fixture('erp-login-bad-password.html'));
  assert.deepEqual(errs, ['Incorrect username or password.']);
  assert.equal(classifyLoginError(errs), 'bad_credentials');
  assert.equal(pickLoginMessage(errs, 'bad_credentials'), 'Incorrect username or password.');
});

test('classifyLoginError edge cases', () => {
  assert.equal(classifyLoginError(null), 'unknown');
  assert.equal(classifyLoginError([]), 'unknown');
  assert.equal(classifyLoginError('Too many requests. Please try again in one minute.'), 'rate_limited');
  assert.equal(classifyLoginError('Please enter the MFA code.'), 'unknown');
});

test('rate-limit detection ignores the ERP’s own script text', () => {
  const page = fixture('erp-login.html');
  assert.ok(page.includes('Too many requests'));
  assert.equal(looksRateLimited(200, page), false);
  assert.equal(looksRateLimited(429, ''), true);
  assert.equal(looksRateLimited(200, '<p>Too many requests. Please try again in one minute.</p>'), true);
});

test('term options: placeholder options dropped', () => {
  const html = `<select name="DynamicModel[academicyear]"><option value="">Select Academic Year</option><option value="2026-2027">2026-2027</option></select>
    <select name="DynamicModel[semesterid]"><option value="">Select</option><option value="1">Odd Sem</option><option value="2">Even Sem</option></select>`;
  assert.deepEqual(parseTermOptions(html), {
    years: [{ id: '2026-2027', label: '2026-2027' }],
    semesters: [
      { id: '1', label: 'Odd Sem' },
      { id: '2', label: 'Even Sem' },
    ],
  });
});

test('CGPA grid and GPA maths; semesters ordered odd before even', () => {
  const head = '<thead><tr><th>#</th><th>University</th><th>Program</th><th>Course Code</th><th>Course Name</th><th>Grade</th><th>Grade Point</th><th>Credits</th><th>Status</th><th>Academic Year</th><th>Semester</th></tr></thead>';
  const row = (code: string, g: string, p: number, c: number, y: string, s: string) =>
    `<tr><td>1</td><td>KLU</td><td>B.Tech</td><td>${code}</td><td>Course ${code}</td><td>${g}</td><td>${p}</td><td>${c}</td><td>P</td><td>${y}</td><td>${s}</td></tr>`;
  const html = `<table>${head}<tbody>${row('CS101', 'A+', 9, 4, '2024-2025', 'Odd Sem')}${row('CS102', 'B+', 7, 3, '2024-2025', 'Even Sem')}${row('CS103', 'F', 0, 3, '2024-2025', 'Even Sem')}</tbody></table>`;
  const rows = parseCgpa(html);
  assert.equal(rows.length, 3);
  const { cgpa, terms } = computeGpa(rows);
  // An F earns 0 points but its 3 credits count: (36 + 21 + 0) / 10.
  assert.equal(cgpa, 5.7);
  assert.deepEqual(
    terms.map((t) => t.semester),
    ['Odd Sem', 'Even Sem'],
  );
});

test('internals grid parses one row per course', () => {
  const html = `<table><thead><tr><th>#</th><th>Academic Year</th><th>Semester</th><th>Course Code</th><th>Course Name</th><th>Mid Term</th><th>Assignment</th></tr></thead>
    <tbody><tr><td>1</td><td>2026-2027</td><td>Odd Sem</td><td>24CS2201</td><td>Algorithms</td><td>18</td><td>8</td></tr></tbody></table>`;
  const rows = parseInternals(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].courseCode, '24CS2201');
  assert.deepEqual(
    rows[0].components.map((c) => [c.name, c.marks]),
    [
      ['Mid Term', '18'],
      ['Assignment', '8'],
    ],
  );
});

test('sealed tokens round-trip, reject tampering and expire', () => {
  process.env.SESSION_SECRET = 'a'.repeat(64);
  const t = sealSession({ hello: 'world', exp: Date.now() + 60_000 });
  assert.equal(unsealSession<{ hello: string }>(t)?.hello, 'world');
  const bad = t.slice(0, -2) + (t.at(-2) === 'A' ? 'B' : 'A') + t.slice(-1);
  assert.equal(unsealSession(bad), null);
  assert.equal(unsealSession(sealSession({ exp: Date.now() - 1 })), null);
});


/* ------------------------------------------------------------------ */
/* The class register (History)                                        */
/* ------------------------------------------------------------------ */

const COURSELIST_WITH_REGISTERS = `
<table><thead><tr><th>#</th><th>Coursecode</th><th>Coursedesc</th><th>Ltps</th><th>Total Conducted</th><th>Total Attended</th><th>Attendance Register</th></tr></thead>
<tbody>
  <tr data-key="0"><td>1</td><td>24CS2203</td><td>Operating Systems</td><td>L</td><td>38</td><td>29</td>
    <td><a href="/index.php?r=studentattendance%2Fstudentdailyattendance%2Fgetindicregister&amp;id=abc123">Register</a></td></tr>
  <tr data-key="1"><td>2</td><td>24CS2203</td><td>Operating Systems</td><td>T</td><td>11</td><td>9</td>
    <td><a href="/index.php?r=studentattendance%2Fstudentdailyattendance%2Fgetindicregister&amp;id=def456">Register</a></td></tr>
</tbody></table>`;

test('register links: one per course and component, with the ERP path kept', () => {
  const links = parseRegisterLinks(COURSELIST_WITH_REGISTERS);
  assert.equal(links.length, 2);
  assert.deepEqual(
    links.map((l) => [l.code, l.component]),
    [
      ['24CS2203', 'L'],
      ['24CS2203', 'T'],
    ],
  );
  assert.match(links[0].href, /getindicregister&id=abc123$/);
});

const REGISTER_PAGE = `
<div class="card-header">Course Code: <strong>OPERATING SYSTEMS</strong> - <strong>L</strong></div>
<table><thead><tr>
  <th>Coursecode</th><th>Coursedesc</th><th>Student Uni Id</th><th>Student Name</th><th>Ltps</th>
  <th>Total Conducted</th><th>Total Attended</th><th>Total Absent</th><th>Tcbr</th><th>Percentage</th>
  <th>Weighted Percentage</th><th>09/11/26 H 1</th><th>09/11/26 H 2</th><th>10/11/26 H 5</th>
</tr></thead><tbody><tr data-key="0">
  <td>24CS2203</td><td>OPERATING SYSTEMS</td><td>9900000001</td><td>TEST STUDENT</td><td>L</td>
  <td>3</td><td>2</td><td>1</td><td>0</td><td>67%</td><td>50%</td><td>P</td><td>A</td><td>P</td>
</tr></tbody></table>`;

test('register: each class column becomes a dated, period-marked record', () => {
  const rows = parseRegister(REGISTER_PAGE, '24CS2203', 'L');
  assert.deepEqual(rows, [
    { date: '2026-11-09', code: '24CS2203', period: '1', component: 'L', present: true },
    { date: '2026-11-09', code: '24CS2203', period: '2', component: 'L', present: false },
    { date: '2026-11-10', code: '24CS2203', period: '5', component: 'L', present: true },
  ]);
  // Unknown markup yields nothing rather than throwing.
  assert.deepEqual(parseRegister('<table></table>', 'X', 'L'), []);
});

/* ------------------------------------------------------------------ */
/* Fee orders and receipts (Payments)                                  */
/* ------------------------------------------------------------------ */

const FEE_ORDERS_PAGE = `
<table class="table"><thead><tr><th>#</th><th>Order Number</th><th>Academic Year</th><th>Semester</th>
<th>Pay-Study Year</th><th>Head</th><th>Sub Head</th><th>Gateway Name</th><th>Currency</th><th>Amount</th>
<th>Order date</th><th>Pay Status</th><th>Gateway Ref No</th><th></th></tr></thead>
<tbody>
  <tr data-key="3075698"><td>1</td><td>SBI:P-96539:T-1793586750</td><td>2026-2027</td><td>Even Sem</td><td>2</td>
    <td>TUITION FEE</td><td>Semester-2 Tuition Fee</td><td>ePay</td><td>INR</td><td>45000</td><td>2026-11-02</td>
    <td>success</td><td>0255910414</td>
    <td><a href="/index.php?r=feepayments%2Fstudentfeeorderdetailsinfo%2Fview&amp;id=tok1">View</a>
        <a href="/index.php?r=feepayments%2Fstudentfeeorderdetailsinfo%2Ffee_receipt&amp;id=tok1">Receipt</a></td></tr>
</tbody></table>`;

test('fee orders: every column the ERP prints, and the receipt link', () => {
  const [order] = parseFeeOrders(FEE_ORDERS_PAGE);
  assert.deepEqual(order, {
    orderNo: 'SBI:P-96539:T-1793586750',
    academicYear: '2026-2027',
    semester: 'Even Sem',
    head: 'TUITION FEE',
    subHead: 'Semester-2 Tuition Fee',
    gateway: 'ePay',
    currency: 'INR',
    amount: 45000,
    orderDate: '2026-11-02',
    status: 'success',
    gatewayRef: '0255910414',
    receiptHref: '/index.php?r=feepayments%2Fstudentfeeorderdetailsinfo%2Ffee_receipt&id=tok1',
  });
  assert.deepEqual(parseFeeOrders('<table><tbody></tbody></table>'), []);
});

/** One page of the real grid's markup: 20 orders a page, the summary above, the pager below. */
const feeOrdersPage = (summary: string, orders: string[], pager: string) => `
<div id="w0" class="grid-view"><div class="summary">${summary}</div>
<table class="table"><thead><tr><th>#</th><th>Order Number</th><th>Academic Year</th><th>Semester</th><th>Pay-Study Year</th>
<th>Head</th><th>Sub Head</th><th>Gateway Name</th><th>Currency</th><th>Amount</th><th>Order date</th><th>Pay Status</th>
<th>Gateway Ref No</th><th></th></tr></thead><tbody>
${orders.map((no, i) => `<tr data-key="${i}"><td>${i + 1}</td><td>${no}</td><td>2025-2026</td><td>Odd Sem</td><td>1</td><td>TUITION FEE</td><td>Semester-1 Tuition Fee</td><td>CCAVENUE</td><td>INR</td><td>1000</td><td>2025-12-10</td><td>success</td><td>1</td><td></td></tr>`).join('')}
</tbody></table>${pager}</div>`;

const PAGER_P1 = `<ul class="pagination"><li class="prev disabled"><span>&laquo;</span></li>
<li class="active"><a href="/index.php?r=feepayments%2Fstudentfeeorderdetailsinfo%2Fmy_fee_orders&amp;page=1" data-page="0">1</a></li>
<li><a href="/index.php?r=feepayments%2Fstudentfeeorderdetailsinfo%2Fmy_fee_orders&amp;page=2" data-page="1">2</a></li>
<li class="next"><a href="/index.php?r=feepayments%2Fstudentfeeorderdetailsinfo%2Fmy_fee_orders&amp;page=2" data-page="1">&raquo;</a></li></ul>`;

test('fee orders: the grid\'s page count, from its summary or else its pager', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => `HDF:P-1:T-${100 + i}`);
  // 26 orders at 20 a page: two pages.
  assert.equal(gridPageCount(feeOrdersPage('Showing <b>1-20</b> of <b>26</b> items.', twenty, PAGER_P1)), 2);
  assert.equal(gridPageCount(feeOrdersPage('Showing <b>1-20</b> of <b>1,041</b> items.', twenty, '')), 53);
  // Everything on one page: no pager, and a summary without a range.
  assert.equal(gridPageCount(feeOrdersPage('Showing <b>1-6</b> of <b>6</b> items.', twenty.slice(0, 6), '')), 1);
  assert.equal(gridPageCount(feeOrdersPage('Total <b>6</b> items.', twenty.slice(0, 6), '')), 1);
  // No summary: the highest page the pager links to.
  assert.equal(gridPageCount(feeOrdersPage('', twenty, PAGER_P1)), 2);
  assert.equal(gridPageCount('<p>Not a grid</p>'), 1);
});

test('fee orders: every page read as one list, page 1 first, an order on two pages once', () => {
  const p1 = feeOrdersPage('Showing <b>1-2</b> of <b>3</b> items.', ['A-3', 'A-2'], PAGER_P1);
  // A new order came in between the two reads, pushing A-2 onto page 2 as well.
  const p2 = feeOrdersPage('Showing <b>3-4</b> of <b>4</b> items.', ['A-2', 'A-1'], '');
  assert.deepEqual(parseFeeOrderPages([p1, p2]).map((o) => o.orderNo), ['A-3', 'A-2', 'A-1']);
  assert.deepEqual(parseFeeOrderPages([]), []);
});

const RECEIPT_PAGE = `
<table class="table" id="t1"><tr>
  <td><p>Univ.Reg.Number :  <b> 9900000001 </b></p><p>Name Of Candidate : <b>TEST STUDENT</b></p></td>
  <td><p>Program : <b>Btech CSE</b></p><p>Mobile No : <b>9000000000</b></p></td>
</tr></table>
<table id="t2" class="table"><tr><th class="text-start">Receipt No : SBI:P-96539:T-1793586750</th>
  <th class="text-end">Date : 02-11-2026</th></tr></table>
<table id="t3" class="table"><tr><th>S.NO</th><th>Account Head </th><th>Amount (INR)</th></tr>
  <tr><td>1</td><td>TUITION_FEE-Semester-2_Tuition_Fee</td><td class="text-end pe-3">45000</td></tr>
  <tr><td>2</td><td>Transport-Bus_Fee</td><td class="text-end pe-3">5000</td></tr>
  <tr><td colspan="3" class="text-end pe-3"> <b> Total : 50000 </b></td></tr></table>
<table id="t4" width="100%"><tr><td class="alert">In Words : *** FIFTY THOUSANDS RUPEES ONLY ***.</td></tr>
  <tr><td>This is a Computer Generated Receipt. No signature is Required . Generated On . 2026-11-12 02:11:42</td></tr></table>`;

test('receipt: candidate block, account heads, total, words and the generated note', () => {
  const r = parseFeeReceipt(RECEIPT_PAGE);
  assert.ok(r);
  assert.equal(r.receiptNo, 'SBI:P-96539:T-1793586750');
  assert.equal(r.date, '02-11-2026');
  assert.equal(r.universityId, '9900000001');
  assert.equal(r.candidate, 'TEST STUDENT');
  assert.equal(r.program, 'Btech CSE');
  assert.deepEqual(r.lines, [
    { head: 'TUITION_FEE-Semester-2_Tuition_Fee', amount: 45000 },
    { head: 'Transport-Bus_Fee', amount: 5000 },
  ]);
  assert.equal(r.total, 50000);
  assert.equal(r.inWords, '*** FIFTY THOUSANDS RUPEES ONLY ***.');
  assert.equal(r.generatedAt, '2026-11-12 02:11:42');
  assert.equal(parseFeeReceipt('<p>nothing</p>'), null);
});


test('feedback answers: the ERP option by its label, else the one in the same place on the scale', () => {
  const q = (field: string, labels: string[]) => ({ text: field, field, options: labels.map((label, i) => ({ label, value: `${field}:::${i + 1}` })) });
  const form: FeedbackForm = {
    action: '/index.php?r=feedback%2Ffeedbackstudentresultinfo%2Fsavestudentfeedback',
    fields: [['_csrf', 't'], ['A[0]', ''], ['A[1]', '']],
    questions: [q('A[0]', ['Excellent', 'Very good', 'Good', 'Satisfactory', 'Unsatisfactory']), q('A[1]', ['Outstanding', 'Very Good', 'Fine', 'Fair', 'Poor'])],
  };
  const pick = (answer: string) => answeredFields(form, answer).picked.map((p) => p.answer);
  assert.deepEqual(pick('Excellent'), ['Excellent', 'Outstanding']);
  assert.deepEqual(pick('Very good'), ['Very good', 'Very Good'], 'labels match whatever their case');
  assert.deepEqual(pick('Good'), ['Good', 'Fine']);
  assert.deepEqual(pick('Satisfactory'), ['Satisfactory', 'Fair']);
  assert.deepEqual(pick('Unsatisfactory'), ['Unsatisfactory', 'Poor']);
  // The chosen radio goes right after its blank hidden twin, which PHP then overrides.
  assert.deepEqual(answeredFields(form, 'Unsatisfactory').fields, [['_csrf', 't'], ['A[0]', ''], ['A[0]', 'A[0]:::5'], ['A[1]', ''], ['A[1]', 'A[1]:::5']]);
  assert.equal(cleanAnswer('nonsense'), 'Good');
  assert.equal(cleanAnswer(undefined), 'Good');
  assert.equal(cleanAnswer(' EXCELLENT '), 'Excellent');
  assert.deepEqual(pick('nonsense'), ['Good', 'Fine'], 'an unknown answer is Good, never Excellent');
});
