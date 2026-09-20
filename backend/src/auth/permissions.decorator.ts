/**
 * Route authorization metadata — 02-api-surface.md §4.2.1.
 *
 * Every `/api/v1` route must carry either `@RequirePermission(...)` or
 * `@PublicWithinApp()`. A startup assertion refuses to boot the application if
 * any controller method carries neither, so "I forgot the guard" fails at
 * deploy time rather than becoming a data breach.
 *
 * Because `PermissionCode` is a union derived from the catalogue, a mistyped
 * permission is a compile error rather than a route that silently never matches.
 */

import { SetMetadata, type CustomDecorator } from '@nestjs/common';
import type { AccessCondition } from '@prisma/client';
import type { PermissionCode } from './permission.catalogue';

export const PERMISSION_METADATA = 'sms:required-permission';
export const PUBLIC_METADATA = 'sms:public-within-app';
export const AUTHENTICATED_METADATA = 'sms:authenticated-only';
export const STEP_UP_METADATA = 'sms:requires-step-up';

export interface RequiredPermission {
  code: PermissionCode;
  /**
   * How rows are narrowed for this route. This is what becomes
   * `AccessScope.condition`, and therefore the mandatory WHERE clause.
   */
  condition: AccessCondition;
}

/**
 * Declare the permission and access condition guarding a route.
 *
 * @example
 *   \@RequirePermission('marks.enter', 'ASSIGNED')
 *   \@Put('offerings/:id/marks')
 */
export function RequirePermission(
  code: PermissionCode,
  condition: AccessCondition,
): CustomDecorator<string> {
  return SetMetadata(PERMISSION_METADATA, { code, condition } satisfies RequiredPermission);
}

/**
 * Marks a route as reachable without a permission check.
 *
 * Deliberately narrow: only `/auth/*` and `/me` use it. It exists so that
 * "no decorator" stays an error rather than being indistinguishable from a
 * deliberate exemption.
 */
export function PublicWithinApp(): CustomDecorator<string> {
  return SetMetadata(PUBLIC_METADATA, true);
}

/**
 * Authenticated, but requiring no particular permission.
 *
 * The third state, and a necessary one: `GET /me` needs to know who is calling,
 * so it cannot be `@PublicWithinApp()` (that skips authentication entirely and
 * leaves no user to report), yet no permission in the catalogue describes
 * "read your own profile".
 *
 * JwtAuthGuard and ActiveRoleGuard still run. Only the permission check is
 * skipped, and the request receives a `SELF`-scoped AccessScope, so a handler
 * reaching for data is still confined to the caller's own records.
 */
export function AuthenticatedOnly(): CustomDecorator<string> {
  return SetMetadata(AUTHENTICATED_METADATA, true);
}

/**
 * Requires a fresh 2FA challenge within `security.stepUpMinutes`, regardless of
 * trusted-device status (API §4.1.4).
 *
 * Most step-up routes inherit this from the permission's `requires_step_up`
 * column; this decorator forces it on a route whose permission does not.
 */
export function RequiresStepUp(): CustomDecorator<string> {
  return SetMetadata(STEP_UP_METADATA, true);
}
