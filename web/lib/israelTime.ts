// lib/israelTime.ts
// Booked times (seminars, defenses) are stored as an Israel day + "HH:MM".
// Whether one has arrived is decided on Israel's clock, never the device's
// own time zone. Mirrored in mobile/utils/israelTime.ts.

/** The moment `ms` on Israel's clock, as "YYYY-MM-DDTHH:MM" (sorts as time). */
export function israelClock(ms: number): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Today's date in Israel, "YYYY-MM-DD". */
export function israelToday(): string {
  return israelClock(Date.now()).slice(0, 10);
}

/** Whether a defense is over. Its date is stored as midnight of the day with
 *  the hour kept separately, so comparing the date alone to now calls it over
 *  from the first minute of the day. With no hour set, it is over once the
 *  whole day has passed. */
export function defenseIsOver(
  day: Date | null,
  m: { defenseTime?: string | null; defenseDurationMinutes?: number | null },
  now: number,
): boolean {
  if (!day) return false;
  const date = israelClock(day.getTime()).slice(0, 10);
  if (!m.defenseTime) return date < israelClock(now).slice(0, 10);
  return `${date}T${m.defenseTime}` <= israelClock(now - (m.defenseDurationMinutes ?? 0) * 60_000);
}
