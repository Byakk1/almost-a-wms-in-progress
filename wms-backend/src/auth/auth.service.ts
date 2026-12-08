import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { Role } from '@prisma/client';
import { jwtRefreshSecret, jwtSecret } from '../common/secrets';
import { OperationLogService } from '../common/operation-log.service';
import { currentActor } from '../common/actor-context';

/**
 * Cost factor for password hashing. 10 is the common default — ~50ms per hash on
 * commodity hardware, which is slow enough to make offline cracking expensive and
 * fast enough not to be a login bottleneck.
 *
 * NOTE: `User.passwordHash` previously stored the password in CLEARTEXT despite the
 * column name, and was compared with `!==`. Existing rows must be migrated with
 * `scripts/hash-existing-passwords.ts` before this code can authenticate them;
 * there is deliberately no plaintext fallback, since one would keep accepting
 * unhashed values indefinitely and negate the fix.
 */
const BCRYPT_ROUNDS = 10;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A syntactically valid bcrypt digest that no password matches, used to keep login
 * timing constant when the email is unknown. Generating it once at module load costs
 * a single hash; comparing against it costs the same as a real comparison.
 */
const DUMMY_HASH = bcrypt.hashSync('__no_such_password__', BCRYPT_ROUNDS);

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

type SafeUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  warehouseId: string | null;
  customerId?: string | null;
  mustChangePassword?: boolean;
};

