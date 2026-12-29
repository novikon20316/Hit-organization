'use client';

// app/(auth)/signup/page.tsx
// Ported from mobile/app/(auth)/signup.tsx — same flow, same validation
// rules, same two-stage (form -> email verification) structure.

import { Select } from '@/components/ui/Select';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, sendEmailVerification, type User, type AuthError } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { apiClient } from '@/lib/apiClient';
import { HIT_FACULTIES, PROGRAM_DEGREE_LENGTHS } from '@/lib/faculties';
import { VALID_FACULTY_IDS } from '@/lib/roles';
import { resolveTrackPolicy, type StudentTrack } from '@/lib/studentTrack';
import { specializationsFor, SPECIALIZATION_LABELS } from '@/lib/specialization';
import { useLanguage } from '@/contexts/LanguageContext';
import { LanguageToggle } from '@/components/LanguageToggle';
import { SignupRequestSent } from '@/components/SignupRequestSent';
import { StaffFields, EMPTY_STAFF_DETAILS, type StaffDetails } from '@/components/StaffFields';
import { isStaffEmail, STAFF_EMAIL_DOMAIN } from '@/lib/staffRank';

const SELECTABLE_FACULTIES = VALID_FACULTY_IDS.filter((id) => id !== 'all');

// Mirrors server/src/services/emailValidation.ts's STUDENT_ALLOWED_EMAIL_DOMAINS
// — checked here too so a student never gets as far as creating a Firebase
// Auth account (and receiving a verification email) with a domain the
// backend will reject anyway at the sync step.
const STUDENT_ALLOWED_EMAIL_DOMAINS = ['gmail.com', 'my.hit.ac.il'];

function isAllowedStudentEmailDomain(value: string): boolean {
  const at = value.lastIndexOf('@');
  if (at === -1) return false;
  const domain = value.slice(at + 1).trim().toLowerCase();
  return STUDENT_ALLOWED_EMAIL_DOMAINS.includes(domain);
}

// Israeli ID (Teudat Zehut) check-digit validation, not just a 9-digit
// length check — each digit is weighted 1/2 alternating from the left, any
// two-digit product is folded to a single digit by summing its digits
// (e.g. 9*2=18 -> 1+8=9), and the total must be a multiple of 10.
function isValidStudentId(id: string): boolean {
  if (!/^\d{9}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < id.length; i++) {
    const product = Number(id[i]) * (i % 2 === 0 ? 1 : 2);
    sum += product > 9 ? product - 9 : product;
  }
  return sum % 10 === 0;
}

function isValidPhoneNumber(value: string): boolean {
  return /^\d{10}$/.test(value);
}

function getPasswordStrength(password: string, lang: 'he' | 'en'): { valid: boolean; errors: string[] } {
  const rules: Array<[boolean, string]> = [
    [password.length >= 8, lang === 'he' ? 'לפחות 8 תווים' : 'At least 8 characters'],
    [/[A-Z]/.test(password), lang === 'he' ? 'לפחות אות גדולה אחת' : 'At least 1 uppercase letter'],
    [/[a-z]/.test(password), lang === 'he' ? 'לפחות אות קטנה אחת' : 'At least 1 lowercase letter'],
    [/[0-9]/.test(password), lang === 'he' ? 'לפחות ספרה אחת' : 'At least 1 digit'],
    [/[^A-Za-z0-9]/.test(password), lang === 'he' ? 'לפחות סימן אחד (!@#$...)' : 'At least 1 symbol (!@#$...)'],
  ];
  const errors = rules.filter(([ok]) => !ok).map(([, msg]) => msg);
  return { valid: errors.length === 0, errors };
}

/** Creates the Firebase Auth account, or — if the email is already
 *  registered (e.g. the user closed the tab after creating the account but
 *  before verifying/syncing) — signs back into that same pending account
 *  instead of failing outright. */
async function getOrCreateAuthUser(email: string, password: string): Promise<{ user: User; alreadyVerified: boolean }> {
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    return { user: cred.user, alreadyVerified: false };
  } catch (err) {
    if ((err as AuthError).code !== 'auth/email-already-in-use') throw err;
    let cred;
    try {
      cred = await signInWithEmailAndPassword(auth, email, password);
    } catch {
      throw Object.assign(new Error('email-in-use-mismatched-password'), { code: 'auth/email-in-use-mismatched-password' });
    }
    return { user: cred.user, alreadyVerified: cred.user.emailVerified };
  }
}

