// Run: node --import tsx --test src/services/applicationFiles.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { unusedFilesOf } from './applicationFiles.js';

const url = (path: string, version = 'v1') => `https://res.cloudinary.com/demo/raw/authenticated/${version}/${path}`;
const grades = 'applications/s1/grades.pdf';
const cv = 'applications/s1/cv.pdf';

test('both files are deleted when nothing else uses them', () => {
  assert.deepEqual(unusedFilesOf({ transcriptUrl: url(grades), cvUrl: url(cv) }, 's1', []), [grades, cv]);
});

test('a file another application uses is kept', () => {
  const others = [{ transcriptUrl: url(grades, 'v2'), cvUrl: url('applications/s1/other.pdf') }];
  assert.deepEqual(unusedFilesOf({ transcriptUrl: url(grades), cvUrl: url(cv) }, 's1', others), [cv]);
});

test('files outside the student\'s own folder are never deleted', () => {
  for (const other of [url('applications/s2/cv.pdf'), url('applications/s1x/cv.pdf'), url('applications/s1/../s2/cv.pdf'), url('milestones/x.pdf'),
    'https://res.cloudinary.com/demo/raw/upload/v1/applications/s1/old.pdf', '', undefined]) {
    assert.deepEqual(unusedFilesOf({ transcriptUrl: other, cvUrl: other }, 's1', []), [], String(other));
  }
});

test('the same file sent as both documents is deleted once', () => {
  assert.deepEqual(unusedFilesOf({ transcriptUrl: url(cv), cvUrl: url(cv) }, 's1', []), [cv]);
});
