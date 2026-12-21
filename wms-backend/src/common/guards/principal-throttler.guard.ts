import { Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerRequest } from '@nestjs/throttler';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

function hasAuthCredentials(req: Record<string, unknown>): boolean {
  const headers = (req.headers ?? {}) as Record<string, unknown>;
  const rawApiKey = headers['x-api-key'];
  if (typeof rawApiKey === 'string' && rawApiKey.trim().length > 0) return true;
  const auth = headers['authorization'];
  if (typeof auth === 'string') {
    const trimmed = auth.trim();
    if (trimmed.startsWith('Bearer ') && trimmed.length > 7) return true;
    if (trimmed.startsWith('ApiKey ') && trimmed.length > 7) return true;
  }
  return false;
}

/**
 * S1-T4 Layer 1 (runs BEFORE JwtAuthGuard):
 * - Enforces the `default` per-IP throttle (100/min, login 20/min) on `@Public()` routes
 *   and unauthenticated requests.
 * - For protected routes carrying Bearer/API-Key credentials, bypasses the tight `default`
 *   IP bucket (preventing 30 warehouse PDAs behind one NAT IP from colliding with 429) while
 *   keeping a high-ceiling `nat_burst` per-IP cap (default 3000/min) against credential floods.
 */
@Injectable()
export class PublicIpThrottlerGuard extends ThrottlerGuard {
  protected override async handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    const name = requestProps.throttler.name ?? 'default';
    if (name === 'principal') return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      requestProps.context.getHandler(),
      requestProps.context.getClass(),
    ]);
    const { req } = this.getRequestResponse(requestProps.context);
    const hasCreds = !isPublic && hasAuthCredentials(req);

    if (name === 'default') {
      if (hasCreds) return true;
      return super.handleRequest(requestProps);
    }

    if (name === 'nat_burst') {
      if (!hasCreds) return true;
      return super.handleRequest(requestProps);
    }

    return true;
  }
}

/**
 * S1-T4 Layer 2 (runs AFTER JwtAuthGuard, BEFORE RolesGuard):
 * - Enforces per-principal rate limiting (`principal` throttler, default 600 req/min)
 *   keyed by authenticated `req.user.sub` (covers both human JWT users and `apikey:<id>`).
 */
@Injectable()
export class PrincipalThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const user = req.user as { sub?: string; apiKeyId?: string } | undefined;
    if (user?.apiKeyId) return `principal:apikey:${user.apiKeyId}`;
    if (user?.sub) return `principal:${user.sub}`;
    return super.getTracker(req);
  }

  protected override async handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    const name = requestProps.throttler.name ?? 'default';
    if (name !== 'principal') return true;

    const { req } = this.getRequestResponse(requestProps.context);
    const user = req.user as { sub?: string; apiKeyId?: string } | undefined;
    if (!user?.sub && !user?.apiKeyId) return true;

    return super.handleRequest(requestProps);
  }
}