export default function SignupPage() {
  const router = useRouter();
  const { lang } = useLanguage();

  // Staff give fewer details and always wait for their faculty's
  // administrative coordinator (server/src/services/signupRequests.ts).
  const [isStaff, setIsStaff] = useState(false);
  const [staffDetails, setStaffDetails] = useState<StaffDetails>(EMPTY_STAFF_DETAILS);
  const [displayName, setDisplayName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [studentId, setStudentId] = useState('');
  const [facultyId, setFacultyId] = useState('');
  const [programKey, setProgramKey] = useState('');
  const [yearOfStudy, setYearOfStudy] = useState<number | null>(null);
  const [chosenTrack, setChosenTrack] = useState<StudentTrack | null>(null);
  const [specialization, setSpecialization] = useState('');
  // Used for gendered wording on official forms ("מר"/"גברת").
  const [gender, setGender] = useState<'male' | 'female' | ''>('');

  const [stage, setStage] = useState<'form' | 'verify' | 'submitted'>('form');
  const [needsApproval, setNeedsApproval] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [pendingUser, setPendingUser] = useState<User | null>(null);

  const selectedFaculty = HIT_FACULTIES.find((f) => f.key === facultyId);
  const facultyPrograms = selectedFaculty?.programs ?? [];
  const selectedProgram = facultyPrograms.find((p) => p.key === programKey);
  const degreeType = selectedProgram?.level ?? null;
  const trackPolicy = selectedProgram ? resolveTrackPolicy(degreeType, selectedProgram.slug) : null;
  const specializationOptions = selectedProgram ? specializationsFor(degreeType, selectedProgram.slug, chosenTrack) : [];

  const yearOptions: number[] = (() => {
    if (!selectedProgram) return [];
    if (selectedProgram.level === 'masters') return [1, 2];
    const years = PROGRAM_DEGREE_LENGTHS[selectedProgram.slug] ?? PROGRAM_DEGREE_LENGTHS.default;
    return Array.from({ length: years }, (_, i) => i + 1);
  })();

  const passwordCheck = getPasswordStrength(password, lang);
  const emailOk = isStaff ? isStaffEmail(email) : isAllowedStudentEmailDomain(email);

  // First AND last name, as on the ID card — the server matches it against
  // the faculty's approved-students list (server/src/services/
  // studentNameMatch.ts), so a single word makes a false refusal likelier.
  const hasFullName = displayName.trim().split(/\s+/).filter((w) => w.length >= 2).length >= 2;

  // Every mandatory field still missing, in form order — shown under the
  // (disabled) Sign Up button so the student knows why they can't submit.
  const missingFields: string[] = (isStaff ? [
    !hasFullName && (lang === 'he' ? 'שם מלא (פרטי ומשפחה)' : 'Full name (first and last)'),
    !emailOk && (lang === 'he' ? 'דוא"ל' : 'Email'),
    !passwordCheck.valid && (lang === 'he' ? 'סיסמה' : 'Password'),
    !staffDetails.facultyId && (lang === 'he' ? 'פקולטה' : 'Faculty'),
    !staffDetails.academicTitle && (lang === 'he' ? 'תואר' : 'Title'),
    !staffDetails.academicRank && (lang === 'he' ? 'דרגה' : 'Rank'),
  ] : [
    !hasFullName && (lang === 'he' ? 'שם מלא (פרטי ומשפחה)' : 'Full name (first and last)'),
    !isValidPhoneNumber(phoneNumber) && (lang === 'he' ? 'טלפון' : 'Phone'),
    !emailOk && (lang === 'he' ? 'דוא"ל' : 'Email'),
    !isValidStudentId(studentId) && (lang === 'he' ? 'תעודת זהות' : 'Student ID'),
    !passwordCheck.valid && (lang === 'he' ? 'סיסמה' : 'Password'),
    !facultyId && (lang === 'he' ? 'פקולטה' : 'Faculty'),
    !programKey && (lang === 'he' ? 'תוכנית לימודים' : 'Program'),
    !yearOfStudy && (lang === 'he' ? 'שנת לימודים' : 'Year of study'),
    trackPolicy === 'signup_choice' && !chosenTrack && (lang === 'he' ? 'מסלול' : 'Track'),
    specializationOptions.length > 0 && !specialization && (lang === 'he' ? 'תחום התמחות' : 'Specialization'),
    !gender && (lang === 'he' ? 'מגדר' : 'Gender'),
  ]).filter((f): f is string => typeof f === 'string');

  const canSave = missingFields.length === 0;

  const finishRegistration = async (user: User) => {
    await user.getIdToken(true); // force refresh so email_verified is current on the next request
    if (isStaff) {
      await apiClient.submitStaffSignup({ displayName: displayName.trim(), ...staffDetails });
      setStage('submitted');
      await auth.signOut();
      return;
    }
    const res = await apiClient.syncUserProfile({
      newUid: user.uid,
      email,
      displayName,
      role: 'student',
      facultyId,
      degreeType: degreeType!,
      yearOfStudy: yearOfStudy!,
      major: selectedProgram!.slug,
      studentId,
      phoneNumber,
      chosenTrack: trackPolicy === 'signup_choice' ? chosenTrack! : undefined,
      specialization: specializationOptions.length > 0 ? specialization : undefined,
      ...(gender ? { gender } : {}),
    });
    if (!res.success) throw new Error(res.message ?? 'Sync failed');
    if (res.pendingApproval) {
      setStage('submitted');
      await auth.signOut();
      return;
    }

    // Small buffer so Firestore propagation completes before onAuthStateChanged
    // fires on the login page, same as mobile.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    router.replace('/login');
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    setError('');
    try {
      if (isStaff) setNeedsApproval(true);
      else {
        // Fail fast, before any Firebase Auth account is created — the entered
        // ID + chosen degree must be on the faculty's pre-uploaded roster.
        // POST /api/users/sync re-checks this authoritatively later; this is
        // purely so an ineligible registration doesn't leave a half-created
        // account behind.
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
        setNeedsApproval(byApproval);
      }

      const { user, alreadyVerified } = await getOrCreateAuthUser(email.trim(), password);

      if (alreadyVerified) {
        // Resuming a signup where the email was already confirmed but the
        // Firestore sync never completed — finish it now instead of sending
        // another verification email.
        await finishRegistration(user);
        return;
      }

      setPendingUser(user);
      await sendEmailVerification(user);
      setStage('verify');
    } catch (err) {
      const code = (err as AuthError)?.code;
      if (code === 'auth/email-already-in-use' || code === 'auth/email-in-use-mismatched-password') {
        setError(
          lang === 'he'
            ? 'כתובת האימייל כבר רשומה. אם זה החשבון שלך, התחבר או אפס סיסמה.'
            : "This email is already registered. If it's yours, log in or reset your password."
        );
      } else if (code === 'auth/weak-password') {
        setError(lang === 'he' ? 'הסיסמה חלשה מדי.' : 'Password is too weak.');
      } else if (isStaff && !code && err instanceof Error) {
        setError(err.message); // the server's own answer, e.g. "you already have an account"
      } else {
        setError(lang === 'he' ? 'ההרשמה נכשלה. נסה שוב.' : 'Registration failed. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleContinueAfterVerify = async () => {
    const user = pendingUser ?? auth.currentUser;
    if (!user) {
      setError(lang === 'he' ? 'אנא התחל מחדש את ההרשמה.' : 'Please restart signup.');
      setStage('form');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await user.reload();
      if (!user.emailVerified) {
        setError(
          lang === 'he'
            ? 'עדיין לא מאומת. בדוק את תיבת הדואר שלך (כולל ספאם) ולחץ על קישור האימות.'
            : 'Not verified yet. Check your inbox (including spam) and click the verification link.'
        );
        return;
      }
      await finishRegistration(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  };

  const handleResendEmail = async () => {
    const user = pendingUser ?? auth.currentUser;
    if (!user) return;
    setResending(true);
    setError('');
    try {
      await sendEmailVerification(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend email.');
    } finally {
      setResending(false);
    }
  };

  const inputCls = 'w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-primary focus:bg-surface focus:outline-none disabled:opacity-60';

  if (stage === 'submitted') {
    return <SignupRequestSent />;
  }

  if (stage === 'verify') {
    return (
      <div className="flex min-h-screen flex-col bg-paper">
        <header className="flex justify-end p-4">
          <LanguageToggle />
        </header>
        <main className="flex flex-1 items-center justify-center px-4 pb-16">
          <div className="w-full max-w-sm text-center">
            <p className="text-3xl">📧</p>
            <h1 className="mt-2 text-xl font-semibold text-ink">{lang === 'he' ? 'אמת את כתובת הדוא"ל שלך' : 'Verify your email'}</h1>
            <p className="mt-2 text-sm text-muted">
              {lang === 'he' ? `שלחנו קישור אימות אל ${email}. לחץ עליו ואז חזור לכאן.` : `We sent a verification link to ${email}. Click it, then come back here.`}
            </p>
            {needsApproval && (
              <p className="mt-3 rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink">
                {lang === 'he'
                  ? 'לאחר האימות הפרטים שלך יישלחו לאישור הרכז/ת המנהלי/ת.'
                  : 'Once verified, your details will be sent to the administrative coordinator for approval.'}
              </p>
            )}

            {error && <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

            <button
              type="button"
              onClick={handleContinueAfterVerify}
              disabled={saving}
              className="mt-5 w-full rounded-lg bg-primary py-2.5 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:opacity-60"
            >
              {saving ? '…' : lang === 'he' ? 'אימתתי — המשך' : "I've verified — Continue"}
            </button>
            <button type="button" onClick={handleResendEmail} disabled={resending} className="mt-3 w-full text-center text-sm text-primary hover:underline">
              {resending ? '…' : lang === 'he' ? 'שלח שוב את מייל האימות' : 'Resend verification email'}
            </button>
          </div>
        </main>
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
            <h1 className="text-2xl font-semibold tracking-tight text-ink">{isStaff ? (lang === 'he' ? 'הרשמת סגל' : 'Staff Sign Up') : lang === 'he' ? 'הרשמת סטודנט' : 'Student Sign Up'}</h1>
            <p className="mt-1 text-sm text-muted">
              {isStaff
                ? (lang === 'he' ? 'הפרטים יישלחו לאישור הרכז/ת המנהלי/ת של הפקולטה' : 'Your details will be sent to your faculty’s administrative coordinator for approval')
                : lang === 'he' ? 'הפרטים ייבדקו מול רשימת הסטודנטים המאושרים של הפקולטה' : "Your details will be checked against your faculty's approved students list"}
            </p>
          </div>

          <div className="mb-4 grid grid-cols-2 gap-2" role="group" aria-label={lang === 'he' ? 'סוג הרשמה' : 'Sign up as'}>
            {[false, true].map((staff) => (
              <button
                key={String(staff)}
                type="button"
                aria-pressed={isStaff === staff}
                disabled={saving}
                onClick={() => { setIsStaff(staff); setError(''); }}
                className={`rounded-lg border px-3 py-2 text-sm font-semibold ${isStaff === staff ? 'border-primary bg-primary text-primary-ink' : 'border-line bg-surface text-ink'}`}
              >
                {staff ? (lang === 'he' ? 'איש/אשת סגל' : 'Staff') : (lang === 'he' ? 'סטודנט/ית' : 'Student')}
              </button>
            ))}
          </div>

          <form onSubmit={handleSave} className="role-rail rounded-[var(--radius)] border border-line bg-surface p-6 shadow-sm" style={{ '--rail-color': 'var(--primary)' } as React.CSSProperties}>
            <p className="mb-3 text-xs text-muted">
              <span className="text-danger" aria-hidden="true">* </span>
              {lang === 'he' ? 'שדה חובה. לא ניתן להירשם לפני מילוי כל שדות החובה.' : 'Required field. You can’t sign up until every required field is filled in.'}
            </p>
            <div className="grid gap-3">
              <Field label={isStaff ? (lang === 'he' ? 'שם מלא (פרטי ומשפחה)' : 'Full name (first and last)') : lang === 'he' ? 'שם מלא (פרטי ומשפחה, כפי שבתעודת הזהות)' : 'Full name (first and last, as on your ID card)'}>
                <input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className={inputCls}
                  required
                  autoComplete="name"
                  aria-invalid={displayName.trim().length > 0 && !hasFullName}
                  aria-describedby={displayName.trim().length > 0 && !hasFullName ? 'name-error' : undefined}
                />
                {displayName.trim().length > 0 && !hasFullName && (
                  <p id="name-error" role="alert" className="mt-1 text-xs text-danger">
                    {lang === 'he' ? 'יש להזין שם פרטי ושם משפחה' : 'Please enter your first and last name'}
                  </p>
                )}
              </Field>

              {!isStaff && (
              <Field label={lang === 'he' ? 'טלפון (10 ספרות)' : 'Phone (10 digits)'}>
                <input
                  dir="ltr"
                  inputMode="numeric"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  className={inputCls}
                  aria-invalid={phoneNumber.length > 0 && !isValidPhoneNumber(phoneNumber)}
                  aria-describedby={phoneNumber.length > 0 && !isValidPhoneNumber(phoneNumber) ? 'phone-error' : undefined}
                  required
                />
                {phoneNumber.length > 0 && !isValidPhoneNumber(phoneNumber) && (
                  <p id="phone-error" role="alert" className="mt-1 text-xs text-danger">
                    {lang === 'he' ? 'מספר טלפון חייב להכיל בדיוק 10 ספרות' : 'Phone number must be exactly 10 digits'}
                  </p>
                )}
              </Field>
              )}

              <Field label={lang === 'he' ? 'דוא"ל' : 'Email'}>
                <input
                  type="email"
                  dir="ltr"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputCls}
                  aria-invalid={email.length > 0 && !emailOk}
                  aria-describedby={email.length > 0 && !emailOk ? 'email-hint email-error' : 'email-hint'}
                  required
                />
                <p id="email-hint" className="mt-1 text-xs text-muted">
                  {lang === 'he' ? 'יש לכתוב את כתובת הדוא"ל של HIT ' : 'Write your HIT email '}
                  (<bdi dir="ltr">@{isStaff ? STAFF_EMAIL_DOMAIN : 'my.hit.ac.il'}</bdi>)
                  {lang === 'he' ? ' ולא כתובת פרטית.' : ', not your personal one.'}
                </p>
                {email.length > 0 && !emailOk && (
                  <p id="email-error" role="alert" className="mt-1 text-xs text-danger">
                    {isStaff
                      ? (lang === 'he' ? `יש להשתמש בכתובת @${STAFF_EMAIL_DOMAIN} בלבד` : `Must be an @${STAFF_EMAIL_DOMAIN} address`)
                      : lang === 'he'
                      ? `יש להשתמש בכתובת ${STUDENT_ALLOWED_EMAIL_DOMAINS.map((d) => `@${d}`).join(' או ')} בלבד`
                      : `Must be an ${STUDENT_ALLOWED_EMAIL_DOMAINS.map((d) => `@${d}`).join(' or ')} address`}
                  </p>
                )}
              </Field>

              {!isStaff && (
              <Field label={lang === 'he' ? 'מספר תעודת זהות (9 ספרות)' : 'Student ID (9 digits)'}>
                <input
                  dir="ltr"
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value.replace(/\D/g, '').slice(0, 9))}
                  className={inputCls}
                  aria-invalid={studentId.length > 0 && !isValidStudentId(studentId)}
                  aria-describedby={studentId.length > 0 && !isValidStudentId(studentId) ? 'studentid-error' : undefined}
                  required
                />
                {studentId.length > 0 && !isValidStudentId(studentId) && (
                  <p id="studentid-error" role="alert" className="mt-1 text-xs text-danger">
                    {lang === 'he' ? 'מספר תעודת הזהות אינו תקין. בדוק את הספרות שהזנת' : 'Invalid ID number. Please check the digits you entered'}
                  </p>
                )}
              </Field>
              )}

              <Field label={lang === 'he' ? 'סיסמה' : 'Password'}>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    dir="ltr"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={`${inputCls} pr-11`}
                    aria-invalid={password.length > 0 && !passwordCheck.valid}
                    aria-describedby={password.length > 0 && !passwordCheck.valid ? 'password-errors' : undefined}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    // Fixed to the right regardless of page language direction
                    // — the input above is forced dir="ltr", so a logical
                    // `end-*` position would flip to the left in Hebrew/RTL
                    // mode and sit on top of the password text.
                    className="absolute inset-y-0 right-2 flex items-center px-2 text-sm text-muted hover:text-ink"
                    aria-label={showPassword ? (lang === 'he' ? 'הסתר סיסמה' : 'Hide password') : (lang === 'he' ? 'הצג סיסמה' : 'Show password')}
                  >
                    {showPassword ? '🙈' : '👁️'}
                  </button>
                </div>
                {password.length > 0 && !passwordCheck.valid && (
                  <ul id="password-errors" role="alert" className="mt-1.5 grid gap-0.5">
                    {passwordCheck.errors.map((msg) => (
                      <li key={msg} className="text-xs text-danger">
                        · {msg}
                      </li>
                    ))}
                  </ul>
                )}
              </Field>

              {isStaff ? <StaffFields value={staffDetails} onChange={setStaffDetails} lang={lang} /> : (<>
              <Field label={lang === 'he' ? 'פקולטה' : 'Faculty'}>
                <Select
                  value={facultyId}
                  onChange={(e) => {
                    const newFacultyId = e.target.value;
                    setFacultyId(newFacultyId);
                    const programs = HIT_FACULTIES.find((f) => f.key === newFacultyId)?.programs ?? [];
                    setProgramKey(programs.length === 1 ? programs[0]!.key : '');
                    setYearOfStudy(null);
                    setChosenTrack(null);
                    setSpecialization('');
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
                    setChosenTrack(null);
                    setSpecialization('');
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
                <Select value={yearOfStudy ?? ''} onChange={(e) => setYearOfStudy(Number(e.target.value))} className={inputCls} disabled={!programKey}>
                  <option value="">{lang === 'he' ? 'בחר שנה' : 'Select year'}</option>
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </Select>
              </Field>

              {trackPolicy === 'signup_choice' && (
                <Field label={lang === 'he' ? 'מסלול' : 'Track'}>
                  <div className="grid grid-cols-2 gap-2">
                    {(['thesis', 'project'] as const).map((track) => (
                      <button
                        key={track}
                        type="button"
                        onClick={() => {
                          setChosenTrack(track);
                          setSpecialization('');
                        }}
                        aria-pressed={chosenTrack === track}
                        className={`rounded-lg border px-3 py-2 text-sm font-medium ${
                          chosenTrack === track ? 'border-primary bg-primary/10 text-primary' : 'border-line bg-paper text-ink'
                        }`}
                      >
                        {track === 'thesis' ? (lang === 'he' ? 'תזה' : 'Thesis') : (lang === 'he' ? 'פרויקט' : 'Project')}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs text-muted">
                    {lang === 'he'
                      ? 'בחירה זו סופית ולא ניתן לשנותה בעצמך לאחר ההרשמה.'
                      : 'This choice is final — you will not be able to change it yourself after signing up.'}
                  </p>
                </Field>
              )}

              <Field label={lang === 'he' ? 'מגדר' : 'Gender'}>
                <Select value={gender} onChange={(e) => setGender(e.target.value as 'male' | 'female' | '')} className={inputCls}>
                  <option value="">{lang === 'he' ? 'בחר/י' : 'Select'}</option>
                  <option value="male">{lang === 'he' ? 'זכר' : 'Male'}</option>
                  <option value="female">{lang === 'he' ? 'נקבה' : 'Female'}</option>
                </Select>
                <p className="mt-1.5 text-xs text-muted">{lang === 'he' ? 'משמש לפנייה נכונה בטפסים רשמיים (למשל "מר" / "גברת").' : 'Used for correct wording on official forms (e.g. "Mr." / "Ms.").'}</p>
              </Field>

              {specializationOptions.length > 0 && (
                <Field label={lang === 'he' ? 'תחום התמחות' : 'Specialization'}>
                  <Select value={specialization} onChange={(e) => setSpecialization(e.target.value)} className={inputCls}>
                    <option value="">{lang === 'he' ? 'בחר תחום' : 'Select specialization'}</option>
                    {specializationOptions.map((key) => (
                      <option key={key} value={key}>
                        {SPECIALIZATION_LABELS[key]?.[lang] ?? key}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              </>)}
            </div>

            {error && <p className="mt-4 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>}

            <p className="mt-4 text-center text-xs text-muted">
              {lang === 'he' ? 'בהרשמה הנך מאשר/ת שקראת את ' : 'By signing up you agree to our '}
              <Link href="/privacy-policy" className="text-primary hover:underline">
                {lang === 'he' ? 'מדיניות הפרטיות' : 'Privacy Policy'}
              </Link>
              {lang === 'he' ? '.' : '.'}
            </p>

            <button
              type="submit"
              disabled={!canSave || saving}
              className="mt-3 w-full rounded-lg bg-primary py-2.5 text-sm font-semibold text-primary-ink hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {saving ? '…' : lang === 'he' ? 'הרשמה' : 'Sign Up'}
            </button>
            {missingFields.length > 0 && (
              <p className="mt-2 text-center text-xs text-muted" aria-live="polite">
                {lang === 'he' ? 'כדי להירשם יש למלא: ' : 'To sign up, fill in: '}
                {missingFields.join(', ')}
              </p>
            )}
          </form>

          <button type="button" onClick={() => router.replace('/login')} className="mt-4 w-full text-center text-sm text-primary hover:underline">
            {lang === 'he' ? 'כבר יש לך חשבון? התחבר' : 'Already have an account? Log in'}
          </button>
        </div>
      </main>
    </div>
  );
}

// Every signup field is mandatory — marked with a red asterisk (and a
// screen-reader "required" via each input's own `required` attribute).
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-ink">
        {label}
        <span className="text-danger" aria-hidden="true"> *</span>
      </span>
      {children}
    </label>
  );
}
