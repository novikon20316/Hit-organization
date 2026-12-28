// Who sees which process templates when they all belong to one program
// (2026-12-28: heads saw "no template"). In-memory; run from server/:
//   node --import tsx --test src/controllers/workflowTemplateVisibility.test.ts
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:1';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { db } = await import('../config/firebase.js');

const T = [
  { id: 'cs', facultyId: 'sciences', major: 'computer_science', processType: 'msc_thesis', status: 'approved', createdAt: '1' },
  { id: 'ee', facultyId: 'electrical', major: 'electrical_engineering', processType: 'msc_thesis', status: 'approved', createdAt: '1' },
];
const query = (rows: any[]): any => ({
  where: (f: string, op: string, v: any) => query(rows.filter((r) => (op === 'in' ? v.includes(r[f]) : r[f] === v))),
  get: async () => ({ docs: rows.map((r) => ({ id: r.id, data: () => r })) }),
});
const { getWorkflowTemplates } = await import('./workflowTemplateController.js');
Object.assign(db as any, { collection: () => query(T) });

async function view(user: any, facultyId: string, major: string) {
  const out: any = { status: 200 };
  const res: any = { status(s: number) { out.status = s; return res; }, json(b: any) { Object.assign(out, b); return res; } };
  await getWorkflowTemplates({ user, query: { facultyId, major }, headers: {} } as any, res);
  return { status: out.status, ids: (out.templates ?? []).map((t: any) => t.id), open: (out.available ?? []).map((a: any) => a.major) };
}
const CS = 'computer_science';
const head = { uid: 'j', role: 'grad_school_head', roles: ['grad_school_head', 'faculty_admin', 'administrative_secretary', 'program_head'], facultyId: 'sciences', coordinatorScopes: [{ facultyId: 'sciences' }] };
const csCoord = { uid: 'a', role: 'administrative_secretary', roles: ['administrative_secretary'], facultyId: 'sciences', coordinatorScopes: [{ facultyId: 'sciences', major: CS }] };
const wholeCoord = { ...csCoord, coordinatorScopes: [{ facultyId: 'sciences' }] };
const eeHead = { uid: 'e', role: 'administrative_secretary', roles: ['administrative_secretary', 'program_head'], facultyId: 'electrical', coordinatorScopes: [{ facultyId: 'electrical', major: 'electrical_engineering' }] };

test('a head with several roles is told where templates are, and sees them', async () => {
  assert.deepEqual(await view(head, 'sciences', 'all'), { status: 200, ids: [], open: [CS] });
  assert.deepEqual((await view(head, 'sciences', CS)).ids, ['cs']);
  assert.deepEqual((await view(head, 'electrical', 'electrical_engineering')).ids, ['ee']);
  assert.deepEqual((await view(eeHead, 'electrical', 'all')).open, ['electrical_engineering']);
});
test('a whole-faculty coordinator can open each program of it', async () => {
  assert.deepEqual((await view(wholeCoord, 'sciences', 'all')).open, [CS]);
  assert.deepEqual((await view(wholeCoord, 'sciences', CS)).ids, ['cs']);
});
test('a one-program coordinator still sees only that program', async () => {
  assert.deepEqual((await view(csCoord, 'sciences', CS)).ids, ['cs']);
  assert.deepEqual(await view(csCoord, 'sciences', 'applied_mathematics'), { status: 200, ids: [], open: [] });
  assert.deepEqual(await view(wholeCoord, 'electrical', 'electrical_engineering'), { status: 200, ids: [], open: [] });
});
test('a one-faculty head is refused another faculty', async () => {
  assert.equal((await view({ uid: 'p', role: 'program_head', roles: ['program_head'], facultyId: 'sciences' }, 'electrical', 'all')).status, 403);
});
