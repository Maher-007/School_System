/**
 * Authenticator codes for the journeys, as an app on a phone would show them
 * (RFC 6238: HMAC-SHA1, 30 seconds, 6 digits).
 */

import { createHmac } from 'node:crypto';

/** The dev superadmin's and admin's secret, published in api/app/common/dev_accounts.py. */
export const DEV_TOTP_SECRET = 'LRASLZXFGVZIR2SQJYG73JNC3GNK6YUE';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(secret: string): Buffer {
  const bits = [...secret.replace(/[\s=]/g, '').toUpperCase()]
    .map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const number = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}

/** Milliseconds until the next code, plus a second's margin. */
export function untilNextCode(at = Date.now()): number {
  return 30_000 - (at % 30_000) + 1_000;
}
