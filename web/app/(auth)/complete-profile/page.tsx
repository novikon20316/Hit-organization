'use client';

// app/(auth)/complete-profile/page.tsx
// Reached only from login/page.tsx's "Continue with Google" flow, for a
// Google identity with no matching Firestore users/{uid} doc — i.e. a
// genuinely new account, not an existing one (existing accounts either log
// straight in, or go through the linking-password prompt on the login page
// itself). Google already gives us a verified email + display name; this
// collects the same academic-info fields self-signup's second half does
// (studentId/faculty/program/year/phone), then calls the exact same,
// unmodified POST /api/users/sync self-signup uses — no server changes were
// needed for this feature (see the plan for why: syncData already gates on
// the ID token's own email_verified claim, which Google-issued tokens always
// satisfy, validates newUid against the caller's own uid, and hard-locks
// role to 'student').

import { Select } from '@/components/ui/Select';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { auth } from '@/lib/firebase';
import { apiClient } from '@/lib/apiClient';
import { HIT_FACULTIES, PROGRAM_DEGREE_LENGTHS } from '@/lib/faculties';
import { VALID_FACULTY_IDS, getHomeRoute, type UserDoc } from '@/lib/roles';
import { useMaintenanceCheck } from '@/hooks/useMaintenanceCheck';
import { useLanguage } from '@/contexts/LanguageContext';
import { LanguageToggle } from '@/components/LanguageToggle';
import { SignupRequestSent } from '@/components/SignupRequestSent';
import { StaffFields, EMPTY_STAFF_DETAILS, type StaffDetails } from '@/components/StaffFields';
import { isStaffEmail } from '@/lib/staffRank';
import { signupRequestNotice } from '@/lib/signupRequests';

const SELECTABLE_FACULTIES = VALID_FACULTY_IDS.filter((id) => id !== 'all');

function isValidStudentId(id: string): boolean {
  return /^\d{9}$/.test(id);
}

function isValidPhoneNumber(value: string): boolean {
  return /^\d{10}$/.test(value);
}

