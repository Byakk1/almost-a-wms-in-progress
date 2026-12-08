import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

/**
 * P2-01: Dedicated multi-tenant guard for Customer Portal (/api/v1/portal/*).
 * Only authenticated CUSTOMER accounts that are explicitly linked to a Customer
 * record (`user.customerId`) may pass. Unbound CUSTOMER accounts and non-CUSTOMER
 * staff tokens are rejected with 403.
 */
@Injectable()
export class CustomerPortalGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const user = req.user as { role?: string; customerId?: string | null; apiKeyId?: string } | undefined;
    if (!user || user.apiKeyId) {
      throw new ForbiddenException('客户门户仅限已登录客户账号访问');
    }
    if (user.role !== 'CUSTOMER') {
      throw new ForbiddenException('仅客户门户角色（CUSTOMER）可访问此接口');
    }
    if (!user.customerId) {
      throw new ForbiddenException('当前客户账号尚未绑定货主档案，请联系管理员绑定 customerId');
    }
    return true;
  }
}
