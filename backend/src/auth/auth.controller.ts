/**
 * The /auth routes — 02-api-surface.md §5.1.
 *
 * Every route here is `@PublicWithinApp()`: these are the endpoints a caller
 * uses *before* they hold a usable session, so the guard chain cannot apply.
 * That exemption is deliberate and reviewable, which is exactly why the
 * decorator exists rather than the absence of one meaning "open".
 *
 * Note that LOGOUT is public too, and works from the refresh cookie rather
 * than the access token. Signing out must work when the access token has
 * already expired — which is precisely when a user reaches for it.
 */

import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { ProblemException } from '../common/problem';
import { AuthService, type RegisterResult } from './auth.service';
import {
  loginSchema,
  registerSchema,
  type LoginInput,
  type RegisterInput,
} from './dto/auth.dto';
import { PublicWithinApp } from './permissions.decorator';
import { SessionService, type SessionContext } from './session.service';

/** Scoped to the refresh path so it is never sent with ordinary API calls. */
const REFRESH_COOKIE = 'sms_refresh';
const REFRESH_COOKIE_PATH = '/api/v1/auth';

@Controller('auth')
@PublicWithinApp()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
  ) {}

  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  async register(
    @Body(new ZodValidationPipe(registerSchema)) body: RegisterInput,
    @Req() request: Request,
  ): Promise<RegisterResult> {
    return this.auth.register(body, contextFrom(request));
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ accessToken: string; expiresIn: string }> {
    const result = await this.auth.login(body, contextFrom(request));

    if (result.kind !== 'SESSION') {
      // Reachable only once MFA enrolment exists; shaped here so the client
      // contract does not change when it does.
      throw new ProblemException('UNPROCESSABLE', 'Two-factor sign-in is not available yet.');
    }

    setRefreshCookie(response, result.session.refreshToken, result.session.refreshExpiresAt);
    return { accessToken: result.session.accessToken, expiresIn: '10m' };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ accessToken: string; expiresIn: string }> {
    const presented = readRefreshCookie(request);
    const rotated = await this.sessions.rotateRefreshToken(presented, contextFrom(request));

    setRefreshCookie(response, rotated.refreshToken, rotated.refreshExpiresAt);
    return { accessToken: rotated.accessToken, expiresIn: '10m' };
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const presented = request.cookies?.[REFRESH_COOKIE] as string | undefined;

    if (presented) {
      // Best effort: an unknown or already-rotated token still clears the
      // cookie below, so the client ends up signed out either way.
      await this.sessions.revokeByRefreshToken(presented, 'LOGOUT').catch(() => undefined);
    }

    clearRefreshCookie(response);
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logoutAll(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const presented = readRefreshCookie(request);
    await this.sessions.revokeAllByRefreshToken(presented, 'LOGOUT_ALL');
    clearRefreshCookie(response);
  }
}

function contextFrom(request: Request): SessionContext {
  return {
    // Trusted only as far as Express's configured proxy hops; never a raw
    // X-Forwarded-For (schema §9).
    ip: request.ip ?? '0.0.0.0',
    userAgent: request.get('user-agent') ?? 'unknown',
  };
}

function readRefreshCookie(request: Request): string {
  const value = request.cookies?.[REFRESH_COOKIE] as string | undefined;
  if (!value) {
    throw new ProblemException('NOT_AUTHENTICATED', 'Please sign in to continue.');
  }
  return value;
}

function setRefreshCookie(response: Response, token: string, expiresAt: Date): void {
  response.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    // Set over TLS in production; left off locally so http://localhost works.
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
    expires: expiresAt,
  });
}

function clearRefreshCookie(response: Response): void {
  response.clearCookie(REFRESH_COOKIE, { path: REFRESH_COOKIE_PATH });
}
