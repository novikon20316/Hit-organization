// Run: node --import tsx --test src/services/applicationSuggestionModel.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSuggestion as build, parseCvReading, parseGradesheetReading, sumCredits, type GradesheetCourse, type GradesheetReading } from './applicationSuggestionModel.js';

const course = (number: number, subject: string, grade: number | null, credits: number | null, status: GradesheetCourse['status'] = 'passed'): GradesheetCourse =>
  ({ number, subject, grade, credits, status });

const reading = (over: Partial<GradesheetReading> = {}): { ok: true; reading: GradesheetReading } => ({
  ok: true,
  reading: {
    courses: [course(1, 'אלגוריתמים', 85, 5), course(2, 'מבני נתונים', 72, 4.5), course(3, 'אנגלית', null, 2)],
    passGrade: 60,
    printedTotalCredits: null,
    printedRegisteredCredits: null,
    printedAverage: null,
    matches: [
      { prerequisiteNumber: 1, result: 'found', courseNumbers: [1] },
      { prerequisiteNumber: 2, result: 'found', courseNumbers: [2] },
    ],
    ...over,
  },
});
const need = (over = {}) => ({ prerequisites: [], requiredSkills: [] as string[], minAverageGrade: null, minCreditPoints: null, ...over });

const cvWith = (...results: Array<'shown' | 'not_shown' | 'unclear'>) => ({
  ok: true as const,
  reading: { summary: null, requirements: results.map((result, i) => ({ number: i + 1, result, evidence: result === 'shown' ? { he: 'רישיון', en: 'pilot licence' } : null })) },
});
const buildSuggestion = (r: Parameters<typeof build>[0], g: Parameters<typeof build>[1], cv: Parameters<typeof build>[2] = { ok: false, why: 'file' }) => build(r, g, cv);

test('YES when every prerequisite and minimum grade is met', () => {
  const r = buildSuggestion(need({ prerequisites: [{ subject: 'Algorithms', minGrade: 85 }, { subject: 'Data Structures' }] }), reading());
  assert.equal(r.suggestion, 'yes');
  assert.equal(r.summary.en, 'Meets the prerequisites');
  assert.match(r.summary.he, /[א-ת]/);
});

test('NO when one grade is below its minimum', () => {
  const r = buildSuggestion(need({ prerequisites: [{ subject: 'Algorithms', minGrade: 80 }, { subject: 'Data Structures', minGrade: 80 }] }), reading());
  assert.equal(r.suggestion, 'no');
  assert.deepEqual(r.reasons.map((x) => x.passed), [true, false]);
  assert.match(r.reasons[1]!.text.en, /grade 72, minimum 80/);
});

test('NO when the course is missing, failed or not finished', () => {
  const missing = reading({ matches: [{ prerequisiteNumber: 1, result: 'not_on_gradesheet', courseNumbers: [] }] });
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'X' }] }), missing).suggestion, 'no');
  for (const status of ['failed', 'in_progress'] as const) {
    const r = reading({ courses: [course(1, 'X', status === 'failed' ? 40 : null, 3, status)] });
    assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'X' }] }), r).suggestion, 'no', status);
  }
});

test('credit points are added up, without failed, repeated or unfinished courses', () => {
  const courses = [
    course(1, 'A', 90, 5), course(2, 'B', null, 2.5), course(3, 'C', 40, 4, 'failed'),
    course(4, 'D', 55, 3, 'replaced'), course(5, 'D', 80, 3), course(6, 'E', null, 6, 'in_progress'),
  ];
  assert.equal(sumCredits(courses), 10.5);
  const at = (min: number) => buildSuggestion(need({ minCreditPoints: min }), reading({ courses })).suggestion;
  assert.equal(at(10.5), 'yes');
  assert.equal(at(11), 'no');
});

test('unsure credit totals are not turned into a NO', () => {
  const min = need({ minCreditPoints: 60 });
  assert.equal(buildSuggestion(min, reading({ printedTotalCredits: 62 })).suggestion, null, 'printed total disagrees');
  assert.equal(buildSuggestion(min, reading({ courses: [course(1, 'A', 90, 55), course(2, 'B', 90, null)] })).suggestion, null, 'a row was unreadable');
  assert.equal(buildSuggestion(min, reading({ courses: [course(1, 'A', 90, null)] })).suggestion, null, 'no credits column');
  assert.equal(buildSuggestion(min, reading({ courses: [course(1, 'A', 90, null)], printedTotalCredits: 70 })).suggestion, 'yes', 'only the printed total');
});

test('average: printed one first, else weighted by credits', () => {
  const min = need({ minAverageGrade: 80 });
  assert.equal(buildSuggestion(min, reading({ printedAverage: 80 })).suggestion, 'yes');
  const r = buildSuggestion(min, reading({ courses: [course(1, 'A', 100, 1), course(2, 'B', 70, 3)] }));
  assert.equal(r.suggestion, 'no');
  assert.match(r.reasons[0]!.text.en, /77\.5/);
});

