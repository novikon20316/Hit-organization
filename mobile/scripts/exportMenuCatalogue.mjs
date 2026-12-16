// scripts/exportMenuCatalogue.mjs
// Writes web/lib/mobileMenuCatalogue.json: every menu option the mobile app
// defines, per role. The web's Menu Usage page (system_admin) needs the full
// list to show options nobody opened — the server only knows the clicked ones.
//
// Re-run after changing components/roleMenu.ts, from the mobile folder:
//   npx tsx scripts/exportMenuCatalogue.mjs
import { writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { roleNavCatalogue } from '../components/roleMenu.ts';

const ROLES = [
  'student', 'supervisor', 'secondary_supervisor', 'coordinator', 'administrative_secretary',
  'faculty_admin', 'program_head', 'division_head', 'dean', 'grad_school_head', 'school_head',
  'internal_examiner', 'system_admin',
];

const screen = (leaf) => ({
  key: leaf.key, icon: leaf.icon, label: leaf.label, ...(leaf.visible ? { conditional: true } : {}), ...(leaf.isHome ? { isHome: true } : {}),
});
const plain = (key, icon, he, en, isHome = false) => {
  const s = { key, icon, label: { he, en }, ...(isHome ? { isHome } : {}) };
  return { key, icon, label: s.label, screens: [s] };
};

// Tab rows drawn by the screen itself instead of roleMenu.ts:
// app/(tabs)/Activedashboard.tsx and app/examinor/home.tsx.
const OWN_TABS = {
  student: [plain('overview', '🏠', 'סקירה', 'Overview', true), plain('grades', '🎓', 'ציונים', 'Grades')],
  internal_examiner: [plain('projects', '🎓', 'הגנות לבחינה', 'Defenses', true), plain('schedule', '📅', 'לוח זמנים', 'Schedule')],
};

const out = Object.fromEntries(ROLES.map((role) => [role, [
  ...(OWN_TABS[role] ?? []),
  ...roleNavCatalogue(role).map((e) => ({ key: e.key, icon: e.icon, label: e.label, screens: e.tabs.map(screen) })),
]]));

for (const [role, items] of Object.entries(out)) {
  const keys = items.flatMap((i) => [...(i.key === i.screens[0].key ? [] : [i.key]), ...i.screens.map((s) => s.key)]);
  const dup = keys.find((k, i) => keys.indexOf(k) !== i);
  if (dup) throw new Error(`${role}: menu key "${dup}" is used twice — its clicks can't be told apart`);
}

const file = fileURLToPath(new URL('../../web/lib/mobileMenuCatalogue.json', import.meta.url));
writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);
console.log(`Wrote ${file}`);