export default function CompleteProfilePage() {
  const router = useRouter();
  const { lang } = useLanguage();
  const checkMaintenance = useMaintenanceCheck();

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [studentId, setStudentId] = useState('');
  const [facultyId, setFacultyId] = useState('');
  const [programKey, setProgramKey] = useState('');
  const [yearOfStudy, setYearOfStudy] = useState<number | null>(null);
  const [staffDetails, setStaffDetails] = useState<StaffDetails>(EMPTY_STAFF_DETAILS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // This screen only makes sense for an already-Google-authenticated,
  // Firestore-doc-less session — reached by navigation from login/page.tsx,
  // never by a direct URL visit with no session at all.
  useEffect(() => {
    const user = auth.currentUser;
    if (!user) {
      router.replace('/login');
      return;
    }
    setDisplayName(user.displayName ?? '');
    setEmail(user.email ?? '');
    setCheckingAuth(false);
    // Turned down before: say why, so they can fix it here.
    void signupRequestNotice(document.documentElement.lang === 'en' ? 'en' : 'he').then((n) => { if (n) setError(n.message); });
  }, [router]);

  const selectedFaculty = HIT_FACULTIES.find((f) => f.key === facultyId);
  const facultyPrograms = selectedFaculty?.programs ?? [];
  const selectedProgram = facultyPrograms.find((p) => p.key === programKey);
  const degreeType = selectedProgram?.level ?? null;

  const yearOptions: number[] = (() => {
    if (!selectedProgram) return [];
    if (selectedProgram.level === 'masters') return [1, 2];
    const years = PROGRAM_DEGREE_LENGTHS[selectedProgram.slug] ?? PROGRAM_DEGREE_LENGTHS.default;
    return Array.from({ length: years }, (_, i) => i + 1);
  })();

  // Students have @my.hit.ac.il (or Gmail); an @hit.ac.il mailbox is staff,
  // who wait for their faculty's administrative coordinator.
  const isStaff = isStaffEmail(email);

  const canSave = isStaff
    ? displayName.trim().split(/\s+/).filter((w) => w.length >= 2).length >= 2 && Object.values(staffDetails).every(Boolean)
    : Boolean(
    isValidPhoneNumber(phoneNumber) && isValidStudentId(studentId) && facultyId && programKey && yearOfStudy
  );

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const user = auth.currentUser;
    if (!canSave || saving || !user) return;
    setSaving(true);
    setError('');
    try {
      if (isStaff) {
        await user.getIdToken(true);
        await apiClient.submitStaffSignup({ displayName: displayName.trim(), ...staffDetails });
        setSubmitted(true);
        await auth.signOut();
        return;
      }
      // Same fail-fast pre-check self-signup does — POST /api/users/sync
      // re-checks this authoritatively regardless.
      const eligibility = await apiClient.verifyStudentEligibility({
        studentId,
        facultyId,
        degreeType: degreeType!,
        major: selectedProgram?.slug ?? null,
      });
      // Not confirmed by the list, but this faculty reviews such signups —
      // carry on with a HIT email; the server files it as a request.
      const byApproval = !eligibility.eligible && !!eligibility.canRequestApproval
        && email.trim().toLowerCase().endsWith(`@${eligibility.requestEmailDomain}`);
      if (!eligibility.eligible && !byApproval) {
        setError(
          eligibility.message ||
            (lang === 'he'
              ? 'תעודת הזהות שהוזנה אינה נמצאת ברשימת הסטודנטים המאושרים. פנה לרכז הפקולטה שלך.'
              : 'This ID number was not found on the approved students list. Please contact your faculty coordinator.')
        );
        return;
      }

      await user.getIdToken(true);
      const res = await apiClient.syncUserProfile({
        newUid: user.uid,
        email,
        displayName: displayName || email,
        role: 'student',
        facultyId,
        degreeType: degreeType!,
        yearOfStudy: yearOfStudy!,
        major: selectedProgram!.slug,
        studentId,
        phoneNumber,
      });
      if (!res.success) throw new Error(res.message ?? 'Sync failed');
      if (res.pendingApproval) {
        setSubmitted(true);
        await auth.signOut();
        return;
      }

      // Already in a live, Google-verified session — no need for the
      // email-verification-flow's "go back to /login" hop.
      const maintenance = await checkMaintenance('student');
      if (maintenance.blocked) {
        const params = new URLSearchParams({ title: maintenance.title, endsAt: maintenance.endsAt ?? '' });
        router.replace(`/maintenance?${params.toString()}`);
        return;
      }
      router.replace(getHomeRoute('student' as UserDoc['role']));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-primary focus:bg-surface focus:outline-none disabled:opacity-60';

  if (submitted) return <SignupRequestSent />;

  if (checkingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <p className="text-sm text-muted">…</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <header className="flex justify-end p-4">
        <LanguageToggle />
      </header>

      <main className="flex flex-1 items-center justify-center px-4 pb-16">
        <div className="w-full max-w-lg">
          <div className="mb-6 text-center">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">
              {isStaff ? (lang === 'he' ? 'הרשמת סגל' : 'Staff Sign Up') : lang === 'he' ? 'השלמת פרטי לימודים' : 'Complete Your Academic Info'}
            </h1>
            <p className="mt-1 text-sm text-muted">
              {isStaff
                ? (lang === 'he' ? `מחובר/ת כ-${email} · הפרטים יישלחו לאישור הרכז/ת המנהלי/ת של הפקולטה` : `Signed in as ${email} · your details will be sent to your faculty’s administrative coordinator for approval`)
                : lang === 'he'
                ? `מחובר/ת כ-${email} · הפרטים ייבדקו מול רשימת הסטודנטים המאושרים של הפקולטה`
                : `Signed in as ${email} · your details will be checked against your faculty's approved students list`}
            </p>
          </div>

          <form
            onSubmit={handleSave}
            className="role-rail rounded-[var(--radius)] border border-line bg-surface p-6 shadow-sm"
            style={{ '--rail-color': 'var(--primary)' } as React.CSSProperties}
          >
            <div className="grid gap-3">
              <Field label={lang === 'he' ? 'שם מלא' : 'Full Name'}>
                <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={inputCls} required />
              </Field>

              {isStaff ? <StaffFields value={staffDetails} onChange={setStaffDetails} lang={lang} /> : (<>
              <Field label={lang === 'he' ? 'טלפון (10 ספרות)' : 'Phone (10 digits)'}>
                <input
                  dir="ltr"
                  inputMode="numeric"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  className={inputCls}
                  required
                />
                {phoneNumber.length > 0 && !isValidPhoneNumber(phoneNumber) && (
                  <p className="mt-1 text-xs text-danger">
                    {lang === 'he' ? 'מספר טלפון חייב להכיל בדיוק 10 ספרות' : 'Phone number must be exactly 10 digits'}
                  </p>
                )}
              </Field>

              <Field label={lang === 'he' ? 'מספר תעודת זהות (9 ספרות)' : 'Student ID (9 digits)'}>
                <input
                  dir="ltr"
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value.replace(/\D/g, '').slice(0, 9))}
                  className={inputCls}
                  required
                />
              </Field>

              <Field label={lang === 'he' ? 'פקולטה' : 'Faculty'}>
                <Select
                  value={facultyId}
                  onChange={(e) => {
                    const newFacultyId = e.target.value;
                    setFacultyId(newFacultyId);
                    const programs = HIT_FACULTIES.find((f) => f.key === newFacultyId)?.programs ?? [];
                    setProgramKey(programs.length === 1 ? programs[0]!.key : '');
                    setYearOfStudy(null);
                  }}
                  className={inputCls}
                >
                  <option value="">{lang === 'he' ? 'בחר פקולטה' : 'Select faculty'}</option>
                  {SELECTABLE_FACULTIES.map((id) => {
                    const f = HIT_FACULTIES.find((hf) => hf.key === id);
                    return (
                      <option key={id} value={id}>
                        {f ? f.label[lang] : id}
                      </option>
                    );
                  })}
                </Select>
              </Field>

              <Field label={lang === 'he' ? 'תוכנית לימודים' : 'Program'}>
                <Select
                  value={programKey}
                  onChange={(e) => {
                    setProgramKey(e.target.value);
                    setYearOfStudy(null);
                  }}
                  className={inputCls}
                  disabled={!facultyId || facultyPrograms.length === 1}
                >
                  <option value="">{lang === 'he' ? 'בחר תוכנית' : 'Select program'}</option>
                  {facultyPrograms.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label[lang]}
                    </option>
                  ))}
                </Select>
                {facultyId && facultyPrograms.length === 1 && (
                  <p className="mt-1 text-xs text-muted">
                    {lang === 'he' ? 'לפקולטה זו יש רק תוכנית לימודים אחת' : 'This faculty only offers one program'}
                  </p>
                )}
              </Field>

              <Field label={lang === 'he' ? 'שנת לימודים' : 'Year of Study'}>
                <Select
                  value={yearOfStudy ?? ''}
                  onChange={(e) => setYearOfStudy(Number(e.target.value))}
                  className={inputCls}
                  disabled={!programKey}
                >
                  <option value="">{lang === 'he' ? 'בחר שנה' : 'Select year'}</option>
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </Select>
              </Field>
              </>)}
            </div>

            {error && <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

            <button
              type="submit"
              disabled={!canSave || saving}
              className="mt-4 w-full rounded-lg bg-primary py-2.5 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {saving ? '…' : lang === 'he' ? 'סיום הרשמה' : 'Finish Sign Up'}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-ink">{label}</span>
      {children}
    </label>
  );
}
