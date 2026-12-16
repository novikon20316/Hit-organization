'use client';

// app/admin/menu-usage/page.tsx
// system_admin only: how often each menu option is clicked, per platform and
// then per role — to find the options nobody uses. Counts are anonymous daily
// totals (server services/menuUsage.ts); the full list of options comes from
// the menus themselves, so one with no clicks at all still shows, as "never
// opened".

import { useEffect, useMemo, useState } from 'react';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { useRequireRole } from '@/hooks/useRequireRole';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiClient } from '@/lib/apiClient';
import { roleLabel } from '@/lib/i18n';
import type { MenuPlatform, MenuUsageResponse } from '@/lib/menuUsage';
import { MENU_ROLES, rankMenu, roleTotal, type MenuRow } from '@/lib/menuCatalogue';
import type { AppRole } from '@/lib/roles';

const ADMIN_ROLES: AppRole[] = ['system_admin'];
const PERIODS = [7, 30, 90] as const;

const formatDay = (day: string) => day.split('-').reverse().join('/');

function Toggle<T extends string | number>({ label, options, value, onChange }: {
  label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex overflow-hidden rounded-admin border border-admin-outline-variant">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`px-3 py-1.5 text-sm ${o.value === value ? 'bg-admin-primary font-semibold text-admin-on-primary' : 'bg-admin-surface text-admin-on-surface hover:bg-admin-surface-container-low'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function UsageRow({ row, max, lang }: { row: MenuRow; max: number; lang: 'he' | 'en' }) {
  const he = lang === 'he';
  const note = row.isHome
    ? (he ? 'נפתח לבד בכניסה' : 'opens by itself at sign-in')
    : row.conditional
      ? (he ? 'מוצג רק לחלק מהמשתמשים' : 'shown only to some users')
      : null;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-3 gap-y-1 py-1.5 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_3.5rem]">
      <span className="min-w-0 text-sm text-admin-on-surface">
        {row.label[lang]}
        {row.unused && (
          <span className="ms-2 whitespace-nowrap rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-bold text-danger">
            {he ? 'לא נפתח' : 'Never opened'}
          </span>
        )}
        {note && <span className="block text-[11px] text-admin-on-surface-variant">{note}</span>}
      </span>
      <span aria-hidden="true" className="order-last col-span-2 h-2 sm:order-none sm:col-span-1">
        {row.clicks > 0 && (
          <span className="block h-2 rounded-e bg-admin-primary" style={{ width: `${Math.max(1, (row.clicks / max) * 100)}%` }} />
        )}
      </span>
      <span className="text-end text-sm font-semibold tabular-nums text-admin-on-surface">{row.clicks.toLocaleString()}</span>
    </li>
  );
}

