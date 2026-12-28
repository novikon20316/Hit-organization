'use client';

// Last step of a signup the approved-students list didn't confirm: it now
// waits for the administrative coordinator (lib/signupRequests.ts).

import Link from 'next/link';
import { LanguageToggle } from '@/components/LanguageToggle';
import { useLanguage } from '@/contexts/LanguageContext';

export function SignupRequestSent() {
  const { lang } = useLanguage();
  const he = lang === 'he';
  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <header className="flex justify-end p-4">
        <LanguageToggle />
      </header>
      <main className="flex flex-1 items-center justify-center px-4 pb-16">
        <div className="w-full max-w-sm text-center" role="status">
          <p className="text-3xl" aria-hidden="true">⏳</p>
          <h1 className="mt-2 text-xl font-semibold text-ink">{he ? 'הבקשה נשלחה לאישור' : 'Your request was sent for approval'}</h1>
          <p className="mt-2 text-sm text-muted">
            {he
              ? 'הרכז/ת המנהלי/ת של התוכנית יבדקו את הפרטים שלך. נשלח לך דוא"ל כשתתקבל החלטה, ועד אז לא ניתן להיכנס למערכת.'
              : 'Your program’s administrative coordinator will check your details. We’ll email you once it’s decided; until then you can’t sign in.'}
          </p>
          <Link href="/login" className="mt-5 inline-block text-sm text-primary hover:underline">
            {he ? 'חזרה להתחברות' : 'Back to sign in'}
          </Link>
        </div>
      </main>
    </div>
  );
}
