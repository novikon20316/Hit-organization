// Off-list signup requests: who sees them, what a waiting student can reach,
// duplicate IDs, races, expiry. Runs the real syncData / service code against
// an in-memory Firestore. Run from server/:
//   node --import tsx --test src/services/signupRequests.test.ts

// Set before anything opens a connection: a call the fake misses fails
// locally instead of reaching the real project.
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:1';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:1';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FieldValue } from 'firebase-admin/firestore';

const { db, auth } = await import('../config/firebase.js');
process.env.BREVO_API_KEY = 'test';

// ── In-memory Firestore ─────────────────────────────────────────────────────
type Data = Record<string, any>;
const store = new Map<string, { data: Data; v: number }>();
let version = 0;
let autoId = 0;
const tick = () => new Promise<void>((r) => setImmediate(r));

function apply(prev: Data, patch: Data): Data {
  const out = structuredClone(prev);
  for (const [key, value] of Object.entries(patch)) {
    const parts = key.split('.');
    let at = out;
    for (const p of parts.slice(0, -1)) at = at[p] ??= {};
    const last = parts[parts.length - 1]!;
    if (value instanceof FieldValue) { if (value.isEqual(FieldValue.delete())) delete at[last]; else at[last] = 'server-time'; }
    else at[last] = value;
  }
  return out;
}
class Ref {
  constructor(public path: string) {}
  get id() { return this.path.split('/').pop()!; }
  collection(name: string) { return new Col(`${this.path}/${name}`); }
  async listCollections() { return []; }
  snap() {
    const e = store.get(this.path);
    return { id: this.id, ref: this, exists: !!e, updateTime: e?.v, data: () => (e ? { ...e.data } : undefined) };
  }
  async get() { await tick(); return this.snap(); }
  write(kind: string, data: Data = {}, opts: Data = {}) {
    const e = store.get(this.path);
    if (kind === 'create' && e) throw new Error(`ALREADY_EXISTS ${this.path}`);
    if (kind === 'update' && !e) throw new Error(`NOT_FOUND ${this.path}`);
    if (kind === 'delete') { if (opts.lastUpdateTime !== undefined && e?.v !== opts.lastUpdateTime) throw new Error('FAILED_PRECONDITION'); store.delete(this.path); return; }
    const base = kind === 'update' || opts.merge || opts.mergeFields ? e?.data ?? {} : {};
    store.set(this.path, { data: apply(base, data), v: ++version });
  }
  async set(d: Data, o?: Data) { await tick(); this.write('set', d, o); }
  async create(d: Data) { await tick(); this.write('create', d); }
  async update(d: Data) { await tick(); this.write('update', d); }
  async delete(o?: Data) { await tick(); this.write('delete', {}, o); }
}
class Col {
  constructor(public path: string, private filters: Array<[string, string, any]> = []) {}
  get id() { return this.path.split('/').pop()!; }
  doc(id?: string) { return new Ref(`${this.path}/${id ?? `auto${++autoId}`}`); }
  async add(d: Data) { const r = this.doc(); await r.set(d); return r; }
  where(f: string, op: string, v: any) { return new Col(this.path, [...this.filters, [f, op, v]]); }
  limit() { return this; }
  snap() {
    const depth = this.path.split('/').length + 1;
    const docs = [...store.keys()].filter((p) => p.startsWith(`${this.path}/`) && p.split('/').length === depth)
      .map((p) => new Ref(p).snap())
      .filter((s) => this.filters.every(([f, op, v]) => {
        const x = f.split('.').reduce((at: any, p) => at?.[p], s.data());
        return op === '==' ? x === v : op === 'in' ? v.includes(x) : Array.isArray(x) && x.includes(v);
      }));
    return { docs, size: docs.length, empty: !docs.length };
  }
  async get() { await tick(); return this.snap(); }
}
const batch = () => {
  const ops: Array<() => void> = [];
  const add = (kind: string) => (r: Ref, d?: Data, o?: Data) => { ops.push(() => r.write(kind, d, o)); };
  return { set: add('set'), create: add('create'), update: add('update'), delete: add('delete'), flush: () => ops.forEach((f) => f()), commit: async () => { await tick(); ops.forEach((f) => f()); } };
};
let retries = 0;
// Optimistic like the real thing: what was read must be unchanged at commit.
async function runTransaction(fn: (tx: any) => Promise<any>) {
  for (let i = 0; i < 5; i++) {
    const reads: Array<() => boolean> = [];
    const b = batch();
    let wrote = false;
    const seen = (t: Ref | Col) => JSON.stringify(t instanceof Ref ? store.get(t.path)?.v ?? 0 : t.snap().docs.map((d) => [d.id, d.updateTime]));
    const w = (k: 'set' | 'create' | 'update' | 'delete') => (...a: any[]) => { wrote = true; (b[k] as any)(...a); };
    const result = await fn({
      get: async (t: Ref | Col) => {
        assert.ok(!wrote, 'transaction read after a write');
        await tick();
        const at = seen(t); reads.push(() => seen(t) === at);
        return t.snap();
      },
      set: w('set'), create: w('create'), update: w('update'), delete: w('delete'),
    });
    await tick();
    if (reads.every((ok) => ok())) { b.flush(); return result; }
    retries++;
  }
  throw new Error('ABORTED');
}
Object.assign(db as any, {
  collection: (p: string) => new Col(p), doc: (p: string) => new Ref(p), runTransaction, batch,
  collectionGroup: () => ({ where: () => ({ get: async () => ({ docs: [] }) }) }),
  listCollections: async () => [...new Set([...store.keys()].map((p) => p.split('/')[0]!))].map((id) => new Col(id)),
  getAll: async (...refs: Ref[]) => refs.map((r) => r.snap()),
});

