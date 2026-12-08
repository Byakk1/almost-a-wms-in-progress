import { ForbiddenException } from '@nestjs/common';
import { currentActor } from './actor-context';

/**
 * Returned when a warehouse-bound role (WAREHOUSE_ADMIN / OPERATOR) has no
 * warehouse assigned (`warehouseId === null`). Lists matching this sentinel
 * return 0 rows, and writes/by-id actions reject with 403 Forbidden.
 */
export const NO_WAREHOUSE_SENTINEL = '__NO_WAREHOUSE__';

const ALWAYS_WAREHOUSE_BOUND = new Set(['WAREHOUSE_ADMIN', 'OPERATOR']);

/**
 * Returns the warehouseId that constrains the current HTTP caller, or `undefined`
 * when the caller is unscoped (non-HTTP jobs/scripts, SUPER_ADMIN, or HQ
 * FINANCE / CUSTOMER_SERVICE with warehouseId === null).
 */
export function scopedWarehouseId(): string | undefined {
  const actor = currentActor();
  if (!actor || !actor.role) return undefined;
  if (actor.role === 'SUPER_ADMIN') return undefined;
  if (actor.warehouseId) return actor.warehouseId;
  if (ALWAYS_WAREHOUSE_BOUND.has(actor.role)) {
    return NO_WAREHOUSE_SENTINEL;
  }
  // HQ FINANCE / CUSTOMER_SERVICE (or legacy unscoped role) with warehouseId === null
  return undefined;
}

/** Assert the caller may read or mutate a resource belonging to `targetWarehouseId`. */
export function assertWarehouseAccess(targetWarehouseId: string | null | undefined): void {
  const scope = scopedWarehouseId();
  if (!scope) return;
  if (scope === NO_WAREHOUSE_SENTINEL) {
    throw new ForbiddenException('当前账号未分配所属仓库，无权执行仓库操作，请联系超级管理员');
  }
  if (!targetWarehouseId || targetWarehouseId !== scope) {
    throw new ForbiddenException('无权访问其他仓库的数据或单据');
  }
}

/**
 * Resolve and authorize the `warehouseId` for a create request:
 * - Scoped users with NO_WAREHOUSE_SENTINEL are refused (403).
 * - Scoped users supplying a different `warehouseId` are refused (403).
 * - Scoped users omitting `warehouseId` (e.g. exception case) inherit `scope`.
 * - Unscoped callers keep `requestedWarehouseId`.
 */
export function resolveScopedWarehouseForWrite(
  requestedWarehouseId?: string | null,
): string | undefined {
  const scope = scopedWarehouseId();
  if (!scope) return requestedWarehouseId ?? undefined;
  if (scope === NO_WAREHOUSE_SENTINEL) {
    throw new ForbiddenException('当前账号未分配所属仓库，无权执行仓库操作，请联系超级管理员');
  }
  if (requestedWarehouseId && requestedWarehouseId !== scope) {
    throw new ForbiddenException('无权为其他仓库创建单据或数据');
  }
  return scope;
}