test('no YES/NO when something could not be checked, but a known failure is still NO', () => {
  const unsure = { prerequisiteNumber: 1, result: 'unsure' as const, courseNumbers: [1] };
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'X' }] }), reading({ matches: [unsure] })).suggestion, null);
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'X' }] }), reading({ matches: [] })).suggestion, null);
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'X' }], minCreditPoints: 60 }), reading({ matches: [unsure] })).suggestion, 'no');
  // An exemption can't prove a minimum grade.
  const exempt = reading({ matches: [{ prerequisiteNumber: 1, result: 'found', courseNumbers: [3] }] });
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'English', minGrade: 80 }] }), exempt).suggestion, null);
  for (const why of ['file', 'ai', 'not_gradesheet'] as const) {
    assert.equal(buildSuggestion(need({ minCreditPoints: 1 }), { ok: false, why }).suggestion, null);
  }
});

test('no requirements: YES even without a readable gradesheet', () => {
  assert.equal(buildSuggestion(need(), { ok: false, why: 'ai' }).suggestion, 'yes');
});

test('HIT sheet: the registered total is not taken as earned credits', () => {
  // 10 credits registered: 4 passed, 0-credit English, 3 failed, 3 unfinished.
  const courses = [
    course(1, 'A', 87, 2), course(2, 'קורס קהילה', null, 2), course(3, 'English', 85, 0),
    course(4, 'B', 45, 3, 'failed'), course(5, 'C', null, 3, 'in_progress'),
  ];
  const at = (min: number, registered = 10) =>
    buildSuggestion(need({ minCreditPoints: min }), reading({ courses, printedRegisteredCredits: registered })).suggestion;
  assert.equal(at(4), 'yes');
  assert.equal(at(8), 'no');
  assert.equal(at(5, 12), null, 'two credits were not read: could be enough');
  assert.equal(at(9, 12), 'no', 'even with the missing credits it is not enough');
  // No credits column: the registered total alone proves nothing.
  const none = reading({ courses: [course(1, 'A', 90, null)], printedRegisteredCredits: 122 });
  assert.equal(buildSuggestion(need({ minCreditPoints: 60 }), none).suggestion, null);
});

test('a grade below 60 is a failed course even if the AI says passed', () => {
  const r = parseGradesheetReading({
    isGradesheet: true, printedTotalCredits: null, printedRegisteredCredits: null, printedAverage: null, matches: [],
    courses: [{ number: 1, subject: 'A', grade: 59, credits: 5, status: 'passed' }, { number: 2, subject: 'B', grade: 60, credits: 4, status: 'passed' }],
  })!;
  assert.deepEqual(r.courses.map((c) => c.status), ['failed', 'passed']);
  assert.equal(sumCredits(r.courses), 4);
});

test('impossible values from the AI are not used', () => {
  const r = parseGradesheetReading({
    isGradesheet: true, printedTotalCredits: -4, printedAverage: 870,
    courses: [
      { number: 1, subject: ' A ', grade: 850, credits: -1, status: 'passed' },
      { number: 1, subject: 'dup', grade: 90, credits: 3, status: 'passed' },
      { number: 2, subject: 'B', grade: 90, credits: 3, status: 'excellent' },
    ],
    matches: [{ prerequisiteNumber: 1, result: 'found', courseNumbers: [1, 99] }],
  })!;
  assert.deepEqual(r.courses, [course(1, 'A', null, null)]);
  assert.deepEqual(r.matches[0]!.courseNumbers, [1]);
  assert.equal(r.printedAverage, null);
  assert.equal(r.printedTotalCredits, null);
  assert.equal(parseGradesheetReading({ isGradesheet: false, courses: [], matches: [] }), null);
});

test('outside knowledge is decided by the CV', () => {
  const skills = need({ requiredSkills: ['Flying drones'] });
  const notCourse = reading({ matches: [{ prerequisiteNumber: 1, result: 'not_a_course', courseNumbers: [] }] });
  const yes = buildSuggestion(skills, notCourse, cvWith('shown'));
  assert.equal(yes.suggestion, 'yes');
  assert.match(yes.reasons[0]!.text.en, /shown in the CV \(pilot licence\)/);
  assert.equal(buildSuggestion(skills, notCourse, cvWith('not_shown')).suggestion, 'no');
  assert.equal(buildSuggestion(skills, notCourse, cvWith('unclear')).suggestion, null);
  assert.equal(buildSuggestion(skills, notCourse, { ok: false, why: 'file' }).suggestion, null, 'unreadable CV');
  assert.equal(buildSuggestion(skills, notCourse, cvWith()).suggestion, null, 'the AI skipped it');
  // The same thing typed under Prerequisites, without and with a grade.
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'Flying drones' }] }), notCourse, cvWith('shown')).suggestion, 'yes');
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'Flying drones', minGrade: 80 }] }), notCourse, cvWith('shown')).suggestion, null);
});

