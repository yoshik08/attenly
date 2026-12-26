/**
 * Parsers for the on-demand ERP pages (lib/erp/records-parse.ts), on synthetic HTML
 * in the shapes the real ERP serves (header quirks included: "Due Payment",
 * "Semester Name", a shifted counselling header, "Co1" columns, "<b>69</b> items").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  partLabel,
  partMarks,
  circularDocumentHref,
  feeLedgerHref,
  parseBusSeats,
  parseCirculars,
  parseComponentMarks,
  parseCounselling,
  parseCourseClasses,
  parseDues,
  parseFeeLedger,
  parseFormTerms,
  parseIdentity,
  parseInternalLinks,
  parsePaperQuestions,
  parseProfile,
  parseReceiptList,
  parseSeating,
  paperScanHref,
} from '../lib/erp/records-parse';

const grid = (headers: string[], rows: (string | number)[][]) =>
  `<table class="table"><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${
    rows.length
      ? rows.map((r) => `<tr data-key="0">${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')
      : `<tr><td colspan="${headers.length}"><div class="empty">No results found.</div></td></tr>`
  }</tbody></table>`;

const TOPBAR = `<ul class="navbar-nav"><li><div><b>NAME: </b></div><div>ASHA RANI</div><hr></li><li><div><b>Roll No: </b></div><div> 2500000001</div></li><li><div><b>Department: </b></div><div>1073 - KLBCH - Department of computer science and Engineering -1</div></li><li><form action="/index.php?r=site%2Flogout"></form></li></ul>`;

test('identity comes from the top bar; the department loses its codes', () => {
  assert.deepEqual(parseIdentity(TOPBAR), { name: 'ASHA RANI', universityId: '2500000001', department: 'Computer Science and Engineering' });
});

test('profile keeps academic fields and leaves personal ones out', () => {
  const html = `${TOPBAR}<table><tbody><tr><td> Admission Date </td><td><label>: 04-08-2025</label></td></tr><tr><td> Date Of Birth </td><td><label>: 01-01-2007</label></td></tr><tr><td> Regulation</td><td><label>: R25</label></td></tr><tr><td> Program </td><td><label>: UG</label></td></tr></tbody></table>`;
  const p = parseProfile(html);
  assert.equal(p.admissionDate, '04-08-2025');
  assert.equal(p.regulation, 'R25');
  assert.equal(p.program, 'UG');
  assert.equal(p.name, 'ASHA RANI');
  assert.equal(JSON.stringify(p).includes('2007'), false);
});

test('bus seats by header', () => {
  const html = grid(
    ['#', 'Ref.No', 'Campus', 'Academic Year', 'Semester', 'University Id', 'Name', 'Bus Name', 'Bus Desc', 'Seat No', 'Bus Shift', 'Route-Stage', 'Total Bus/Stage Fee', 'Fee Collection Type'],
    [[1, 22, 'KLBCH', '2026-2027', 'Odd Sem', 'x', 'y', '408', 'B CAMPUS ROUTE NO 8', '47', 'General Shift', 'B CAMPUS ROUTE NO 8 (MOTI NAGAR) - MOTI NAGAR', 'Rs.50000', 'Yearly(10 Months)']],
  );
  const [b] = parseBusSeats(html);
  assert.equal(b.bus, '408');
  assert.equal(b.seat, '47');
  assert.equal(b.fee, 50000);
  assert.equal(b.academicYear, '2026-2027');
});

test('counselling diary: shifted headers, newest first, "-" problems dropped', () => {
  const html = grid(
    ['#', 'Ref.No', 'Academic Year', 'Semester Name', 'Employee Name', 'Teacher Mobileno', 'Employee Id', 'University Id', 'Student Year Of Study', 'Counselling Category', 'Interaction With', 'Student / Parent Problem if any', 'Counsellor Remarks', 'Date of Counselling'],
    [
      [1, 1, '2026-2027', 'Odd Sem', 'A TEACHER', '', 1, 'x', 2, 'Academic', 'Student', '-', 'Older note.', '2026-09-11'],
      [2, 2, '2026-2027', 'Even Sem', 'A TEACHER', '', 1, 'x', 2, 'Academic', 'Parent', 'Low attendance', 'Called home.', '2026-11-13'],
    ],
  );
  const notes = parseCounselling(html);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].date, '2026-11-13');
  assert.equal(notes[0].with, 'Parent');
  assert.equal(notes[0].semester, 'Even Sem');
  assert.equal(notes[0].counsellor, 'A TEACHER');
  assert.equal(notes[0].problem, 'Low attendance');
  assert.equal(notes[1].problem, '');
});

test('fee ledger: "Due Payment" column, multi-part receipt numbers, overpayment as negative due', () => {
  const html = grid(
    ['#', 'Academic Year', 'Year Of Study', 'Semester', 'Total Amount Without Concession', 'Total Concession Amount', 'To Pay', 'Paid', 'Due Payment', 'Receipt Details'],
    [[2, '2025-2026', 1, 2, 155000, 10000, 145000, 150000, -5000, 'Order Date:2025-12-27::Receipt No:HDF:P-96539:T-1766822044::Transaction Amount:1<br>,Order Date:2025-12-27::Receipt No:SBI:P-96539:T-1766822167::Transaction Amount:144999']],
  );
  const [row] = parseFeeLedger(html);
  assert.equal(row.toPay, 145000);
  assert.equal(row.paid, 150000);
  assert.equal(row.due, -5000);
  assert.deepEqual(row.receipts.map((r) => r.receiptNo), ['HDF:P-96539:T-1766822044', 'SBI:P-96539:T-1766822167']);
  assert.deepEqual(row.receipts.map((r) => r.amount), [1, 144999]);
});

test('receipt lists split on each order', () => {
  assert.equal(parseReceiptList('Order Date:2025-08-04::Receipt No:KL-2505322:1754313349::Transaction Amount:95000').length, 1);
  assert.equal(parseReceiptList('').length, 0);
});

test('dues keep only what is owed', () => {
  const head = ['#', 'Sem Fee Due', 'Hostel Fee Due', 'Transport Fee Due', 'Fine Due'];
  assert.deepEqual(parseDues(grid(head, [[1, 0, 0, 0, -45000]])), []);
  assert.deepEqual(parseDues(grid(head, [[1, 45000, 0, 1200, -5]])), [
    { label: 'Sem Fee', amount: 45000 },
    { label: 'Transport Fee', amount: 1200 },
  ]);
});

test('the fee ledger link comes from the menu, with or without &amp;', () => {
  assert.equal(feeLedgerHref('<a href="/index.php?r=feepayments%2Ffeereports%2Fstudent_fee_dues&id=ab%2Fc">x</a>'), '/index.php?r=feepayments%2Ffeereports%2Fstudent_fee_dues&id=ab%2Fc');
  assert.equal(feeLedgerHref('<a href="/index.php?r=feepayments%2Ffeereports%2Fstudent_fee_dues&amp;id=z">x</a>'), '/index.php?r=feepayments%2Ffeereports%2Fstudent_fee_dues&id=z');
  assert.equal(feeLedgerHref('<p>none</p>'), null);
});

test('circulars: total from the summary, documents by id', () => {
  const html = `<div class="summary">Showing <b>1-2</b> of <b>69</b> items.</div>${grid(
    ['#', 'CircularID', 'Circular Subject', 'Circular Note', 'Createon', ''],
    [
      [1, '38296', 'Workshop – Reg.', '', '2026-11-17 12:52:29', '<a href="/index.php?r=registraroffice%2Fregistrarofficecircularsvisibilitylistinfo%2Fcircular_documents&amp;id=k1">v</a>'],
      [2, '38286', 'Webinar – Reg.', '', '2026-11-13 16:23:07', ''],
    ],
  )}`;
  const { circulars, total } = parseCirculars(html);
  assert.equal(total, 69);
  assert.deepEqual(circulars.map((c) => [c.id, c.hasDocument]), [['38296', true], ['38286', false]]);
  assert.equal(circularDocumentHref(html, '38296'), '/index.php?r=registraroffice%2Fregistrarofficecircularsvisibilitylistinfo%2Fcircular_documents&id=k1');
  assert.equal(circularDocumentHref(html, '38286'), null);
});

test('exam rooms; an empty grid is no rooms', () => {
  const head = ['#', 'Ref.Id', 'Exam Date', 'Exam Type', 'Exam Slot', 'Student University Id', 'Course Code', 'Room No', 'Createon'];
  assert.deepEqual(parseSeating(grid(head, [])), []);
  assert.deepEqual(parseSeating(grid(head, [[1, 1, '2026-11-24', 'Mid-Term', 'FN', 'x', '24CS2201', 'C-204', '']])), [
    { date: '2026-11-24', examType: 'Mid-Term', slot: 'FN', courseCode: '24CS2201', room: 'C-204' },
  ]);
});

test('internals: component links per course, then each component\'s marks', () => {
  const list = grid(
    ['#', 'Academic Year', 'Semester', 'Course Code', 'course Name', 'Evaluation Components'],
    [[1, '2026-2027', 'Odd Sem', '25CS2103E', 'DATA STRUCTURES', '<br><a class="crudjax3" href="/index.php?r=examsection%2Fexamstudentcourseinternalsummativeqpwisemarksinfo%2Findex_student_marks&amp;id=a">Mid-Term Examination (Descriptive)</a><br><a href="/index.php?r=examsection%2Fexamstudentcourseinternalformativecowisemarksinfo%2Findex_student_marks&amp;id=b">Project Continuous Evaluation</a>']],
  );
  const [c] = parseInternalLinks(list);
  assert.equal(c.code, '25CS2103E');
  assert.deepEqual(c.components.map((x) => x.name), ['Mid-Term Examination (Descriptive)', 'Project Continuous Evaluation']);
  assert.match(c.components[1].href, /formativecowise.*id=b$/);

  const head = (parts: string[]) => ['Sno', 'Coursecode', 'Coursedesc', 'Remarks', 'Student Uniid', ...parts, 'Max Marks', 'Weight', 'Total Marks', 'Weighted Marks'];
  const summative = parseComponentMarks(grid(head(['1', '2']), [[1, 'x', 'y', '', 'z', 12, 13, 100, 20, 82, 16.4]]));
  assert.deepEqual(summative, { total: 82, max: 100, weight: 20, weighted: 16.4, parts: [{ label: '1', marks: 12, undeclared: false }, { label: '2', marks: 13, undeclared: false }], remarks: '' });
  const formative = parseComponentMarks(grid(head(['Co1']), [[1, 'x', 'y', '', 'z', 13, 100, 20, 84, 16.8]]));
  assert.equal(formative?.parts[0].label, 'CO1');
  assert.equal(parseComponentMarks(grid(head(['1']), [])), null);
});

test('a paper\'s questions in order, evaluators left out', () => {
  const html = `<table><thead><tr><th>Question No's</th><th>Max. Marks</th><th>Obtained Marks</th><th>Remarks Marks</th><th>Evaluator Name</th><th>Evaluator Uniid</th></tr></thead><tbody><tr><td>2.A</td><td>5</td><td>2.5</td><td></td><td>SOMEONE</td><td>1</td></tr><tr><td>1.B</td><td>7</td><td>6.5</td><td></td><td>SOMEONE</td><td>2</td></tr><tr><td>10.A</td><td>3</td><td>1</td><td></td><td>X</td><td>3</td></tr></tbody></table>`;
  const qs = parsePaperQuestions(html);
  assert.deepEqual(qs.map((q) => q.question), ['1.B', '2.A', '10.A']);
  assert.equal(qs[0].got, 6.5);
  assert.equal(JSON.stringify(qs).includes('SOMEONE'), false);
});

test('a search form\'s terms, newest first', () => {
  const html = `<select name="DynamicModel[academicyear]"><option value="">Select</option><option value="19">2025-2026</option><option value="29">2026-2027</option></select><select name="DynamicModel[semester]"><option value="">Select</option><option value="1">Odd Sem</option><option value="2">Even Sem</option></select>`;
  assert.deepEqual(
    parseFormTerms(html).map((t) => `${t.academicyear}:${t.semesterid}`),
    ['29:2', '29:1', '19:2', '19:1'],
  );
});

test('courses tab: a class per row with faculty, the total from the summary', () => {
  const head = ['#', 'Year', 'AcademicYear', 'Semester', 'Coursecode', 'Coursedesc', 'LTPS', 'Section', 'FacultyName'];
  const html = `<div class="summary">Showing <b>1-2</b> of <b>58</b> items.</div>${grid(head, [
    [1, 2, '2026-2027', 'Odd Sem', '25CS1302E', 'DATABASE SYSTEMS', 'l', 'S-9', 'Asha Rani'],
    [2, 1, '2025-2026', 'Term3', '25CS1201E', 'FRONT END DEVELOPMENT', 'P', 'S-10', 'Ravi K'],
  ])}`;
  const { classes, total } = parseCourseClasses(html);
  assert.equal(total, 58);
  assert.equal(classes.length, 2);
  assert.deepEqual(classes[0], {
    studyYear: '2',
    academicYear: '2026-2027',
    semester: 'Odd Sem',
    code: '25CS1302E',
    title: 'DATABASE SYSTEMS',
    ltps: 'L',
    section: 'S-9',
    faculty: 'Asha Rani',
  });
  assert.equal(classes[1].semester, 'Term3');
  assert.deepEqual(parseCourseClasses(grid(head, [])).classes, []);
});

test('a booklet scan address, from the pdf.js loader', () => {
  const page = `<script>var url ="index.php?r=studentinfo/studentendexamresult/download_script_frompath&id=OTY1Mzl8eA==";
 var pdfjsLib = window['pdfjs-dist/build/pdf'];</script>`;
  assert.equal(paperScanHref(page), '/index.php?r=studentinfo/studentendexamresult/download_script_frompath&id=OTY1Mzl8eA==');
  assert.equal(
    paperScanHref('<a href="/index.php?r=studentinfo%2Fstudentendexamresult%2Fdownload_script_frompath&amp;id=abc">scan</a>'),
    '/index.php?r=studentinfo%2Fstudentendexamresult%2Fdownload_script_frompath&id=abc',
  );
  assert.equal(paperScanHref('<div id="marktable"></div>'), null);
});

test('question columns: "1 A", "1A", "1.A", "2", "Co1" — and nothing else', () => {
  assert.equal(partLabel('1 A'), '1.A');
  assert.equal(partLabel('1A'), '1.A');
  assert.equal(partLabel('1.a'), '1.A');
  assert.equal(partLabel('2'), '2');
  assert.equal(partLabel('Co1'), 'CO1');
  assert.equal(partLabel('CO 2'), 'CO2');
  for (const h of ['Max Marks', 'Weight', 'Total Marks', 'Student Uniid', 'Sno', '#', '1 AB']) assert.equal(partLabel(h), null, h);
});

test('-1 is undeclared; 0 and -2 are a wrong answer', () => {
  assert.deepEqual(partMarks('-1'), { marks: null, undeclared: true });
  assert.deepEqual(partMarks('-2'), { marks: 0, undeclared: false });
  assert.deepEqual(partMarks('0'), { marks: 0, undeclared: false });
  assert.deepEqual(partMarks('2.5'), { marks: 2.5, undeclared: false });
  assert.deepEqual(partMarks(''), { marks: null, undeclared: false });
});

test('component marks with lettered questions and a -2 (as the ERP totals them)', () => {
  const head = ['Sno', 'Coursecode', 'Coursedesc', 'Remarks', 'Student Uniid', '1 A', '1 B', '1 C', '2 A', '2 B', '2 C', '3 A', '3 B', '3 C', 'Max Marks', 'Weight', 'Total Marks', 'Weighted Marks'];
  const m = parseComponentMarks(grid(head, [[1, 'x', 'y', '', 'z', 2, 3, 2, 3, 1, 1, 2, -2, 1, 45, 20, 15, 6.667]]));
  assert.equal(m?.parts.length, 9);
  assert.deepEqual(m?.parts[7], { label: '3.B', marks: 0, undeclared: false });
  assert.deepEqual(m?.parts[0], { label: '1.A', marks: 2, undeclared: false });
  assert.equal(m?.total, 15);
  assert.equal(m?.max, 45);
  assert.equal(m?.weighted, 6.667);
});

test('question marks released before the maximum, weight and totals (-1 and "A") are added up', () => {
  const head = (...parts: string[]) => ['Sno', 'Coursecode', 'Coursedesc', 'Remarks', 'Student Uniid', ...parts, 'Max Marks', 'Weight', 'Total Marks', 'Weighted Marks'];
  const cols = head('2 C', '1 B', '3 A', '1 A', '2 B', '3 B', '1 C');
  const row = [1, 'x', 'y', '', 'z', 0, 6, 2.5, 4, -2, 5, 3];
  const MID = 'Mid-Term Examination (Descriptive)';
  const m = parseComponentMarks(grid(cols, [[...row, -1, -1, 'A', 'A']]), MID);
  assert.equal(m?.total, 20.5);
  assert.equal(m?.summed, true);
  // A mid-term is always out of 45; its weight is the course's own, so it stays unknown here.
  assert.deepEqual([m?.max, m?.weight, m?.weighted], [45, null, null]);
  // The whole mid-term paper in order; 2.A and 3.C have no column on the ERP yet.
  assert.deepEqual(
    m?.parts.map((p) => [p.label, p.undeclared ? 'undeclared' : p.marks]),
    [['1.A', 4], ['1.B', 6], ['1.C', 3], ['2.A', 'undeclared'], ['2.B', 0], ['2.C', 0], ['3.A', 2.5], ['3.B', 5], ['3.C', 'undeclared']],
  );
  // Only a mid-term has that paper.
  const other = parseComponentMarks(grid(cols, [[...row, -1, -1, 'A', 'A']]), 'Skilling Continuous Evaluation');
  assert.deepEqual([other?.parts.length, other?.total, other?.max], [7, 20.5, null]);
  // Once the ERP has the total the marks are final, whatever the paper looked like: nothing is still to come.
  const totalled = parseComponentMarks(grid(head('1 A', '1 B', '2 A', '2 B'), [[1, 'x', 'y', '', 'z', 10, 5, 8, -1, 45, 20, 23, 10.222]]), MID);
  assert.deepEqual([totalled?.parts.length, totalled?.total, totalled?.weighted, totalled?.summed], [4, 23, 10.222, undefined]);
  assert.equal(totalled?.parts.some((p) => p.undeclared), false);
  // Another format (a 1.D, or more than 45 marks) isn't forced into the nine questions or the 45.
  const other4 = parseComponentMarks(grid(head('1 A', '1 D'), [[1, 'x', 'y', '', 'z', 4, 5, -1, -1, 'A', 'A']]), MID);
  assert.deepEqual([other4?.parts.length, other4?.total, other4?.max], [2, 9, null]);
  const big = parseComponentMarks(grid(head('1 A', '2 A'), [[1, 'x', 'y', '', 'z', 25, 24, -1, -1, 'A', 'A']]), MID);
  assert.deepEqual([big?.parts.length, big?.total, big?.max], [2, 49, null]);
  // A -1 in place of the total is no total either; one the ERP did declare is kept as it is.
  assert.equal(parseComponentMarks(grid(cols, [[...row, -1, -1, -1, -1]]), MID)?.total, 20.5);
  const own = parseComponentMarks(grid(head('1', '2'), [[1, 'x', 'y', '', 'z', 4, 5, 45, 20, 10, 4.444]]));
  assert.deepEqual([own?.total, own?.summed], [10, undefined]);
  // No question declared: still not marked.
  assert.equal(parseComponentMarks(grid(head('1', '2'), [[1, 'x', 'y', '', 'z', -1, -1, -1, -1, 'A', 'A']]))?.total, null);
});

test('a booklet question marked -1 is undeclared', () => {
  const html = `<table><thead><tr><th>Question No's</th><th>Max. Marks</th><th>Obtained Marks</th></tr></thead><tbody><tr><td>1.A</td><td>5</td><td>0</td></tr><tr><td>1.B</td><td>7</td><td>-1</td></tr></tbody></table>`;
  assert.deepEqual(parsePaperQuestions(html), [
    { question: '1.A', max: 5, got: 0, undeclared: false },
    { question: '1.B', max: 7, got: null, undeclared: true },
  ]);
});

/* My CGPA as the ERP prints it: the totals above the list, each row's View link, and a View page. */
import { parseCgpaSummary, parseGradeDetail, parseGradeRefs } from '../lib/erp/records-parse';

