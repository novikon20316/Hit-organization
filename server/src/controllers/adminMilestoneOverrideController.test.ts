// The override endpoint against an in-memory store: nothing real is read or
// written. Run with: node --experimental-test-module-mocks --import tsx --test <this file>
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { FieldValue } from 'firebase-admin/firestore';

let store: Record<string, Record<string, any>> = {};
const audits: any[] = [];
let completions = 0;
const remove = FieldValue.delete();

const snap = (col: string, id: string) => ({ id, exists: !!store[col]?.[id], data: () => store[col]?.[id] && { ...store[col]![id] } });
const ref = (col: string, id: string) => ({
  id, get: async () => snap(col, id),
  update: async (u: any) => apply(col, id, u),
  col,
});
function apply(col: string, id: string, u: Record<string, any>) {
  const d = store[col]![id]!;
  for (const [k, v] of Object.entries(u)) { if (v instanceof FieldValue && v.isEqual(remove)) delete d[k]; else d[k] = v; }
}
const db = {
  collection: (col: string) => ({
    doc: (id: string) => ref(col, id),
    where: (f: string, _op: string, v: any) => ({
      get: async () => ({ docs: Object.keys(store[col] ?? {}).filter((id) => store[col]![id]![f] === v).map((id) => snap(col, id)) }),
    }),
  }),
  runTransaction: async (fn: any) => fn({ get: (r: any) => r.get(), update: (r: any, u: any) => apply(r.col, r.id, u) }),
};
const at = (p: string) => new URL(p, import.meta.url).href;
mock.module(at('../config/firebase.ts'), { namedExports: { db } });
mock.module(at('../middleware/auth.ts'), { namedExports: { hasAnyRole: (u: any, r: string[]) => [u.role, ...u.roles].some((x) => r.includes(x)) } });
mock.module(at('../services/deadlineOverride.ts'), { namedExports: { applySingleDueDateOverride: async () => {} } });
mock.module(at('../services/auditLog.ts'), { namedExports: { logAuditEvent: async (e: any) => { audits.push(e); } } });
mock.module(at('../services/projectRecords.ts'), { namedExports: { logProjectRecordEntry: async () => {} } });
mock.module(at('../services/projectCompletion.ts'), { namedExports: { recordProjectCompletion: async () => { completions++; }, reopenProjectCompletion: async () => {} } });
mock.module(at('../services/thesisExam.ts'), { namedExports: { maybeOpenThesisExamForProject: async () => {} } });
mock.module(at('../services/projectEnrollment.ts'), { namedExports: { milestoneTakesGrade: (_s: any, routing: any[]) => routing.some((r) => r.action === 'grade') } });
mock.module(at('../services/workflowTemplates.ts'), { namedExports: { resolveProjectTemplateMilestones: async () => [], resolveMilestoneOrder: (m: any) => m.order } });

const { overrideMilestoneByAdmin } = await import('./adminMilestoneOverrideController.js');

const user = (role: string, scopes: any[] = []) => ({ uid: 'u1', role, roles: [role], facultyId: 'all', coordinatorScopes: scopes, permissionRules: [], displayName: 'U' });
const coordinator = user('administrative_secretary', [{ facultyId: 'sciences' }]);

function reset() {
  const m = (order: number, action: string) => ({ projectId: 'p1', type: `t${order}`, order, status: 'pending', studentIds: ['s1'], routing: [{ action }], finalGrade: null });
  store = { projects: { p1: { facultyId: 'sciences' } }, milestones: { m0: m(0, 'approve'), m1: m(1, 'grade'), m2: m(2, 'grade') } };
  completions = 0; audits.length = 0;
}
async function call(u: any, milestoneId: string, body: any) {
  let code = 0;
  const res: any = { status: (c: number) => { code = c; return res; }, json: () => res };
  await overrideMilestoneByAdmin({ user: u, params: { milestoneId }, body: { reason: 'done on paper', ...body }, headers: {} } as any, res);
  return code;
}

test('coordinator completes, grades and undoes in her scope', async () => {
  reset();
  assert.equal(await call(coordinator, 'm1', { completed: true }), 409);
  assert.equal(await call(coordinator, 'm0', { completed: true, grade: 90 }), 400);
  assert.equal(await call(coordinator, 'm0', { completed: true }), 200);
  assert.equal(store.milestones!.m0!.status, 'coordinator_approved');
  assert.equal(store.milestones!.m0!.importedApprovalOnly, true);
  assert.equal(await call(coordinator, 'm1', { completed: true, grade: 88 }), 200);
  assert.equal(store.milestones!.m1!.finalGrade, 88);
  assert.equal(store.milestones!.m1!.importedAsDone, true);
  assert.equal(audits[audits.length - 1].userRole, 'administrative_secretary');
  assert.equal(await call(coordinator, 'm2', { completed: true }), 409);
  assert.equal(completions, 0);
  assert.equal(await call(coordinator, 'm0', { completed: false }), 409);
  assert.equal(await call(coordinator, 'm1', { completed: false }), 200);
  const m1 = store.milestones!.m1!;
  assert.deepEqual([m1.status, m1.finalGrade, 'importedAsDone' in m1, 'importedGrade' in m1], ['pending', null, false, false]);
});

test('refused: other roles, another faculty, a due date, no reason', async () => {
  reset();
  for (const role of ['coordinator', 'program_head', 'supervisor', 'student']) assert.equal(await call(user(role, [{ facultyId: 'sciences' }]), 'm0', { completed: true }), 403);
  assert.equal(await call(user('administrative_secretary', [{ facultyId: 'design' }]), 'm0', { completed: true }), 403);
  assert.equal(await call(user('administrative_secretary'), 'm0', { completed: true }), 403);
  assert.equal(await call(coordinator, 'm0', { dueDate: '2027-01-01T12:00:00' }), 403);
  assert.equal(await call(coordinator, 'm0', { completed: true, reason: ' ' }), 400);
  assert.equal(store.milestones!.m0!.status, 'pending');
});

test('system admin is not bound by the rules', async () => {
  reset();
  store.milestones!.m1!.status = 'submitted';
  assert.equal(await call(user('system_admin'), 'm1', { completed: true }), 200);
  assert.equal('importedAsDone' in store.milestones!.m1!, false);
  await call(user('system_admin'), 'm0', { completed: true });
  assert.equal(await call(user('system_admin'), 'm2', { completed: true, grade: 95 }), 200);
  assert.equal(completions, 1);
});