@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    @Optional() private readonly opLog?: OperationLogService,
  ) {}

  async login(email: string, password: string) {
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanPassword = typeof password === 'string' ? password : '';
    if (!cleanEmail || !cleanPassword) {
      throw new UnauthorizedException('邮箱或密码错误');
    }

    const user = await this.prisma.user.findUnique({
      where: { email: cleanEmail },
    });

    // A disabled account reports exactly the same failure as a wrong password —
    // telling an attacker "this account exists but is disabled" is a free hint.
    // bcrypt.compare still runs against a fixed dummy digest when there is no user,
    // so response timing does not reveal account existence either.
    const hash = user?.passwordHash ?? DUMMY_HASH;
    const passwordOk = await bcrypt.compare(cleanPassword, hash);
    if (!user || !user.isActive || !passwordOk) {
      const reason = !user ? 'UNKNOWN_USER' : !user.isActive ? 'INACTIVE_USER' : 'INVALID_PASSWORD';
      await this.opLog?.log({
        entityType: 'USER',
        entityId: user?.id ?? cleanEmail,
        action: 'LOGIN_FAILED',
        operatorId: user?.id,
        operatorName: cleanEmail,
        afterData: { email: cleanEmail, reason },
        description: `用户登录失败 ${cleanEmail}`,
      });
      throw new UnauthorizedException('邮箱或密码错误');
    }

    // The one write on the login path: last successful login, for the admin list.
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const accessToken = this.signAccessToken({
      id: user.id,
      email: user.email,
      role: user.role,
      warehouseId: user.warehouseId,
      tokenVersion: user.tokenVersion,
    });
    const refreshToken = this.signRefreshToken(user.id, user.tokenVersion);
    await this.prisma.refreshToken.create({
      data: {
        id: randomUUID(),
        tokenHash: hashToken(refreshToken),
        userId: user.id,
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      },
    });

    await this.opLog?.log({
      entityType: 'USER',
      entityId: user.id,
      action: 'LOGIN',
      operatorId: user.id,
      operatorName: user.email,
      afterData: { email: user.email, role: user.role },
      description: `用户登录 ${user.email}`,
    });

    return {
      accessToken,
      refreshToken,
      user: this.toSafeUser({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        warehouseId: user.warehouseId,
        customerId: user.customerId,
        mustChangePassword: user.mustChangePassword,
      }),
    };
  }

  async refresh(refreshToken: string) {
    if (typeof refreshToken !== 'string' || !refreshToken.trim()) {
      throw new UnauthorizedException('refresh_token 无效');
    }
    let payload: { sub?: string; type?: string; tv?: number };
    try {
      payload = this.jwtService.verify(refreshToken, { secret: jwtRefreshSecret() });
    } catch {
      throw new UnauthorizedException('refresh_token 无效');
    }
    if (payload?.type !== 'refresh') {
      throw new UnauthorizedException('refresh_token 无效');
    }

    const tokenHash = hashToken(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored || stored.revokedAt || stored.expiresAt <= new Date()) {
      throw new UnauthorizedException('refresh_token 无效');
    }

    return this.prisma.$transaction(async (tx) => {
      const lockKey = `user_auth:${stored.userId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      const user = await tx.user.findUnique({
        where: { id: stored.userId },
      });
      if (!user || !user.isActive) {
        throw new UnauthorizedException('用户不存在');
      }
      if ((payload.tv ?? 0) !== user.tokenVersion) {
        throw new UnauthorizedException('refresh_token 无效');
      }

      const revoked = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (revoked.count === 0) {
        throw new UnauthorizedException('refresh_token 无效');
      }

      const accessToken = this.signAccessToken({
        id: user.id,
        email: user.email,
        role: user.role,
        warehouseId: user.warehouseId,
        tokenVersion: user.tokenVersion,
      });
      const newRefreshToken = this.signRefreshToken(user.id, user.tokenVersion);

      await tx.refreshToken.create({
        data: {
          id: randomUUID(),
          tokenHash: hashToken(newRefreshToken),
          userId: user.id,
          expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
        },
      });

      return {
        accessToken,
        refreshToken: newRefreshToken,
        user: this.toSafeUser({
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          warehouseId: user.warehouseId,
        }),
      };
    });
  }

  async logout(refreshToken?: string) {
    let tokenUserId: string | undefined;
    if (refreshToken) {
      const tokenHash = hashToken(refreshToken);
      const stored = await this.prisma.refreshToken.findUnique({
        where: { tokenHash },
        select: { id: true, userId: true },
      });
      if (stored) {
        tokenUserId = stored.userId;
        await this.prisma.refreshToken.updateMany({
          where: { id: stored.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
    }
    const actor = currentActor();
    const userId = actor?.sub ?? tokenUserId;
    if (userId) {
      await this.opLog?.log({
        entityType: 'USER',
        entityId: userId,
        action: 'LOGOUT',
        operatorId: userId,
        operatorName: actor?.email,
        description: `用户登出 ${actor?.email ?? userId}`,
      });
    }
    return true;
  }

  async me(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException('缺少 Bearer token');
    }

    const token = authorization.replace('Bearer ', '');
    let payload: { sub?: string; tv?: number };
    try {
      payload = this.jwtService.verify(token, {
        secret: jwtSecret(),
      });
    } catch {
      throw new UnauthorizedException('token 无效或已过期');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub ?? '' },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedException('账号已停用或不存在');
    }
    if ((payload.tv ?? 0) !== user.tokenVersion) {
      throw new UnauthorizedException('登录状态已失效，请重新登录');
    }

    return this.toSafeUser({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      warehouseId: user.warehouseId,
      customerId: user.customerId,
      mustChangePassword: user.mustChangePassword,
    });
  }

  async changePassword(
    authorization: string | undefined,
    oldPassword: string,
    newPassword: string,
  ) {
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      throw new BadRequestException('新密码长度不能少于 8 位');
    }
    const me = await this.me(authorization);

    const user = await this.prisma.user.findUnique({
      where: { id: me.id },
    });
    if (!user) {
      throw new UnauthorizedException('用户不存在');
    }
    if (!(await bcrypt.compare(oldPassword ?? '', user.passwordHash))) {
      throw new UnauthorizedException('旧密码错误');
    }

    const nextHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await this.prisma.$transaction(async (tx) => {
      const lockKey = `user_auth:${user.id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: nextHash,
          mustChangePassword: false,
          tokenVersion: { increment: 1 },
        },
      });
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.opLog?.log(
        {
          entityType: 'USER',
          entityId: user.id,
          action: 'CHANGE_PASSWORD',
          operatorId: user.id,
          operatorName: user.email,
          description: `用户修改密码 ${user.email}`,
        },
        tx,
      );
    });

    return true;
  }

  private signAccessToken(user: {
    id: string;
    email: string;
    role: Role;
    warehouseId: string | null;
    tokenVersion?: number;
  }) {
    return this.jwtService.sign(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        warehouseId: user.warehouseId,
        tv: user.tokenVersion ?? 0,
      },
      {
        secret: jwtSecret(),
        expiresIn: '7d',
      },
    );
  }

  private signRefreshToken(userId: string, tokenVersion = 0) {
    return this.jwtService.sign(
      {
        sub: userId,
        type: 'refresh',
        tv: tokenVersion,
        jti: randomUUID(),
      },
      {
        secret: jwtRefreshSecret(),
        expiresIn: '30d',
      },
    );
  }

  private toSafeUser(user: SafeUser) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      warehouseId: user.warehouseId,
      customerId: user.customerId ?? null,
      mustChangePassword: Boolean(user.mustChangePassword),
    };
  }
}
