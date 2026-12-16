// Run: node --import tsx --test src/services/menuUsage.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { isMenuKey, isMenuPlatform, sumMenuUsage } from './menuUsage.js';

test('adds up days per platform, role and key', () => {
  const r = sumMenuUsage([
    { day: '2026-12-16', web: { coordinator: { reports: 2 } }, mobile: { student: { grades: 1 } } },
    { day: '2026-12-15', web: { coordinator: { reports: 3, pending: 1 }, dean: { committees: 4 } } },
  ]);
  assert.deepEqual(r.web, { firstDay: '2026-12-15', roles: { coordinator: { reports: 5, pending: 1 }, dean: { committees: 4 } } });
  assert.deepEqual(r.mobile, { firstDay: '2026-12-16', roles: { student: { grades: 1 } } });
});

test('no data', () => {
  assert.deepEqual(sumMenuUsage([]), { web: { firstDay: null, roles: {} }, mobile: { firstDay: null, roles: {} } });
});

test('rejects anything that is not a plain menu key', () => {
  for (const ok of ['reports', 'group_home', 'thesis-exam', 'studentsReport']) assert.ok(isMenuKey(ok), ok);
  for (const bad of ['', '__proto__', 'a.b', 'דוחות', 'user@x.com', 'x'.repeat(41), 5, null, {}]) assert.ok(!isMenuKey(bad), String(bad));
  assert.ok(isMenuPlatform('web') && !isMenuPlatform('tv') && !isMenuPlatform(undefined));
});
