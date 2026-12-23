import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  REQUIRE_MODULE_KEY,
  type RequireModuleMetadata,
} from '../decorators/require-module.decorator';
import { MODULE_LABELS, SystemModulesService } from '../system-modules.service';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Enforces @RequireModule('billing' | 'fbaTransit' | 'returnsVas') on controllers/handlers.
 *
 * When a module is disabled:
 *   - Historical GET queries remain accessible (so audit trails & past records stay visible)
 *     unless `blockReads: true` is explicitly set (e.g. external Customer Portal).
 *   - All write/create methods (POST / PUT / PATCH / DELETE) are refused with 403 Forbidden.
 */
@Injectable()
export class ModuleEnabledGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly modules: SystemModulesService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const meta = this.reflector.getAllAndOverride<RequireModuleMetadata | undefined>(
      REQUIRE_MODULE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!meta) return true;

    const req = context.switchToHttp().getRequest<{ method?: string }>();
    const method = String(req?.method ?? 'GET').toUpperCase();
    if (!meta.blockReads && READ_METHODS.has(method)) {
      return true;
    }

    const enabled = await this.modules.isModuleEnabled(meta.module);
    if (enabled) return true;

    const label = MODULE_LABELS[meta.module];
    throw new ForbiddenException(
      `「${label.zh}」模块当前已关闭，无法执行新建或修改操作（历史记录仍可只读查阅）。如需使用请由超级管理员在「系统设置 → 功能模块」中重新开启。`,
    );
  }
}
