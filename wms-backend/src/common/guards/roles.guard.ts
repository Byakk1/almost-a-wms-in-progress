import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY, type UserRole } from '../decorators/roles.decorator';
import { HUMAN_SESSION_ONLY_KEY } from '../decorators/human-session-only.decorator';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const user = req.user as { role?: UserRole; apiKeyId?: string } | undefined;

    const humanOnly = this.reflector.getAllAndOverride<boolean>(HUMAN_SESSION_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (humanOnly && user?.apiKeyId) {
      throw new ForbiddenException('API Key 无权访问人工会话专属接口，请使用用户登录凭证');
    }

    const requiredRoles =
      this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (requiredRoles.length === 0) return true;

    if (!user?.role) {
      throw new ForbiddenException('用户角色缺失');
    }

    const allowed = requiredRoles.includes(user.role);
    if (!allowed) {
      throw new ForbiddenException('无权限访问该资源');
    }

    return true;
  }
}