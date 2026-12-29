import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ALLOW_METRICS_TOKEN_KEY } from '../decorators/allow-metrics-token.decorator';
import { ALLOW_PASSWORD_CHANGE_PENDING_KEY } from '../decorators/allow-password-change-pending.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { jwtSecret } from '../secrets';
import { PrismaService } from '../../prisma/prisma.service';

function verifyConstantTimeToken(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest();
    const rawHeaderKey = req.headers['x-api-key'];
    const authorization = req.headers['authorization'];

    // PRD-408: Dedicated constant-time METRICS_TOKEN auth for observability scrapers.
    // Only honored on routes decorated with @AllowMetricsToken() AND when METRICS_TOKEN is non-empty.
    const allowMetricsToken = this.reflector.getAllAndOverride<boolean>(ALLOW_METRICS_TOKEN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const configuredMetricsToken = process.env.METRICS_TOKEN?.trim() ?? '';
    if (allowMetricsToken && configuredMetricsToken.length >= 16) {
      const rawMetricsHeader = req.headers['x-metrics-token'];
      const candidate =
        typeof rawMetricsHeader === 'string' && rawMetricsHeader.trim()
          ? rawMetricsHeader.trim()
          : typeof authorization === 'string' && authorization.startsWith('Bearer ')
            ? authorization.slice(7).trim()
            : '';
      if (candidate && verifyConstantTimeToken(candidate, configuredMetricsToken)) {
        req.user = {
          sub: 'metrics-scraper',
          email: 'metrics-scraper',
          role: 'SUPER_ADMIN',
          warehouseId: null,
          customerId: null,
          isMetricsToken: true,
        };
        return true;
      }
    }
    const apiKeyToken =
      typeof rawHeaderKey === 'string' && rawHeaderKey.trim()
        ? rawHeaderKey.trim()
        : typeof authorization === 'string' && authorization.startsWith('ApiKey ')
          ? authorization.slice(7).trim()
          : null;

    if (apiKeyToken) {
      const keyHash = createHash('sha256').update(apiKeyToken).digest('hex');
      const key = await this.prisma.apiKey.findUnique({
        where: { keyHash },
        select: {
          id: true,
          name: true,
          role: true,
          warehouseId: true,
          customerId: true,
          isActive: true,
          expiresAt: true,
          lastUsedAt: true,
        },
      });
      if (!key || !key.isActive) {
        throw new UnauthorizedException('API Key 无效或已停用');
      }
      if (key.expiresAt && key.expiresAt <= new Date()) {
        throw new UnauthorizedException('API Key 已过期');
      }
      const now = new Date();
      if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > 60_000) {
        let updatedCount: number | null = null;
        try {
          const res = await this.prisma.apiKey.updateMany({
            where: { id: key.id, isActive: true },
            data: { lastUsedAt: now },
          });
          updatedCount = res.count;
        } catch {
          // Non-fatal telemetry failure; allow authenticated request to proceed.
        }
        if (updatedCount === 0) {
          throw new UnauthorizedException('API Key 无效或已停用');
        }
      }
      req.user = {
        sub: `apikey:${key.id}`,
        email: `apikey:${key.name}`,
        role: key.role,
        warehouseId: key.warehouseId,
        customerId: key.customerId ?? null,
        apiKeyId: key.id,
      };
      return true;
    }

    if (!authorization || !authorization.startsWith('Bearer ')) {
      throw new UnauthorizedException('缺少 Bearer token');
    }

    const token = authorization.replace('Bearer ', '');
    let payload: { sub?: string; tv?: number };
    try {
      payload = this.jwtService.verify(token, { secret: jwtSecret() });
    } catch {
      throw new UnauthorizedException('token 无效或已过期');
    }

    // A JWT is valid for 7 days, but "deactivate" and password resets have to take
    // effect now, not at expiry. One primary-key lookup per request buys immediate
    // lock-out and rejects tokens for users that no longer exist.
    const live = await this.prisma.user.findUnique({
      where: { id: payload.sub ?? '' },
      select: {
        isActive: true,
        email: true,
        role: true,
        warehouseId: true,
        customerId: true,
        mustChangePassword: true,
        tokenVersion: true,
      },
    });
    if (!live?.isActive) {
      throw new UnauthorizedException('账号已停用或不存在');
    }
    if ((payload.tv ?? 0) !== live.tokenVersion) {
      throw new UnauthorizedException('登录状态已失效，请重新登录');
    }

    // PRD-401: Enforce mustChangePassword server-side on all endpoints except
    // @AllowPasswordChangePending() (/auth/me, /auth/change-password, /auth/logout).
    if (live.mustChangePassword) {
      const allowPending = this.reflector.getAllAndOverride<boolean>(
        ALLOW_PASSWORD_CHANGE_PENDING_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (!allowPending) {
        throw new ForbiddenException({
          code: 'PASSWORD_CHANGE_REQUIRED',
          message: '首次登录或密码已重置，请先修改密码后再继续操作',
        });
      }
    }

    // The token says who is calling; the row says what they are now. The role,
    // warehouse, customer and e-mail signed into the token are as old as the login,
    // so a demotion or a reassignment would otherwise wait up to 15m to apply.
    req.user = {
      ...payload,
      email: live.email,
      role: live.role,
      warehouseId: live.warehouseId,
      customerId: live.customerId,
      mustChangePassword: live.mustChangePassword,
    };
    return true;
  }
}