// ── Logins and outgoing mail ────────────────────────────────────────────────
const logins = new Map<string, Data>();
Object.assign(auth as any, {
  getUser: async (uid: string) => { const u = logins.get(uid); if (!u) throw new Error('auth/user-not-found'); return u; },
  deleteUser: async (uid: string) => { logins.delete(uid); },
});
let mails: Array<{ to: string; subject: string; html: string }> = [];
globalThis.fetch = (async (url: any, init: any) => {
  assert.match(String(url), /brevo|exp\.host/);
  const b = JSON.parse(init.body);
  if (b.htmlContent) mails.push({ to: b.to[0].email, subject: b.subject, html: b.htmlContent });
  return new Response('{}', { status: 200 });
}) as any;

const svc = await import('./signupRequests.js');
const { syncData, verifyStudentEligibility } = await import('../controllers/userController.js');
const { verifyToken } = await import('../middleware/auth.js');

// ── Fixtures ────────────────────────────────────────────────────────────────
const DAY = 24 * 60 * 60 * 1000;
const ID_A = '123456782';
const ID_B = '111111118';
const put = (path: string, data: Data) => store.set(path, { data, v: ++version });
const docs = (col: string) => new Col(col).snap().docs.map((d) => ({ id: d.id, ...d.data() } as Data));

const staff = (uid: string, role: string, facultyId: string, coordinatorScopes: Data[] = []) => {
  const u = { uid, role, roles: [role], facultyId, coordinatorScopes, email: `${uid}@hit.ac.il`, displayName: uid, isActive: true };
  put(`users/${uid}`, u);
  return { ...u, permissionRules: [] } as any;
};
let cs: any, ds: any, sciences: any, admin: any, coordinator: any, csMasters: any;

function login(uid: string, email = `${uid}@my.hit.ac.il`) {
  logins.set(uid, { uid, email, emailVerified: true, disabled: false });
  return { uid, email };
}
async function call(handler: any, req: Data): Promise<{ status: number; body: any }> {
  const out: any = { status: 200, body: null };
  const res: any = { status(s: number) { out.status = s; return res; }, json(b: any) { out.body = b; return res; } };
  await handler({ lang: 'en', headers: {}, query: {}, params: {}, body: {}, ...req }, res, () => { out.body = 'next'; });
  return out;
}
const CS = { facultyId: 'sciences', major: 'computer_science', degreeType: 'bachelors' };
const DS = { facultyId: 'data_science', major: 'data_science', degreeType: 'masters' };
const signup = (l: { uid: string; email: string }, over: Data = {}) => call(syncData, {
  user: { ...l, emailVerified: true },
  body: { newUid: l.uid, displayName: 'Dana Levi', role: 'student', yearOfStudy: 1, studentId: ID_A, phoneNumber: '0501234567', acceptsApproval: true, ...CS, ...over },
});
const only = () => { const r = docs('signupRequests'); assert.equal(r.length, 1); return r[0]!; };
const code = (c: string) => (e: any) => e.code === c;

