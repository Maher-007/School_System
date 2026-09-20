/**
 * Tests for logic that needs no infrastructure.
 *
 * Deliberately covers the things I asserted in review but never demonstrated:
 * that a cursor cannot be replayed across endpoints, that greetings respect the
 * user's timezone rather than the server's, and that a malformed duration is
 * rejected loudly rather than silently becoming NaN.
 */

import { ConfigService } from '@nestjs/config';
import { CursorService } from '../../src/common/pagination/cursor.service';
import { greetingFor } from '../../src/common/format/greeting';
import { maskPhone } from '../../src/common/format/phone';
import { parseDuration } from '../../src/common/time/duration';
import { ProblemException } from '../../src/common/problem';

/** A ConfigService stand-in; CursorService only reads one key. */
function configWith(secret: string): ConfigService<never, true> {
  return { get: () => secret } as unknown as ConfigService<never, true>;
}

describe('parseDuration', () => {
  it.each([
    ['10m', 600_000],
    ['30d', 2_592_000_000],
    ['12h', 43_200_000],
    ['45s', 45_000],
  ])('parses %s', (input, expected) => {
    expect(parseDuration(input)).toBe(expected);
  });

  it.each(['', '10', 'm10', '10 m', '-5m', '10y'])('rejects %p', (input) => {
    // A silent NaN here would make an access token expire at the epoch.
    expect(() => parseDuration(input)).toThrow(/Invalid duration/);
  });
});

describe('maskPhone', () => {
  it('reveals only the country code and last two digits', () => {
    const masked = maskPhone('+233244123456');
    expect(masked).toContain('+233');
    expect(masked).toContain('56');
    expect(masked).not.toContain('244123456');
  });
});

describe('greetingFor', () => {
  // 09:00 UTC is 09:00 in Accra (UTC+0) but 17:00 in Tokyo.
  const at09Utc = new Date('2026-09-20T09:00:00Z');

  it('greets by the user timezone, not the server', () => {
    expect(greetingFor(at09Utc, 'Africa/Accra')).toBe('Good morning');
    expect(greetingFor(at09Utc, 'Asia/Tokyo')).toBe('Good evening');
  });

  it('falls back rather than throwing on an unknown timezone', () => {
    expect(greetingFor(at09Utc, 'Not/AZone')).toBe('Good morning');
  });
});

describe('CursorService', () => {
  const cursors = new CursorService(configWith('test-secret-at-least-32-characters'));

  it('round-trips the parts it encodes', () => {
    const parts = ['2026-09-20T05:08:28.994Z', 'e9726cac-e073-4b0b-ad32-0fc2befe9d20'];
    expect(cursors.decode('users.list', cursors.encode('users.list', parts))).toEqual(parts);
  });

  it('rejects a tampered cursor', () => {
    const cursor = cursors.encode('users.list', ['a', 'b']);
    const tampered = `${cursor.slice(0, -4)}AAAA`;
    expect(() => cursors.decode('users.list', tampered)).toThrow(ProblemException);
  });

  it('refuses a cursor minted for a different endpoint', () => {
    // The security property claimed when the scope was bound into the
    // signature: a page reference from one list must not work on another.
    const cursor = cursors.encode('users.list', ['a', 'b']);
    expect(() => cursors.decode('students.list', cursor)).toThrow(ProblemException);
  });

  it('rejects a cursor signed with a different secret', () => {
    const other = new CursorService(configWith('a-completely-different-secret-value'));
    const cursor = other.encode('users.list', ['a', 'b']);
    expect(() => cursors.decode('users.list', cursor)).toThrow(ProblemException);
  });

  it('rejects truncated input', () => {
    expect(() => cursors.decode('users.list', 'AAAA')).toThrow(ProblemException);
  });
});
