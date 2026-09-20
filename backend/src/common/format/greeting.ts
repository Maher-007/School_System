/**
 * Time-aware greeting (brief §16C). No dependencies, deliberately.
 */

/**
 * "Good morning" / "Good afternoon" / "Good evening" in the user's own
 * timezone, not the server's. A parent in Accra should not be wished good
 * evening because the container happens to run in UTC.
 */
export function greetingFor(now: Date, timezone: string): string {
  let hour: number;

  try {
    hour = Number(
      new Intl.DateTimeFormat('en-GB', {
        hour: 'numeric',
        hour12: false,
        timeZone: timezone,
      }).format(now),
    );
  } catch {
    // An unknown timezone should not break the dashboard.
    hour = now.getUTCHours();
  }

  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}
