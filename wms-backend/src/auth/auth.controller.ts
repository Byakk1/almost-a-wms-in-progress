import { Body, Controller, Get, Headers, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { ok } from '../common/api-response';
import { AllowPasswordChangePending } from '../common/decorators/allow-password-change-pending.decorator';
import { HumanSessionOnly } from '../common/decorators/human-session-only.decorator';
import { Public } from '../common/decorators/public.decorator';
import { ChangePasswordDto, LoginDto, LogoutDto, RefreshTokenDto } from './dto/auth.dto';

const REFRESH_COOKIE_NAME = 'cherry_refresh_token';
const REFRESH_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers?.cookie;
  if (typeof header !== 'string' || !header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return undefined;
}

function shouldUseSecureCookie(req: Request): boolean {
  const explicit = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (explicit === 'true') return true;
  if (explicit === 'false') return false;
  const fwdProto = String(req.headers?.['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return Boolean(req.secure || fwdProto === 'https');
}

function setRefreshCookie(req: Request, res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(req),
    path: '/api/v1/auth',
    maxAge: REFRESH_COOKIE_MAX_AGE_MS,
  });
}

function clearRefreshCookie(req: Request, res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(req),
    path: '/api/v1/auth',
  });
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Throttle({ default: { limit: () => Number(process.env.LOGIN_THROTTLE_LIMIT) || 20, ttl: 60_000 } })
  @Post('login')
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(body.email, body.password);
    setRefreshCookie(req, res, result.refreshToken);
    return ok(result);
  }

  @Public()
  @Post('refresh')
  async refresh(
    @Body() body: RefreshTokenDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = body?.refreshToken?.trim() || readCookie(req, REFRESH_COOKIE_NAME) || '';
    const result = await this.authService.refresh(token);
    setRefreshCookie(req, res, result.refreshToken);
    return ok(result);
  }

  @AllowPasswordChangePending()
  @HumanSessionOnly()
  @Post('logout')
  async logout(
    @Body() body: LogoutDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = body?.refreshToken?.trim() || readCookie(req, REFRESH_COOKIE_NAME);
    const result = await this.authService.logout(token);
    clearRefreshCookie(req, res);
    return ok(result);
  }

  @AllowPasswordChangePending()
  @HumanSessionOnly()
  @Get('me')
  async me(@Headers('authorization') authorization?: string) {
    return ok(await this.authService.me(authorization));
  }

  @AllowPasswordChangePending()
  @HumanSessionOnly()
  @Put('change-password')
  async changePassword(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: ChangePasswordDto,
  ) {
    return ok(await this.authService.changePassword(authorization, body.oldPassword, body.newPassword));
  }
}