test('a skill taught in a passed course does not have to be in the CV', () => {
  const g = (status: GradesheetCourse['status']) => reading({
    courses: [course(1, 'Python', 85, 3, status)],
    matches: [{ prerequisiteNumber: 1, result: 'found', courseNumbers: [1] }],
  });
  const skills = need({ requiredSkills: ['Python'] });
  assert.equal(buildSuggestion(skills, g('passed'), cvWith('not_shown')).suggestion, 'yes');
  assert.equal(buildSuggestion(skills, g('failed'), cvWith('not_shown')).suggestion, 'no');
  assert.equal(buildSuggestion(skills, g('failed'), cvWith('shown')).suggestion, 'yes');
});

test('the CV never replaces a course, a grade or credit points', () => {
  const cv = cvWith('shown', 'shown');
  const missing = reading({ matches: [{ prerequisiteNumber: 1, result: 'not_on_gradesheet', courseNumbers: [] }] });
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'Algorithms' }] }), missing, cv).suggestion, 'no');
  assert.equal(buildSuggestion(need({ prerequisites: [{ subject: 'Data Structures', minGrade: 90 }] }), reading(), cv).suggestion, 'no');
  assert.equal(buildSuggestion(need({ minCreditPoints: 60 }), reading(), cv).suggestion, 'no');
});

test('prerequisites and skills are numbered as one list', () => {
  const r = buildSuggestion(need({ prerequisites: [{ subject: 'Algorithms' }], requiredSkills: ['Drones', 'C++'] }),
    reading({ matches: [{ prerequisiteNumber: 1, result: 'found', courseNumbers: [1] }] }), cvWith('not_shown', 'shown', 'not_shown'));
  assert.deepEqual(r.reasons.map((x) => [x.id, x.passed]), [['prerequisite_1', true], ['skill_1', true], ['skill_2', false]]);
});

test('unreadable gradesheet: only a skills-only project can still be decided', () => {
  const bad = { ok: false as const, why: 'file' as const };
  assert.equal(buildSuggestion(need({ requiredSkills: ['Drones'] }), bad, cvWith('shown')).suggestion, 'yes');
  assert.equal(buildSuggestion(need({ requiredSkills: ['Drones'] }), bad, cvWith('not_shown')).suggestion, null);
  assert.equal(buildSuggestion(need({ requiredSkills: ['Drones'], minCreditPoints: 60 }), bad, cvWith('shown')).suggestion, null);
});

test('a document that is not a CV is not used', () => {
  assert.equal(parseCvReading({ isCv: false, summaryHe: '', summaryEn: '', requirements: [{ number: 1, result: 'shown' }] }), null);
});

test('a prerequisite line says it is a required course', () => {
  const g = reading({ matches: [{ prerequisiteNumber: 1, result: 'not_on_gradesheet', courseNumbers: [] }] });
  const { text } = buildSuggestion(need({ prerequisites: [{ subject: 'Algebra 2' }] }), g).reasons[0]!;
  assert.equal(text.en, 'Required course "Algebra 2": the course is not on the gradesheet');
  assert.equal(text.he, 'קורס נדרש "Algebra 2": הקורס לא מופיע בגיליון הציונים');
});

test('the AI being down is not blamed on the CV', () => {
  const down = { ok: false as const, why: 'ai' as const };
  const r = buildSuggestion(need({ requiredSkills: ['Python'] }), down, down);
  assert.equal(r.suggestion, null);
  assert.equal(r.reasons[0]!.text.en, 'Python: not checked, because the AI service is unavailable right now');
});

test('the pass mark is 65 on a master\'s gradesheet and 60 on a bachelor\'s one', () => {
  const status = (degree: string, studentDegree: string, grade: number) => parseGradesheetReading({
    isGradesheet: true, degree, matches: [], courses: [{ number: 1, subject: 'A', grade, credits: 5, status: 'passed' }],
  }, studentDegree)!.courses[0]!.status;
  assert.equal(status('masters', 'masters', 64), 'failed');
  assert.equal(status('masters', 'masters', 65), 'passed');
  assert.equal(status('bachelors', 'masters', 62), 'passed', 'a master\'s student with the bachelor\'s gradesheet');
  assert.equal(status('unknown', 'masters', 62), 'failed');
  assert.equal(status('unknown', 'bachelors', 62), 'passed');
  const many = Array.from({ length: 24 }, (_, i) => ({ number: i + 1, subject: `C${i}`, grade: 62, credits: 5, status: 'passed' }));
  assert.equal(parseGradesheetReading({ isGradesheet: true, degree: 'unknown', matches: [], courses: many }, 'masters')!.passGrade, 60, '120 credits: the bachelor\'s gradesheet');
});

test('a failed course shows its grade and the pass mark', () => {
  const g = reading({ passGrade: 65, courses: [course(1, 'X', 62, 3, 'failed')] });
  const line = buildSuggestion(need({ prerequisites: [{ subject: 'X' }] }), g).reasons[0]!;
  assert.equal(line.passed, false);
  assert.match(line.text.en, /not passed \(grade 62, pass mark 65\)/);
});
