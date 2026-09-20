/**
 * Boot-time proof that no route is accidentally unguarded — API §4.2.1.
 *
 * "I forgot the guard" is the single cheapest way to turn this system into a
 * data breach, and it is invisible in review because the missing thing is
 * absent. So the application refuses to start if any controller method carries
 * neither `@RequirePermission` nor `@PublicWithinApp`.
 *
 * This is deliberately a hard failure rather than a warning: a warning in a
 * deploy log is a warning nobody reads.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import {
  AUTHENTICATED_METADATA,
  PERMISSION_METADATA,
  PUBLIC_METADATA,
} from './permissions.decorator';

@Injectable()
export class RouteAuthorizationAssertion implements OnApplicationBootstrap {
  private readonly logger = new Logger(RouteAuthorizationAssertion.name);

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
  ) {}

  onApplicationBootstrap(): void {
    const unguarded: string[] = [];
    let guarded = 0;
    let exempt = 0;
    let authenticatedOnly = 0;

    for (const wrapper of this.discovery.getControllers()) {
      const instance = wrapper.instance as Record<string, unknown> | undefined;
      if (!instance) continue;

      const prototype = Object.getPrototypeOf(instance) as object;
      const controllerName = wrapper.metatype?.name ?? 'UnknownController';

      // A whole controller may be marked public (the health endpoints are).
      const controllerPublic =
        wrapper.metatype && Reflect.getMetadata(PUBLIC_METADATA, wrapper.metatype) === true;
      const controllerAuthenticated =
        wrapper.metatype && Reflect.getMetadata(AUTHENTICATED_METADATA, wrapper.metatype) === true;

      for (const method of this.scanner.getAllMethodNames(prototype)) {
        const handler = (instance as Record<string, unknown>)[method];
        if (typeof handler !== 'function') continue;

        // Only ACTUAL ROUTES. Nest stamps 'path' and 'method' onto handlers it
        // has mapped; a private helper carries neither.
        //
        // Without this the assertion refuses to boot over any controller with
        // a private method — which it duly did, on the first controller that
        // had one. A safety net that fires on correct code gets disabled, and
        // then it is protecting nothing.
        const isRoute =
          Reflect.getMetadata('path', handler) !== undefined &&
          Reflect.getMetadata('method', handler) !== undefined;
        if (!isRoute) continue;

        const hasPermission = Reflect.getMetadata(PERMISSION_METADATA, handler) !== undefined;
        const isPublic = controllerPublic || Reflect.getMetadata(PUBLIC_METADATA, handler) === true;
        const isAuthenticatedOnly =
          controllerAuthenticated || Reflect.getMetadata(AUTHENTICATED_METADATA, handler) === true;

        if (hasPermission) {
          guarded++;
        } else if (isAuthenticatedOnly) {
          authenticatedOnly++;
        } else if (isPublic) {
          exempt++;
        } else {
          unguarded.push(`${controllerName}.${method}()`);
        }
      }
    }

    if (unguarded.length > 0) {
      throw new Error(
        `Refusing to start: ${unguarded.length} route handler(s) declare neither ` +
          `@RequirePermission(...) nor @PublicWithinApp().\n` +
          unguarded.map((r) => `  • ${r}`).join('\n') +
          `\n\nEvery /api/v1 route must state its permission. If a route is genuinely ` +
          `open, mark it @PublicWithinApp() so the exemption is deliberate and reviewable.`,
      );
    }

    this.logger.log(
      `Route authorization verified: ${guarded} guarded, ` +
        `${authenticatedOnly} authenticated-only, ${exempt} explicitly public`,
    );
  }
}
