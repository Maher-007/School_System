/**
 * Duration parsing. No dependencies, deliberately.
 */

/**
 * Parses `10m`, `30d`, `12h`, `45s` into milliseconds.
 *
 * Throws rather than returning NaN: a silently invalid duration would make an
 * access token expire at the epoch, or a deny-list entry outlive its purpose.
 */
export function parseDuration(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid duration "${value}". Use a form like 10m, 12h or 30d.`);
  }
  const amount = Number(match[1]);
  const unit = match[2] as 's' | 'm' | 'h' | 'd';
  const multiplier = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
  return amount * multiplier;
}