const list = (u: any, view: 'pending' | 'decided', includeStaff?: boolean): Promise<any[]> => svc.listSignupRequests(u, view, includeStaff);

beforeEach(() => {
  store.clear(); logins.clear(); mails = []; retries = 0;
  put('system/signupApproval', { facultyIds: ['sciences', 'data_science', 'design'] });
  cs = staff('cs', 'administrative_secretary', 'sciences', [{ id: '1', facultyId: 'sciences', major: 'computer_science' }]);
  csMasters = staff('csMasters', 'administrative_secretary', 'sciences', [{ id: '1', facultyId: 'sciences', major: 'computer_science', degreeLevel: 'masters' }]);
  sciences = staff('sciences', 'administrative_secretary', 'all', [{ id: '1', facultyId: 'sciences' }]);
  ds = staff('ds', 'administrative_secretary', 'data_science');
  coordinator = staff('coordinator', 'coordinator', 'sciences');
  admin = staff('admin', 'system_admin', 'all');
});

test('off-list signup becomes a request: no account, and the API refuses the login', async () => {
  const l = login('s1');
  const r = await signup(l);
  assert.deepEqual([r.status, r.body], [202, { success: true, pendingApproval: true }]);
  assert.equal(store.has('users/s1'), false);
  assert.equal(docs('approvedStudents').length, 0);
  (auth as any).verifyIdToken = async () => ({ uid: 's1', email: l.email, email_verified: true, auth_time: Date.now() / 1000 });
  const api = await call(verifyToken, { headers: { authorization: 'Bearer x' }, originalUrl: '/api/projects' });
  assert.equal(api.status, 404);
  assert.deepEqual(await svc.myRequestStatus(l.email), { status: 'pending', reason: null, canResubmit: false });
});

test('each coordinator sees and decides only her own program and degree', async () => {
  await signup(login('s1'));
  await signup(login('s2'), { ...DS, studentId: ID_B });
  const names = async (u: any) => (await list(u, 'pending')).map((r) => r.major).sort();
  assert.deepEqual(await names(cs), ['computer_science']);
  assert.deepEqual(await names(sciences), ['computer_science']);
  assert.deepEqual(await names(ds), ['data_science']);
  assert.deepEqual(await names(csMasters), []);
  assert.deepEqual(await names(coordinator), []);
  assert.deepEqual(await names(admin), ['computer_science', 'data_science']);
  const csReq = docs('signupRequests').find((r) => r.uid === 's1')!;
  for (const u of [ds, csMasters, coordinator]) {
    await assert.rejects(svc.approveSignupRequest(csReq.id, u), code('NOT_FOUND'));
    await assert.rejects(svc.rejectSignupRequest(csReq.id, u, 'nope'), code('NOT_FOUND'));
  }
  assert.equal(store.has('users/s1'), false);
});

test('notices go to the right coordinators, grouped; admins only where nobody fits', async () => {
  assert.deepEqual((await svc.reviewersFor(CS as any)).sort(), ['cs', 'sciences']);
  assert.deepEqual(await svc.reviewersFor(DS as any), ['ds']);
  assert.deepEqual(await svc.reviewersFor({ facultyId: 'design', major: 'interior_design', degreeType: 'bachelors' }), ['admin']);
  await signup(login('s1'));
  await signup(login('s2'), { studentId: ID_B });
  await Promise.all([svc.sweepSignupRequests(), svc.sweepSignupRequests()]);
  const total = docs('notifications').filter((n) => n.recipientId === 'cs').map((n) => n.bodyEn).join();
  assert.equal(docs('notifications').some((n) => ['ds', 'csMasters', 'admin'].includes(n.recipientId)), false);
  assert.match(total, /2 signup requests|1 signup request.*1 signup request/);
  const before = mails.length;
  await svc.sweepSignupRequests();
  assert.equal(mails.length, before);
  await svc.sweepSignupRequests(Date.now() + 4 * DAY);
  await svc.sweepSignupRequests(Date.now() + 5 * DAY);
  assert.equal(docs('notifications').filter((n) => n.recipientId === 'cs' && /3 days/.test(n.bodyEn)).length, 1);
});

