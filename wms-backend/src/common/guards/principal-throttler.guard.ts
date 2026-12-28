import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard, type ThrottlerRequest } from '@nestjs/throttler';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { jwtSecret } from '../secrets';

let cachedVerifier: JwtService | null = null;
function getJwtVerifier(): JwtService {
  if (!cachedVerifier) {
    cachedVerifier = new JwtService();
  }
  return cachedVerifier;
}

/**
 * PRD-401: Only cryptographically valid Bearer JWTs qualify to bypass the tight
 * `default` per-IP throttle into the `nat_burst` bucket (preventing unauthenticated
 * clients from sending `X-API-Key: bogus` or `Bearer bogus` to get 3000 req/min).
 */
function hasVerifiedBearerJwt(req: Record<string, unknown>): boolean {
  const headers = (req.headers ?? {}) as Record<string, unknown>;
  const auth = headers['authorization'];
  if (typeof auth !== 'string') return false;
  const trimmed = auth.trim();
  if (!trimmed.startsWith('Bearer ') || trimmed.length <= 7) return false;
  const token = trimmed.slice(7).trim();
  if (!token) return false;
  try {
    const payload = getJwtVerifier().verify<{ sub?: string }>(token, {
      secret: jwtSecret(),
    });
    return Boolean(payload?.sub);
  } catch {
    return false;
  }
}

/**
 * S1-T4 / PRD-401 Layer 1 (runs BEFORE JwtAuthGuard):
 * - Enforces the `default` per-IP throttle (100/min, login 20/min) on `@Public()` routes
 *   and ALL unauthenticated / forged-header requests.
 * - Only protected routes carrying a cryptographically verified Bearer JWT bypass the
 *   tight `default` IP bucket (preventing 30 warehouse PDAs behind one NAT IP from colliding
 *   with 429) while still bounded by `nat_burst` (3000/min) and Layer 2 `principal` (600/min).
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
    const verifiedJwt = !isPublic && hasVerifiedBearerJwt(req);

    if (name === 'default') {
      if (verifiedJwt) return true;
      return super.handleRequest(requestProps);
    }

    if (name === 'nat_burst') {
      if (!verifiedJwt) return true;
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