export default function MenuUsagePage() {
  const { loading: guardLoading, isAllowed } = useRequireRole(ADMIN_ROLES);
  const { lang } = useLanguage();
  const he = lang === 'he';

  const [platform, setPlatform] = useState<MenuPlatform>('web');
  const [days, setDays] = useState<number>(30);
  const [role, setRole] = useState<AppRole>('student');
  const [leastFirst, setLeastFirst] = useState(false);
  const [data, setData] = useState<MenuUsageResponse | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isAllowed) return;
    let cancelled = false;
    apiClient.get<MenuUsageResponse>(`/api/admin/menu-usage?days=${days}`)
      .then((res) => { if (!cancelled) { setData(res); setError(''); } })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load'); });
    return () => { cancelled = true; };
  }, [isAllowed, days]);

  const usage = data?.platforms[platform];
  const groups = useMemo(
    () => rankMenu(platform, role, usage?.roles[role] ?? {}, leastFirst),
    [platform, role, usage, leastFirst],
  );
  const rows = groups.flatMap((g) => g.rows);
  const max = Math.max(1, ...rows.map((r) => r.clicks));
  const unusedCount = rows.filter((r) => r.unused).length;

  if (guardLoading || !isAllowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-admin-surface">
        <p className="text-sm text-admin-on-surface-variant">…</p>
      </div>
    );
  }

  return (
    <DashboardShell
      title={he ? 'שימוש בתפריטים' : 'Menu Usage'}
      subtitle={he ? 'אילו אפשרויות בתפריט בשימוש ואילו לא' : 'Which menu options are used and which are not'}
    >
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <Toggle
            label={he ? 'פלטפורמה' : 'Platform'}
            value={platform}
            onChange={setPlatform}
            options={[{ value: 'web', label: he ? '💻 אתר' : '💻 Web' }, { value: 'mobile', label: he ? '📱 אפליקציה' : '📱 Mobile' }]}
          />
          <Toggle
            label={he ? 'תקופה' : 'Period'}
            value={days}
            onChange={setDays}
            options={PERIODS.map((d) => ({ value: d as number, label: he ? `${d} ימים` : `${d} days` }))}
          />
          <Toggle
            label={he ? 'סדר' : 'Order'}
            value={leastFirst ? 'least' : 'most'}
            onChange={(v) => setLeastFirst(v === 'least')}
            options={[{ value: 'most', label: he ? 'הכי בשימוש קודם' : 'Most used first' }, { value: 'least', label: he ? 'הכי פחות קודם' : 'Least used first' }]}
          />
        </div>

        <div role="group" aria-label={he ? 'תפקיד' : 'Role'} className="flex flex-wrap gap-2">
          {MENU_ROLES.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={r === role}
              onClick={() => setRole(r)}
              className={`rounded-full border px-3 py-1 text-xs ${
                r === role
                  ? 'border-admin-primary bg-admin-primary font-semibold text-admin-on-primary'
                  : 'border-admin-outline-variant bg-admin-surface text-admin-on-surface hover:bg-admin-surface-container-low'
              }`}
            >
              {roleLabel(r, lang)}{usage ? ` (${roleTotal(usage.roles[r]).toLocaleString()})` : ''}
            </button>
          ))}
        </div>

        {error && <p className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}
        {!data && !error && <p className="text-sm text-admin-on-surface-variant" role="status">{he ? 'טוען…' : 'Loading…'}</p>}

        {data && usage && (
          <section className="rounded-admin-lg border border-admin-outline-variant bg-admin-surface p-4 shadow-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-bold text-admin-primary">{roleLabel(role, lang)}</h2>
              {usage.firstDay && (
                <p className="text-sm text-admin-on-surface">
                  {he ? `${unusedCount} מסכים לא נפתחו מתוך ${rows.length}` : `${unusedCount} of ${rows.length} screens never opened`}
                </p>
              )}
            </div>

            {!usage.firstDay ? (
              <p className="py-6 text-center text-sm text-admin-on-surface-variant">
                {he ? 'עדיין לא נאספו נתונים לפלטפורמה הזו בתקופה שנבחרה.' : 'No data collected yet for this platform in the chosen period.'}
              </p>
            ) : (
              <>
                {usage.firstDay > data.fromDay && (
                  <p className="mt-2 rounded-md bg-admin-surface-container-low px-3 py-2 text-xs text-admin-on-surface">
                    {he
                      ? `יש נתונים רק מ-${formatDay(usage.firstDay)}. כדאי לחכות לפני שמסירים משהו.`
                      : `There is data only from ${formatDay(usage.firstDay)}. Wait before removing anything.`}
                  </p>
                )}
                <div className="mt-3 divide-y divide-admin-outline-variant">
                  {groups.map((g) => (
                    <div key={g.key} className="py-3">
                      {g.isGroup && (
                        <div className="flex items-baseline justify-between gap-3">
                          <h3 className="text-sm font-bold text-admin-on-surface"><span aria-hidden="true">{g.icon}</span> {g.label[lang]}</h3>
                          <span className="text-xs text-admin-on-surface-variant">
                            {he ? `סה"כ ${g.total.toLocaleString()}` : `Total ${g.total.toLocaleString()}`}
                          </span>
                        </div>
                      )}
                      <ul className={g.isGroup ? 'ps-5' : ''}>
                        {g.rows.map((row) => <UsageRow key={row.key} row={row} max={max} lang={lang} />)}
                      </ul>
                      {g.menuClicks > 0 && (
                        <p className="ps-5 text-[11px] text-admin-on-surface-variant">
                          {he
                            ? `מתוכם ${g.menuClicks.toLocaleString()} לחיצות על שם הקבוצה בתפריט, שפותחות את הלשונית הראשונה.`
                            : `Includes ${g.menuClicks.toLocaleString()} clicks on the group's name in the menu, which open its first tab.`}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        <p className="text-xs text-admin-on-surface-variant">
          {he
            ? 'נספרות רק לחיצות בתפריט ובלשוניות. מסך שנפתח מהתראה, מקישור או לבד בכניסה לא נספר. נשמר רק מספר לפי יום, פלטפורמה ותפקיד, בלי שם או זיהוי משתמש. אם יש רק אדם אחד בתפקיד, המספרים הם שלו.'
            : 'Only clicks in the menu and its tabs are counted. A screen opened from a notification, a link, or by itself at sign-in is not. Only a number per day, platform and role is kept, with no name or user ID. If only one person holds a role, its numbers are theirs.'}
        </p>
      </div>
    </DashboardShell>
  );
}