test('approval creates the student, the list entry and the email', async () => {
  await signup(login('s1'));
  assert.deepEqual(await svc.approveSignupRequest(only().id, cs), { emailSent: true });
  const u = store.get('users/s1')!.data;
  assert.deepEqual([u.role, u.facultyId, u.major, u.studentId, u.email, u.signupApprovedBy, u.phoneNumber], ['student', 'sciences', 'computer_science', ID_A, 's1@my.hit.ac.il', 'cs', undefined]);
  assert.equal(store.get('users/s1/private/contact')!.data.phoneNumber, '0501234567');
  const row = docs('approvedStudents')[0]!;
  assert.deepEqual([row.used, row.usedByUid, row.source], [true, 's1', 'signup_request']);
  assert.equal(mails[mails.length - 1]!.to, 's1@my.hit.ac.il');
  assert.ok(docs('auditLog').some((a) => a.action === 'signup_request_approved' && a.userId === 'cs'));
});

test('two coordinators deciding at once: one wins', async () => {
  await signup(login('s1'));
  const { id } = only();
  const results = await Promise.allSettled([svc.approveSignupRequest(id, cs), svc.rejectSignupRequest(id, sciences, 'not ours'), svc.approveSignupRequest(id, admin)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok(retries > 0, 'the calls really overlapped');
  assert.equal(only().status === 'approved', store.has('users/s1'));
});

test('two requests with the same ID: both visible, only one can be approved', async () => {
  await signup(login('real'));
  await signup(login('fake'), { major: 'applied_mathematics' });
  const [a, b] = docs('signupRequests');
  const listed = await list(sciences, 'pending');
  assert.deepEqual(listed.map((r) => r.flags!.otherRequestsSameId), [1, 1]);
  const results = await Promise.allSettled([svc.approveSignupRequest(a!.id, sciences), svc.approveSignupRequest(b!.id, sciences)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(docs('users').filter((u) => u.studentId === ID_A).length, 1);
  const left = await list(sciences, 'pending');
  assert.equal(left[0]!.flags!.alreadyRegistered, true);
});

test('same ID across faculties at once: still one account', async () => {
  await signup(login('a'));
  await signup(login('b'), DS);
  const ids = docs('signupRequests').map((r) => r.id);
  const results = await Promise.allSettled(ids.map((id) => svc.approveSignupRequest(id, admin)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});

test('gmail, a changed login and an unreal program are refused', async () => {
  const g = await signup(login('g', 'someone@gmail.com'));
  assert.deepEqual([g.status, g.body.code], [403, 'REQUEST_NEEDS_HIT_EMAIL']);
  assert.equal((await signup(login('p'), { facultyId: 'sciences', major: 'data_science' })).status, 403);
  assert.equal(docs('signupRequests').length, 0);
  await signup(login('s1'));
  logins.get('s1')!.email = 'other@gmail.com';
  await assert.rejects(svc.approveSignupRequest(only().id, cs), code('LOGIN_CHANGED'));
});

test('switch off, or an old app: refused exactly as before', async () => {
  assert.equal((await signup(login('old'), { acceptsApproval: undefined })).status, 403);
  put('system/signupApproval', { facultyIds: ['data_science'] });
  assert.equal((await signup(login('s1'))).status, 403);
  assert.equal(docs('signupRequests').length, 0);
});

test('on the list with matching details: straight in, as before, and a waiting request is dropped', async () => {
  await signup(login('s1'));
  put(`approvedStudents/sciences_bachelors_${ID_A}`, { studentId: ID_A, facultyId: 'sciences', degreeType: 'bachelors', major: null, fullName: 'Dana Levi', used: false });
  assert.equal((await list(cs, 'pending'))[0]!.flags!.onListMatching, true);
  const r = await signup(login('s1'));
  assert.deepEqual([r.status, r.body.success, r.body.pendingApproval], [200, true, undefined]);
  assert.equal(store.has('users/s1'), true);
  assert.equal(docs('signupRequests').length, 0);
});

test('wrong name for a listed ID: same answer as unlisted, reviewer is warned, guessing is capped', async () => {
  put(`approvedStudents/sciences_bachelors_${ID_A}`, { studentId: ID_A, facultyId: 'sciences', degreeType: 'bachelors', major: null, fullName: 'Yossi Cohen', used: false });
  const listed = await signup(login('s1'));
  const unlisted = await signup(login('s2'), { studentId: ID_B });
  assert.deepEqual(listed, unlisted);
  const pre = async (studentId: string) => (await call(verifyStudentEligibility, { body: { studentId, ...CS, acceptsApproval: true } })).body;
  put(`approvedStudents/sciences_bachelors_${ID_B}`, { studentId: ID_B, facultyId: 'sciences', degreeType: 'bachelors', major: null, fullName: 'X Y', used: true });
  assert.deepEqual(await pre(ID_B), await pre('222222226'));
  const row = (await list(cs, 'pending')).find((r) => r.studentId === ID_A)!;
  assert.equal(row.flags!.listName, 'Yossi Cohen');
  for (let i = 0; i < 4; i++) await signup(login(`guess${i}`));
  assert.equal((await signup(login('guess9'))).status, 429);
});

test('approval takes over the record already made from the list', async () => {
  put(`approvedStudents/sciences_bachelors_${ID_A}`, { studentId: ID_A, facultyId: 'sciences', degreeType: 'bachelors', major: null, fullName: 'Yossi Cohen', used: false, placeholderUid: 'ph' });
  put('users/ph', { uid: 'ph', studentId: ID_A, isPlaceholder: true, role: 'student', roles: ['student'], facultyId: 'sciences', degreeType: 'bachelors', displayName: 'Yossi Cohen', createdFromRosterEntryId: `sciences_bachelors_${ID_A}` });
  put('projects/p1', { enrolledStudentIds: ['ph'] });
  await signup(login('s1'));
  await svc.approveSignupRequest(only().id, cs);
  assert.equal(store.has('users/ph'), false);
  assert.equal(store.get('users/s1')!.data.isPlaceholder, false);
  assert.equal(store.get('users/s1')!.data.signupApprovedBy, 'cs');
  assert.deepEqual(store.get('projects/p1')!.data.enrolledStudentIds, ['s1']);
});

test('a waiting request can’t be re-pointed; rejected ones can be resent 3 times', async () => {
  const l = login('s1');
  await signup(l);
  await signup(l, DS);
  assert.equal(only().major, 'computer_science');
  for (let attempt = 1; attempt <= 3; attempt++) {
    assert.equal(only().attempts, attempt);
    await svc.rejectSignupRequest(only().id, cs, '<b>wrong ID</b>');
    assert.ok(mails[mails.length - 1]!.html.includes('&lt;b&gt;wrong ID'));
    assert.deepEqual(await svc.myRequestStatus(l.email), { status: 'rejected', reason: '<b>wrong ID</b>', canResubmit: attempt < 3 });
    const again = await signup(l);
    assert.equal(again.status, attempt < 3 ? 202 : 403);
  }
  assert.equal(store.has('users/s1'), false);
});

test('expiry after 30 days, deletion 30 days later; approved accounts survive', async () => {
  await signup(login('s1'));
  await signup(login('s2'), { studentId: ID_B });
  await svc.approveSignupRequest(docs('signupRequests').find((r) => r.uid === 's2')!.id, cs);
  const now = Date.now();
  await svc.sweepSignupRequests(now + 31 * DAY);
  assert.equal(docs('signupRequests').find((r) => r.uid === 's1')!.status, 'expired');
  assert.ok(logins.has('s1'));
  await svc.sweepSignupRequests(now + 62 * DAY);
  assert.equal(docs('signupRequests').length, 0);
  assert.equal(logins.has('s1'), false);
  assert.ok(logins.has('s2') && store.has('users/s2'));
});

test('only a system admin turns faculties on and off, and it takes effect at once', async () => {
  const { getSignupRequestSettings, putSignupRequestSettings } = await import('../controllers/signupRequestsController.js');
  for (const u of [cs, coordinator]) {
    assert.equal((await call(getSignupRequestSettings, { user: u })).status, 403);
    assert.equal((await call(putSignupRequestSettings, { user: u, body: { facultyIds: [] } })).status, 403);
  }
  assert.equal((await call(putSignupRequestSettings, { user: admin, body: { facultyIds: ['nope'] } })).status, 400);
  assert.deepEqual((await call(putSignupRequestSettings, { user: admin, body: { facultyIds: [] } })).body, { facultyIds: [] });
  assert.equal((await signup(login('s1'))).status, 403);
  await call(putSignupRequestSettings, { user: admin, body: { facultyIds: ['sciences'] } });
  assert.deepEqual((await call(getSignupRequestSettings, { user: admin })).body, { facultyIds: ['sciences'] });
  assert.equal((await signup(login('s1'))).status, 202);
  assert.ok(docs('auditLog').some((a) => a.action === 'signup_approval_settings_changed' && a.userId === 'admin'));
});

// ── Staff ───────────────────────────────────────────────────────────────────
const { submitStaffSignup } = await import('../controllers/signupRequestsController.js');
const { createSupervisorProject } = await import('../controllers/supervisorController.js');
const { submitIdea } = await import('../controllers/ideaController.js');
const { reassignProjectSupervisor } = await import('./projectReassignment.js');
const { enrollStudentInProject } = await import('./projectEnrollment.js');

const STAFF = { displayName: 'Noa Bar', facultyId: 'electrical', academicTitle: 'doctor', academicRank: 'lecturer' };
const staffLogin = (uid: string) => login(uid, `${uid}@hit.ac.il`);
const staffSignup = (l: { uid: string; email: string }, over: Data = {}, emailVerified = true) =>
  call(submitStaffSignup, { user: { ...l, emailVerified }, body: { ...STAFF, ...over } });

test('staff signup waits for the faculty’s coordinator, whatever the student switch says', async () => {
  const ee = staff('ee', 'administrative_secretary', 'electrical', [{ id: '1', facultyId: 'electrical', major: 'electrical_engineering', degreeLevel: 'masters' }]);
  const r = await staffSignup(staffLogin('noa'), { role: 'system_admin', roles: ['system_admin'], isActive: false });
  assert.deepEqual([r.status, r.body.pendingApproval], [202, true]);
  assert.equal(store.has('users/noa'), false);
  assert.deepEqual(await svc.reviewersFor(only() as any), ['ee']);
  assert.equal((await list(ee, 'pending')).length, 1);
  assert.equal((await list(ee, 'pending', false)).length, 0);
  for (const u of [cs, sciences, ds, coordinator]) {
    assert.equal((await list(u, 'pending')).length, 0);
    await assert.rejects(svc.approveSignupRequest(only().id, u), code('NOT_FOUND'));
  }
  assert.deepEqual(await svc.approveSignupRequest(only().id, ee), { emailSent: true });
  const u = store.get('users/noa')!.data;
  assert.deepEqual([u.role, u.roles, u.facultyId, u.academicTitle, u.academicRank, u.email, u.isActive, u.displayNameEn, u.signupApprovedBy],
    ['supervisor', ['supervisor'], 'electrical', 'doctor', 'lecturer', 'noa@hit.ac.il', true, 'Noa Bar', 'ee']);
  assert.equal(docs('approvedStudents').length, 0);
});

test('staff signup refuses other mailboxes, unverified logins, bad details and existing accounts', async () => {
  for (const email of ['x@gmail.com', 'x@my.hit.ac.il', 'x@hit.ac.il.evil.com', 'x@evilhit.ac.il']) {
    assert.equal((await staffSignup(login('x', email))).body.code, 'STAFF_NEEDS_HIT_EMAIL', email);
  }
  const l = staffLogin('noa');
  assert.equal((await staffSignup(l, {}, false)).status, 403);
  for (const bad of [{ displayName: 'Noa' }, { facultyId: 'all' }, { facultyId: 'constructor' }, { academicTitle: 'dean' }, { academicRank: undefined }, { displayName: { a: 1 } }]) {
    assert.equal((await staffSignup(l, bad)).body.code, 'INVALID_DETAILS', JSON.stringify(bad));
  }
  put('users/old', { uid: 'old', email: 'old@gmail.com', alternateEmails: ['noa@hit.ac.il'], role: 'supervisor' });
  assert.equal((await staffSignup(l)).body.code, 'HAS_ACCOUNT');
  assert.equal(docs('signupRequests').length, 0);
});

test('staff: rejected can resend 3 times; two deciding at once gives one result; a refused login is removed', async () => {
  const l = staffLogin('noa');
  for (let i = 1; i <= 3; i++) {
    assert.equal((await staffSignup(l)).status, 202);
    assert.equal(only().attempts, i);
    await svc.rejectSignupRequest(only().id, admin, 'wrong rank');
  }
  assert.equal((await staffSignup(l)).body.code, 'REQUEST_LIMIT');
  await svc.sweepSignupRequests(Date.now() + 31 * DAY);
  assert.equal(logins.has('noa'), false);
  await staffSignup(staffLogin('dan'));
  const results = await Promise.allSettled([svc.approveSignupRequest(only().id, admin), svc.rejectSignupRequest(only().id, admin, 'no no')]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(only().status === 'approved', store.has('users/dan'));
});

test('the reviewer is warned; a barred supervisor isn’t linked to a listed thesis, but is to a project', async () => {
  const row = (id: string, projectType: string) => put(`approvedStudents/electrical_masters_${id}`, {
    studentId: id, facultyId: 'electrical', degreeType: 'masters', fullName: id, used: true, usedByUid: `u${id}`,
    inProgress: { projectType, supervisorEmail: 'noa@hit.ac.il', supervisorId: null, supervisorPending: true },
  });
  row('1', 'thesis'); row('2', 'project');
  put('users/dup', { uid: 'dup', email: 'noa.b@gmail.com', displayName: 'Bar  Noa', role: 'supervisor', roles: ['supervisor'], facultyId: 'electrical' });
  await staffSignup(staffLogin('noa'));
  const [item] = await list(admin, 'pending');
  assert.deepEqual(item.flags, { alreadyRegistered: false, sameNameEmails: ['noa.b@gmail.com'], noThesis: true, listedTheses: 1 });
  await svc.approveSignupRequest(item.id, admin);
  const linked = (id: string) => store.get(`approvedStudents/electrical_masters_${id}`)!.data.inProgress.supervisorId;
  assert.deepEqual([linked('1'), linked('2')], [null, 'noa']);
});

test('Electrical: only a Senior Lecturer is put on a thesis, by any route', async () => {
  const person = (uid: string, facultyId: string, academicRank?: string) => {
    const u = staff(uid, 'supervisor', facultyId);
    if (academicRank) store.get(`users/${uid}`)!.data.academicRank = academicRank;
    return u;
  };
  const lecturer = person('lecturer', 'electrical', 'lecturer');
  person('teacher', 'electrical', 'teacher');
  const senior = person('senior', 'electrical', 'senior_lecturer');
  const unknown = person('unknown', 'electrical');
  person('sciLecturer', 'sciences', 'lecturer');
  const post = (user: any, projectTypes: string[], facultyId = 'electrical') => call(createSupervisorProject, { user, body: { titleHe: 'א', titleEn: 'a', degreeTypes: ['masters'], projectTypes, facultyId } });
  assert.equal((await post(lecturer, ['thesis'])).status, 403);
  assert.equal((await post(lecturer, ['project', 'thesis'])).status, 403);
  // Past the rank check: stopped only by this test having no workflow template.
  for (const r of [await post(lecturer, ['project']), await post(senior, ['thesis']), await post(unknown, ['thesis'])]) assert.match(r.body.message, /workflow template/);

  put('projects/t', { facultyId: 'electrical', projectType: 'thesis', projectTypes: ['thesis'], degreeType: 'masters', supervisorId: 'senior' });
  const reassign = (uid: string, role: 'primary' | 'secondary') => reassignProjectSupervisor({ projectId: 't', role, newSupervisorId: uid, actingAdminUid: 'admin', actingAdminRole: 'system_admin' });
  await assert.rejects(reassign('teacher', 'primary'), /Senior Lecturer/);
  await assert.rejects(reassign('lecturer', 'secondary'), /Senior Lecturer/);
  await assert.rejects(reassign('sciLecturer', 'secondary'), /Senior Lecturer/);
  await reassign('unknown', 'primary');

  await assert.rejects(enrollStudentInProject('t', 'st', 'lecturer', 'electrical', { degreeType: 'masters', projectType: 'thesis' }), /Senior Lecturer/);
  put('users/st', { uid: 'st', role: 'student', roles: ['student'], facultyId: 'electrical', degreeType: 'masters', major: 'electrical_engineering' });
  const idea = (projectType: string) => call(submitIdea, { user: { uid: 'st', role: 'student', roles: ['student'] }, body: { supervisorId: 'lecturer', projectType, explanation: 'x' } });
  assert.match((await idea('thesis')).body.message, /does not supervise theses/);
  assert.doesNotMatch(JSON.stringify((await idea('project')).body), /supervise theses/);
});

test('rank edit: coordinator and above, own faculty only, never your own or a head’s; theses warning; pending theses link', async () => {
  const { listStaffRanks, setStaffRank } = await import('./staffRankEdit.js');
  const person = (uid: string, facultyId: string, over: Data = {}) => { staff(uid, 'supervisor', facultyId); Object.assign(store.get(`users/${uid}`)!.data, over); };
  person('ee1', 'electrical', { academicTitle: 'doctor', academicRank: 'senior_lecturer' });
  person('ee2', 'electrical');
  person('sci', 'sciences');
  person('head', 'electrical', { roles: ['supervisor', 'program_head'] });
  person('gone', 'electrical', { isActive: false });
  put('users/pupil', { uid: 'pupil', role: 'student', roles: ['student'], facultyId: 'electrical' });
  const body = { academicTitle: 'doctor', academicRank: 'lecturer' };

  const eeCoord = staff('eeCoord', 'administrative_secretary', 'all', [{ id: 's', facultyId: 'electrical', major: 'electrical_engineering' }]);
  const editors = [eeCoord, ...['faculty_admin', 'program_head', 'grad_school_head', 'dean', 'division_head'].map((r) => staff(`e_${r}`, r, 'electrical')),
    staff('e_school', 'school_head', 'electrical', [{ id: 's', facultyId: 'electrical', major: 'electrical_engineering' }])];
  for (const e of editors) {
    assert.deepEqual((await listStaffRanks(e)).map((r) => [r.id, r.canEdit]).sort(), [['ee1', true], ['ee2', true], ['head', false]], e.uid);
    await setStaffRank(e, 'ee2', body);
    await assert.rejects(setStaffRank(e, 'sci', body), code('OUT_OF_SCOPE'));
    await assert.rejects(setStaffRank(e, 'head', body), code('ADMIN_ONLY'));
    await assert.rejects(setStaffRank(e, 'pupil', body), code('NOT_FOUND'));
  }
  // No scope assigned yet: nobody.
  for (const e of [staff('noScope', 'administrative_secretary', 'all'), staff('noMajor', 'school_head', 'electrical')]) {
    assert.deepEqual(await listStaffRanks(e), []);
    await assert.rejects(setStaffRank(e, 'ee2', body), code('OUT_OF_SCOPE'));
  }
  const selfEditor = staff('self', 'supervisor', 'electrical', [{ id: 's', facultyId: 'electrical' }]);
  selfEditor.roles = store.get('users/self')!.data.roles = ['supervisor', 'administrative_secretary'];
  await assert.rejects(setStaffRank(selfEditor, 'self', body), code('OWN_RANK'));
  await setStaffRank(admin, 'head', body);
  await assert.rejects(setStaffRank(admin, 'ee1', { ...body, academicRank: 'king' }), code('INVALID'));

  // Lowering someone who supervises a thesis needs a confirmation; the thesis stays.
  put('projects/th', { facultyId: 'electrical', projectType: 'thesis', supervisorId: 'ee1', status: 'active' });
  put('projects/old', { facultyId: 'electrical', projectType: 'thesis', supervisorId: 'ee1', status: 'completed' });
  await assert.rejects(setStaffRank(eeCoord, 'ee1', body), (e: any) => e.code === 'THESES_AFFECTED' && e.theses === 1);
  assert.equal(store.get('users/ee1')!.data.academicRank, 'senior_lecturer');
  await setStaffRank(eeCoord, 'ee1', { ...body, confirm: true });
  assert.equal(store.get('users/ee1')!.data.academicRank, 'lecturer');
  assert.equal(store.get('projects/th')!.data.supervisorId, 'ee1');

  // Raising them links the thesis that waited for them.
  put('projects/wait', { facultyId: 'electrical', projectType: 'thesis', supervisorId: 'x', pendingSecondarySupervisorEmail: 'ee1@hit.ac.il' });
  await setStaffRank(eeCoord, 'ee1', { academicTitle: 'professor', academicRank: 'senior_lecturer' });
  assert.equal(store.get('projects/wait')!.data.secondarySupervisorId, 'ee1');

  const { getStaffRanks, putStaffRank } = await import('../controllers/staffRanksController.js');
  for (const u of [staff('plain', 'supervisor', 'electrical'), staff('coord', 'coordinator', 'electrical')]) {
    assert.equal((await call(getStaffRanks, { user: u })).status, 403);
    assert.equal((await call(putStaffRank, { user: u, params: { id: 'ee2' }, body })).status, 403);
  }
});