const MY_CGPA = `<div class="exam-student-course-external-total-consolidated-marks-info-index">
<h4 class="redflag">SEM END EXAM RESULT</h4><div class="card card-body"><div id="p0">
<div class="text-primary fw-medium">  Registered Credits: 82 ,
    Result Declared Credits : 65  ,
    Obtained Credits : 65  ,
    Result Awaiting Credits : 17  , &nbsp;
 Cumulative : 568.5 </div>
<div style='color: blueviolet'> Result Not Yet Declared : 25SP2114,25FL2112E,25CS2205E </div> <br>
<div style='color: red'> Degree Attainment Requirements : Degree Requirements Not Defined by COE, Contact COE </div>
<div class="d-md-flex"><div class="badge text-bg-success fs-5">  CGPA : 8.75  </div>
<div class='d-block badge'> (This is a beta version. In case of any discrepancies please raise a ticket) </div></div>
<div id="w0"><div class="summary">Total <b>2</b> items.</div>
<table class="table table-striped table-bordered"><thead>
<tr><th>#</th><th>University Id</th><th>Student Name</th><th>Course Code</th><th>Course Name</th><th>Grade</th><th>Grade Point</th><th>Credits</th><th>Promotion </th><th>Reg Academic Year</th><th>Reg Sem</th><th class="action-column">&nbsp;</th></tr>
</thead><tbody>
<tr data-key="0"><td>1</td><td>2500000001</td><td>TEST STUDENT</td><td>25CS1201E</td><td>FRONT END DEVELOPMENT</td><td>O</td><td>10</td><td>3</td><td>P</td><td>2025-2026</td><td>Term3</td><td><a class="crudjax2" href="/index.php?r=studentinfo%2Fstudentendexamresult%2Fview&amp;id=M%CA%9E" title="View" aria-label="View"><svg></svg></a></td></tr>
<tr data-key="1"><td>2</td><td>2500000001</td><td>TEST STUDENT</td><td>25UC0034</td><td>LOGIC BUILDING PRACTICUM</td><td>P</td><td>10</td><td>0</td><td>P</td><td>2025-2026</td><td>Odd Sem</td><td></td></tr>
</tbody></table></div></div></div></div>`;

