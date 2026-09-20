/**
 * Pagination contracts from 02-api-surface.md §3.4.
 *
 * Keyset is the default for anything that grows without bound. Offset is used
 * only for small, bounded admin lists, where a total count is cheap and useful.
 */

import { z } from 'zod';

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;
export const MAX_EXPORT_LIMIT = 1000;

/** Query parameters for a keyset-paginated list. */
export const keysetQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  /** Opaque, HMAC-signed. Rejected with MALFORMED_CURSOR if tampered with. */
  cursor: z.string().min(1).optional(),
});
export type KeysetQuery = z.infer<typeof keysetQuerySchema>;

/** Query parameters for an offset-paginated list. */
export const offsetQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(25),
});
export type OffsetQuery = z.infer<typeof offsetQuerySchema>;

export interface KeysetPage {
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

export interface OffsetPage {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

/** Every collection response, even a short one, carries a page object. */
export interface Paginated<T, P = KeysetPage> {
  data: T[];
  page: P;
}

export type KeysetResult<T> = Paginated<T, KeysetPage>;
export type OffsetResult<T> = Paginated<T, OffsetPage>;
