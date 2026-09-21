import { Global, Module } from '@nestjs/common';
import { APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { HashingService } from '../common/crypto/hashing.service';
import { AuthController } from './auth.controller';
import { StepUpController } from './step-up.controller';
import { AuthService } from './auth.service';
import { ActiveRoleGuard } from './guards/active-role.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PermissionsGuard } from './guards/permissions.guard';
import { RouteAuthorizationAssertion } from './route-authorization.assertion';
import { SessionService } from './session.service';
import { TokenService } from './token.service';

/**
 * Authentication and authorization.
 *
 * The three guards are registered globally and, critically, IN ORDER — Nest
 * runs APP_GUARD providers in registration order, and each step depends on what
 * the previous one attached to the request (API §4.2.1):
 *
 *   JwtAuthGuard    → request.auth   (token valid, session live)
 *   ActiveRoleGuard → request.role   (assignment resolved, not revoked)
 *   PermissionsGuard→ request.scope  (permission checked, AccessScope built)
 *
 * Global registration is what makes the default deny rather than allow: a new
 * controller is guarded the moment it exists, without anyone remembering to
 * wire anything.
 */
@Global()
@Module({
  imports: [
    DiscoveryModule, // for the boot-time route assertion
    // No global secret: TokenService passes the correct one per operation, so
    // an access-token secret can never accidentally sign a refresh token.
    JwtModule.register({}),
  ],
  controllers: [AuthController, StepUpController],
  providers: [
    HashingService,
    TokenService,
    SessionService,
    AuthService,
    RouteAuthorizationAssertion,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: ActiveRoleGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [HashingService, TokenService],
})
export class AuthModule {}
