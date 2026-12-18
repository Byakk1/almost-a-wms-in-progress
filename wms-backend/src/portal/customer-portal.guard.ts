import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

/**
 * P2-01 + P0-2: Dedicated multi-tenant guard for Customer Portal & Tenant Open API (/api/v1/portal/*).
 * Only authenticated CUSTOMER identities (either interactive user JWT or a tenant-scoped
 * `ck_cust_*` API Key) that are explicitly linked to a Customer record (`user.customerId`)
 * may pass. Unbound CUSTOMER accounts, staff API keys, and non-CUSTOMER staff tokens are
 * rejected with 403.
 */
@Injectable()
export class CustomerPortalGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const user = req.user as { role?: string; customerId?: string | null; apiKeyId?: string } | undefined;
    if (!user) {
      throw new ForbiddenException('客户门户仅限已认证客户身份访问');
    }
    if (user.role !== 'CUSTOMER') {
      throw new ForbiddenException('仅客户角色（CUSTOMER）或货主专属 API Key 可访问此接口');
    }
    if (!user.customerId) {
      throw new ForbiddenException('当前客户账号或 API Key 尚未绑定货主档案，请联系管理员绑定 customerId');
    }
    return true;
  }
}
