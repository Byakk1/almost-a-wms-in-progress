import { ForbiddenException } from '@nestjs/common';
import { runAsActor } from './actor-context';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from './warehouse-scope';

describe('M11 warehouse-scope isolation invariants', () => {
  it('leaves non-HTTP contexts (cron/CLI/direct calls) unscoped', () => {
    expect(scopedWarehouseId()).toBeUndefined();
    expect(() => assertWarehouseAccess('wh-1')).not.toThrow();
    expect(resolveScopedWarehouseForWrite('wh-1')).toBe('wh-1');
  });

  it('leaves SUPER_ADMIN and HQ FINANCE / CUSTOMER_SERVICE (warehouseId=null) unscoped', () => {
    for (const role of ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE']) {
      runAsActor({ sub: 'u1', role, warehouseId: null }, () => {
        expect(scopedWarehouseId()).toBeUndefined();
        expect(() => assertWarehouseAccess('wh-any')).not.toThrow();
        expect(resolveScopedWarehouseForWrite('wh-2')).toBe('wh-2');
      });
    }
    // SUPER_ADMIN remains unscoped even if a warehouseId is stored on the row
    runAsActor({ sub: 'u1', role: 'SUPER_ADMIN', warehouseId: 'wh-1' }, () => {
      expect(scopedWarehouseId()).toBeUndefined();
    });
  });

  it('forces NO_WAREHOUSE_SENTINEL and 403 for unassigned WAREHOUSE_ADMIN / OPERATOR', () => {
    for (const role of ['WAREHOUSE_ADMIN', 'OPERATOR']) {
      runAsActor({ sub: 'u2', role, warehouseId: null }, () => {
        expect(scopedWarehouseId()).toBe(NO_WAREHOUSE_SENTINEL);
        expect(() => assertWarehouseAccess('wh-1')).toThrow(ForbiddenException);
        expect(() => resolveScopedWarehouseForWrite('wh-1')).toThrow(ForbiddenException);
        expect(() => resolveScopedWarehouseForWrite(undefined)).toThrow(ForbiddenException);
      });
    }
  });

  it('restricts assigned WAREHOUSE_ADMIN, OPERATOR, and branch FINANCE/CS to own warehouse', () => {
    for (const role of ['WAREHOUSE_ADMIN', 'OPERATOR', 'FINANCE', 'CUSTOMER_SERVICE']) {
      runAsActor({ sub: 'u3', role, warehouseId: 'wh-ca-1' }, () => {
        expect(scopedWarehouseId()).toBe('wh-ca-1');
        expect(() => assertWarehouseAccess('wh-ca-1')).not.toThrow();
        expect(() => assertWarehouseAccess('wh-ca-2')).toThrow(ForbiddenException);
        expect(() => assertWarehouseAccess(null)).toThrow(ForbiddenException);
        expect(resolveScopedWarehouseForWrite(undefined)).toBe('wh-ca-1');
        expect(resolveScopedWarehouseForWrite('wh-ca-1')).toBe('wh-ca-1');
        expect(() => resolveScopedWarehouseForWrite('wh-ca-2')).toThrow(ForbiddenException);
      });
    }
  });
});
