/**
 * The trimester (PBL) programme structures from KL's batch sites (lib/program.ts): reading
 * a page, matching a student's ERP courses, and the trimester's teaching weeks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cleanProgram,
  courseBatch,
  detectProgram,
  hintIsRunning,
  instructionEnd,
  lastTeachingWeekday,
  parseProgramPage,
  pblBatch,
  programRank,
  programTermLabel,
  structureCredits,
  teachingDone,
  termRank,
  trimesterEnd,
  type ProgramInfo,
} from '../lib/program';

const URL25 = 'https://y25btech.klef.in/';
const page = readFileSync(new URL('./fixtures/program-y25.html', import.meta.url), 'utf8');
const map = parseProgramPage(page, '25', URL25, new Date('2026-12-12T00:00:00Z'))!;
const maps = { '25': map };

test('a programme page: every branch’s PBL courses with their trimesters, and the plans’ twelve weeks', () => {
  assert.ok(map);
  assert.equal(map.batch, '25');
  assert.equal(map.url, URL25);
  assert.equal(map.fetchedAt, '2026-12-12T00:00:00.000Z');
  assert.equal(map.weeks, 12);
  assert.deepEqual(Object.keys(map.branches), ['CSE', 'ECE']);
  assert.deepEqual(map.branches.CSE['25CS2205E'], ['T05'], 'Advanced Object Oriented Programming');
  assert.deepEqual(map.branches.CSE['25UC1203E'], ['T01']);
  // Placeholders (elective slots, language levels) are not course codes; regular-mode codes have no E.
  assert.equal(map.branches.CSE['FLP-2'], undefined);
  assert.equal(Object.keys(map.branches.CSE).some((c) => !c.endsWith('E')), false);
});

test('every course’s credits, PBL and regular, from every branch; elective slots are not courses', () => {
  const cr = map.credits!;
  assert.equal(cr['25CS2104E'], 4, 'Operating Systems And Systems Programming');
  assert.equal(cr['25SC1104E'], 3.5);
  assert.equal(cr['25SC1105E'], 4.5);
  assert.equal(cr['25EC2104E'], 4, 'an ECE-only course is read too');
  assert.equal(cr['25MT1002'], 4, 'a regular-mode course (no E)');
  assert.equal(cr['FLP-1'], undefined);
  assert.equal(cr['VAC-1'], undefined);
  // A code two lists credit differently is nobody's guess.
  const clash = parseProgramPage(
    '<script>const APP_DATA = {"programs": {"CSE": {"pbl_courses": [{"code": "25CS2205E", "term": "T05", "cr": 4}, {"code": "25CS2206E", "term": "T05", "cr": 3}]}, "ECE": {"pbl_courses": [{"code": "25CS2205E", "term": "T05", "cr": 3}, {"code": "25CS2206E", "term": "T05", "cr": 3}]}}};</script>',
    '25',
    URL25,
  );
  assert.deepEqual(clash?.credits, { '25CS2206E': 3 });
});

test('credits are looked up in each code’s own batch; codes no site lists are left out', () => {
  assert.equal(courseBatch(' 25cs2104e '), '25');
  assert.equal(courseBatch('24CS2203'), '24');
  assert.equal(courseBatch('VAC-1'), null);
  assert.deepEqual(structureCredits(['25CS2104E', '25FL2112E', '24CS2203', 'VAC-1'], maps), { '25CS2104E': 4 });
  // A copy stored before credits were read has none to give.
  assert.deepEqual(structureCredits(['25CS2104E'], { '25': { ...map, credits: undefined } }), {});
});

test('a page without the data, or with broken data, reads as nothing', () => {
  assert.equal(parseProgramPage('<html><body>Maintenance</body></html>', '25', URL25), null);
  assert.equal(parseProgramPage('<script>const APP_DATA = {"programs": {"CSE": {"pbl_courses": [</script>', '25', URL25), null);
  assert.equal(parseProgramPage('<script>const APP_DATA = {"programs": {}};</script>', '25', URL25), null);
  // Braces inside strings don't end the object early.
  const tricky = '<script>const APP_DATA = {"note": "a } and a {", "programs": {"CSE": {"pbl_courses": [{"code": "25CS2205E", "term": "T05"}]}}};</script>';
  assert.deepEqual(parseProgramPage(tricky, '25', URL25)?.branches, { CSE: { '25CS2205E': ['T05'] } });
});

test('a trimester student is told apart by their course codes; the branch and trimester by the structure', () => {
  // Y25 CSE, trimester 5 (Even Sem 2026-2027): the courses the ERP lists, plus a 0-credit practicum.
  const mine = ['25CS2205E', '25CS2206E', '25CS2208E', '25CS2207E', '25UC0032E'];
  assert.equal(pblBatch(mine), '25');
  const p = detectProgram(mine, maps)!;
  assert.deepEqual(p, { batch: '25', mode: 'pbl', branch: 'CSE', term: 'T05', trimester: 5, weeks: 12, source: URL25 });
  assert.equal(programTermLabel(p), 'Year 2 · Trimester 2 (T05)');
  assert.equal(programRank(mine, maps), 5);
  // Semester (regular) students: codes without the E. One PBL elective doesn't make a trimester student.
  assert.equal(detectProgram(['24CS2201', '24CS2202', '24MT2005'], maps), null);
  assert.equal(pblBatch(['24CS2201', '24CS2202', '25CS2205E']), null);
  // Without the structure the codes still say "trimester", just not which one.
  const bare = detectProgram(mine, {})!;
  assert.deepEqual([bare.batch, bare.branch, bare.term, bare.source], ['25', null, null, null]);
  // A batch whose site isn't known: Y26 codes against Y25's structure find nothing.
  assert.equal(detectProgram(['26CS2202E', '26CS2203E'], maps)?.term, null);
});

test('trimesters and summer terms in teaching order', () => {
  assert.equal(termRank('T01'), 1);
  assert.equal(termRank('T12'), 12);
  assert.equal(termRank('1S'), 3.5);
  assert.equal(termRank('2S'), 6.5);
  assert.equal(termRank('T13'), null);
  assert.equal(termRank('S01'), null, 'a regular semester tag is not a trimester');
  assert.equal(programTermLabel({ ...detectProgram(['25CS2205E'], maps)!, term: '2S', trimester: null }), 'Summer term after year 2');
});

test('a stored programme is read back defensively', () => {
  const p: ProgramInfo = { batch: '25', mode: 'pbl', branch: 'CSE', term: 'T05', trimester: 5, weeks: 12, source: URL25 };
  assert.deepEqual(cleanProgram(p), p);
  assert.deepEqual(cleanProgram({ ...p, trimester: 9, weeks: 400 }), { ...p, weeks: 12 }, 'the trimester follows the term, weeks stay sane');
  assert.equal(cleanProgram({ ...p, mode: 'regular' }), null);
  assert.equal(cleanProgram({ ...p, batch: '2025' }), null);
  assert.equal(cleanProgram(null), null);
  assert.equal(cleanProgram({ ...p, source: 'javascript:alert(1)' })?.source, null);
});

const T05: ProgramInfo = { batch: '25', mode: 'pbl', branch: 'CSE', term: 'T05', trimester: 5, weeks: 12, source: URL25 };
/** Class dates: one Monday-to-Saturday week per entry, starting on these Mondays. */
const weeksFrom = (mondays: string[]) =>
  mondays.flatMap((m) => [0, 2, 5].map((d) => new Date(Date.parse(`${m}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10)));

test('the end of a trimester: its twelve teaching weeks, counted from the registers', () => {
  // Classes in the weeks of 2, 9, 16 and 23 Nov; 30 Nov (sem-in exams) had none; then 7 Dec.
  const dates = weeksFrom(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-12-07']);
  // Saturday 12 Dec: five weeks done, seven to come from the week of 14 Dec; the seventh ends Sat 30 Jan.
  const e = trimesterEnd(T05, dates, '2026-12-12')!;
  assert.deepEqual(e, { day: '2027-01-30', done: 5, weeks: 12, over: false });
  // A saved holiday covering a whole week pushes it a week later; a single day off doesn't.
  const winter = [{ id: 'w', from: '2026-12-28', to: '2027-01-02', name: 'Winter break' }];
  assert.equal(trimesterEnd(T05, dates, '2026-12-12', { holidays: winter })!.day, '2027-02-06');
  const oneDay = [{ id: 's', from: '2027-01-14', to: '2027-01-14', name: 'Sankranti' }];
  assert.equal(trimesterEnd(T05, dates, '2026-12-12', { holidays: oneDay })!.day, '2027-01-30');
  // A timetable that stops on Friday ends the trimester on a Friday.
  assert.equal(trimesterEnd(T05, dates, '2026-12-12', { lastWeekday: 5 })!.day, '2027-01-29');
  // On Monday of a week with nothing marked yet, that week is the next teaching week.
  assert.equal(trimesterEnd(T05, dates, '2026-12-14')!.day, '2027-01-30');
  // Records dated after "today" don't count yet.
  assert.equal(trimesterEnd(T05, dates, '2026-11-10')!.done, 2);
});

test('the end of a trimester whose teaching weeks are all behind it is its last class', () => {
  const mondays = Array.from({ length: 12 }, (_, i) => new Date(Date.parse('2026-11-02T00:00:00Z') + i * 7 * 86_400_000).toISOString().slice(0, 10));
  const dates = weeksFrom(mondays);
  const e = trimesterEnd(T05, dates, '2027-01-31')!;
  assert.equal(e.over, true);
  assert.equal(e.done, 12);
  assert.equal(e.day, dates[dates.length - 1]);
  assert.equal(teachingDone(T05, dates, '2027-01-31'), true);
  assert.equal(teachingDone(T05, dates.slice(0, 30), '2027-01-31'), false);
  assert.equal(teachingDone(null, dates, '2027-01-31'), false, 'a semester student never is');
});

test('the twelfth week is still teaching while it runs: its first class doesn’t end the trimester', () => {
  const mondays = Array.from({ length: 12 }, (_, i) => new Date(Date.parse('2026-11-02T00:00:00Z') + i * 7 * 86_400_000).toISOString().slice(0, 10));
  // Week 12 (Mon 25 Jan) has only its Monday recorded, and it is Monday.
  const dates = [...weeksFrom(mondays.slice(0, 11)), '2027-01-25'];
  const e = trimesterEnd(T05, dates, '2027-01-25')!;
  assert.deepEqual(e, { day: '2027-01-30', done: 12, weeks: 12, over: false });
  assert.equal(trimesterEnd(T05, dates, '2027-01-25', { lastWeekday: 5 })!.day, '2027-01-29');
});

test('a week whose every class day is a holiday doesn’t count, even with class-free weekdays not saved', () => {
  const dates = weeksFrom(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-12-07']);
  // Classes on Mon, Wed, Sat only; Mon, Wed and Sat of the week of 28 Dec are saved holidays.
  const off = ['2026-12-28', '2026-12-30', '2027-01-02'].map((d, i) => ({ id: `h${i}`, from: d, to: d, name: 'Off' }));
  assert.equal(trimesterEnd(T05, dates, '2026-12-12', { holidays: off })!.day, '2027-01-30', 'Tue/Thu/Fri unsaved: counts without the timetable');
  assert.equal(trimesterEnd(T05, dates, '2026-12-12', { holidays: off, weekdays: [1, 3, 6] })!.day, '2027-02-06');
});

test('no estimate for a semester student, a summer term, or a term with no class yet', () => {
  const dates = weeksFrom(['2026-11-02']);
  assert.equal(trimesterEnd(null, dates, '2026-11-10'), null);
  assert.equal(trimesterEnd({ ...T05, term: '2S', trimester: null }, dates, '2026-11-10'), null);
  assert.equal(trimesterEnd(T05, [], '2026-11-10'), null);
});

test('the last instruction day in use: picked and ahead, else the estimate, else ask for it', () => {
  const dates = weeksFrom(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-12-07']);
  const today = '2026-12-12';
  assert.deepEqual(
    { ...instructionEnd({ saved: '2027-02-05', program: T05, classDates: dates, today }), estimate: null },
    { day: '2027-02-05', source: 'saved', estimate: null, expired: null },
  );
  const est = instructionEnd({ saved: null, program: T05, classDates: dates, today });
  assert.deepEqual([est.day, est.source], ['2027-01-30', 'estimate']);
  // Last term's day has passed: the trimester's estimate takes over.
  const old = instructionEnd({ saved: '2026-10-24', program: T05, classDates: dates, today });
  assert.deepEqual([old.day, old.source, old.expired], ['2027-01-30', 'estimate', '2026-10-24']);
  // Anyone else: nothing known, so the app asks.
  assert.deepEqual(instructionEnd({ saved: null, program: null, classDates: dates, today }), { day: null, source: 'none', estimate: null, expired: null });
  assert.deepEqual(instructionEnd({ saved: '2026-10-24', program: null, classDates: dates, today }).expired, '2026-10-24');
});

test('the last teaching weekday of a timetable', () => {
  assert.equal(lastTeachingWeekday([{ day: 'Mon', periods: [1] }, { day: 'Fri', periods: [1] }]), 5);
  assert.equal(lastTeachingWeekday([{ day: 'Sat', periods: [1] }, { day: 'Mon', periods: [1] }]), 6);
  assert.equal(lastTeachingWeekday([{ day: 'Sat', periods: [] }, { day: 'Thu', periods: [1] }]), 4);
  assert.equal(lastTeachingWeekday([]), 6);
});

test('the shown term is still running: recent classes, and for a trimester, teaching weeks left', () => {
  const now = new Date('2026-12-12T06:00:00Z');
  const recent = [{ date: '2026-12-11' }];
  assert.equal(hintIsRunning({ classes: recent, program: null }, now), true);
  assert.equal(hintIsRunning({ classes: [{ date: '2026-10-01' }], program: null }, now), false);
  assert.equal(hintIsRunning({ classes: recent, program: T05 }, now), true);
  const mondays = Array.from({ length: 12 }, (_, i) => new Date(Date.parse('2026-09-21T00:00:00Z') + i * 7 * 86_400_000).toISOString().slice(0, 10));
  const twelve = weeksFrom(mondays).filter((d) => d <= '2026-12-11').map((date) => ({ date }));
  assert.equal(hintIsRunning({ classes: twelve, program: T05 }, now), false, 'every teaching week done: look for the next trimester');
  assert.equal(hintIsRunning({ classes: twelve, program: null }, now), true, 'a semester student keeps the ten-day rule');
});
