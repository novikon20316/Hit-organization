import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completionBlock, canUndoCompletion } from './manualCompletion.js';

const ms = (id: string, order: number, status: string, extra = {}) => ({ id, order, status, type: id, studentIds: ['s1'], ...extra });

test('only the current, unsubmitted milestone can be completed', () => {
  const all = [ms('a', 0, 'pending'), ms('b', 1, 'pending'), ms('c', 2, 'pending')];
  assert.equal(completionBlock(all[0]!, all), null);
  assert.equal(completionBlock(all[1]!, all), 'earlier_open');
  const submitted = [ms('a', 0, 'submitted'), all[1]!];
  assert.equal(completionBlock(submitted[0]!, submitted), 'not_open');
  const rejected = [ms('a', 0, 'rejected'), all[1]!];
  assert.equal(completionBlock(rejected[0]!, rejected), null);
});

test('a milestone that ends the project is left to the system admin', () => {
  const last = [ms('a', 0, 'coordinator_approved'), ms('b', 1, 'pending')];
  assert.equal(completionBlock(last[1]!, last), 'closes_project');
  const defense = [ms('defense', 0, 'pending'), ms('b', 1, 'pending')];
  assert.equal(completionBlock(defense[0]!, defense), 'closes_project');
  const exam = [ms('exam', 0, 'pending', { thesisExamFlow: true }), ms('b', 1, 'pending')];
  assert.equal(completionBlock(exam[0]!, exam), 'closes_project');
});

test("another student's milestones on the same project don't count", () => {
  const all = [ms('a', 0, 'pending', { studentIds: ['s2'] }), ms('b', 1, 'pending'), ms('c', 2, 'pending')];
  assert.equal(completionBlock(all[1]!, all), null);
});

test('undo: only a manual completion, only until the next one moves', () => {
  const manual = { adminStatusOverride: { to: 'accomplished' } };
  const next = (status: string) => [ms('a', 0, 'coordinator_approved', manual), ms('b', 1, status)];
  assert.equal(canUndoCompletion(next('pending')[0]!, next('pending')), true);
  assert.equal(canUndoCompletion(next('submitted')[0]!, next('submitted')), false);
  const normal = [ms('a', 0, 'coordinator_approved'), ms('b', 1, 'pending')];
  assert.equal(canUndoCompletion(normal[0]!, normal), false);
});
