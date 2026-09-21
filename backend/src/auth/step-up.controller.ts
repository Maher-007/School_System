/**
 * POST /auth/step-up — re-confirm identity before a sensitive action (§4.1.4).
 *
 * SEPARATE FROM AuthController deliberately. That controller is entirely
 * @PublicWithinApp(), because its routes are the ones a caller reaches before
 * holding a session. This one is the opposite: it only means anything for a
 * caller who already has a session, and it raises that session's privilege.
 * Putting it beside the public routes would have meant switching the class
 * default off for one handler, which is exactly the kind of exception that
 * later gets copied onto a route that should not have it.
 */

import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedOnly } from './permissions.decorator';
import type { AuthenticatedRequest } from './auth-request';
import { AuthService } from './auth.service';
import { stepUpSchema, type StepUpInput } from './dto/auth.dto';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { contextFrom } from './session-context';

@Controller('auth')
export class StepUpController {
  constructor(private readonly auth: AuthService) {}

  /**
   * Five attempts a minute, against a far more conservative bucket than the
   * global default. An authenticated caller guessing a password here would
   * otherwise have a faster oracle than the login form, because they already
   * hold the session and skip everything that protects it.
   */
  @Post('step-up')
  @HttpCode(HttpStatus.OK)
  @AuthenticatedOnly()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async stepUp(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(stepUpSchema)) body: StepUpInput,
  ): Promise<{ verifiedAt: string; expiresInSeconds: number }> {
    const result = await this.auth.stepUp(
      request.auth.userId,
      request.auth.sessionId,
      body,
      contextFrom(request as unknown as Request),
    );

    return {
      verifiedAt: result.verifiedAt.toISOString(),
      expiresInSeconds: result.expiresInSeconds,
    };
  }
}
