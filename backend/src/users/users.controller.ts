/**
 * User administration — 02-api-surface.md §7.
 *
 * This is the first route in the system to declare a real permission, so it is
 * the first to exercise the matrix lookup in PermissionsGuard: `users.read` is
 * granted to ADMIN and withheld from TEACHER, which makes both the allow and
 * the deny path observable.
 */

import { Controller, Get, Query, Req } from '@nestjs/common';
import { keysetQuerySchema, type KeysetQuery, type KeysetResult } from '@sms/shared';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { UsersRepository, type UserSummary } from './users.repository';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersRepository) {}

  @Get()
  @RequirePermission('users.read', 'ANY_IN_SCOPE')
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(keysetQuerySchema)) query: KeysetQuery,
  ): Promise<KeysetResult<UserSummary>> {
    // PermissionsGuard populates this. If it is missing the guard chain did not
    // run, and serving unscoped data would be far worse than failing.
    if (!request.scope) {
      throw ProblemException.permissionDenied('list users');
    }

    const result = await this.users.findMany(request.scope, {
      limit: query.limit,
      cursor: query.cursor,
    });

    return {
      data: result.data,
      page: { nextCursor: result.nextCursor, hasMore: result.hasMore, limit: query.limit },
    };
  }
}