test('My CGPA: the totals, the CGPA badge and the courses not yet declared, as printed', () => {
  assert.deepEqual(parseCgpaSummary(MY_CGPA), {
    registeredCredits: 82,
    declaredCredits: 65,
    obtainedCredits: 65,
    awaitingCredits: 17,
    cumulative: 568.5,
    cgpa: 8.75,
    notDeclared: ['25SP2114', '25FL2112E', '25CS2205E'],
    degreeNote: 'Degree Requirements Not Defined by COE, Contact COE',
  });
  assert.equal(parseCgpaSummary('<table><tr><th>x</th></tr></table>'), null);
});

test('My CGPA: each row’s View link with its course, year and semester; rows without one are left out', () => {
  assert.deepEqual(parseGradeRefs(MY_CGPA), [
    { code: '25CS1201E', academicYear: '2025-2026', semester: 'Term3', href: '/index.php?r=studentinfo%2Fstudentendexamresult%2Fview&id=M%CA%9E' },
  ]);
});

test('a course’s View page: internal, external and total marks, and its fields without who the student is', () => {
  const html = `<div><h4 class="redflag">Consolidate Info</h4><table id="w0" class="table table-striped table-bordered detail-view">
<tr><th>University ID</th><td>2500000001</td></tr><tr><th>Sname</th><td>TEST  STUDENT</td></tr>
<tr><th>Acy</th><td>2025-2026</td></tr><tr><th>Sem</th><td>Term3</td></tr><tr><th>Offering Year</th><td>1</td></tr>
<tr><th>Course Code</th><td>25CS1201E</td></tr><tr><th>Course Desc</th><td>FRONT END DEVELOPMENT</td></tr>
<tr><th>Grade</th><td>O</td></tr><tr><th>Grade Point</th><td>10</td></tr><tr><th>Credits</th><td>3</td></tr>
<tr><th>Promotion Status</th><td>P</td></tr><tr><th>Internal Marks</th><td>58</td></tr><tr><th>External Marks</th><td>39</td></tr>
<tr><th>Total Marks</th><td>97</td></tr><tr><th>External Labs Status</th><td>P</td></tr><tr><th>External Labs Marks</th><td>39</td></tr>
<tr><th>External Theory Status</th><td>NA</td></tr><tr><th>External Theory Marks</th><td>0</td></tr></table></div>`;
  const d = parseGradeDetail(html)!;
  assert.equal(d.code, '25CS1201E');
  assert.equal(d.academicYear, '2025-2026');
  assert.equal(d.semester, 'Term3');
  assert.equal(d.internal, 58);
  assert.equal(d.external, 39);
  assert.equal(d.total, 97);
  assert.equal(d.fields.some(([k]) => k === 'University ID' || k === 'Sname'), false);
  assert.deepEqual(d.fields.slice(-4), [
    ['External Labs Status', 'P'],
    ['External Labs Marks', '39'],
    ['External Theory Status', 'NA'],
    ['External Theory Marks', '0'],
  ]);
  assert.equal(parseGradeDetail('<p>Not found</p>'), null);
});
