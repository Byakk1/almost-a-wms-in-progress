import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { resolveOperator } from './actor-context';
import { scopedWarehouseId, assertWarehouseAccess } from './warehouse-scope';
import { isUniqueViolation } from './doc-no';
import { StaleStateException } from './stale-state.exception';

export interface CreateInventoryTxDto {
  warehouseId: string;
  customerId?: string;
  inventoryId?: string;
  productId: string;
  locationId?: string;
  batchNo?: string;
  type: 'INBOUND' | 'OUTBOUND' | 'ADJUST' | 'FREEZE' | 'UNFREEZE' | 'TRANSFER' | 'PUTAWAY' | 'COUNT' | 'RETURN_IN';
  qtyBefore: number;
  qtyChange: number;
  qtyAfter: number;
  refType?: string;
  refId?: string;
  refNo?: string;
  /** S1-T3: Optional one-shot idempotency key (e.g. PUTAWAY:<taskId>, SHIP:<allocId>, DISC:<id>:<decision>). */
  sourceKey?: string;
  reason?: string;
  operatorId?: string;
  operatorName?: string;
}

@Injectable()
export class InventoryTransactionService {
  constructor(private prisma: PrismaService) {}

  /**
   * Record an inventory change. Should be called inside the same
   * Prisma transaction that mutates the Inventory row.
   *
   * When the caller names no operator, the row is attributed to the user of the
   * current request (see actor-context.ts).
   */
  async record(data: CreateInventoryTxDto, tx?: any) {
    if (!data.refType?.trim()) {
      throw new BadRequestException('库存流水必须关联业务来源类型（refType）');
    }
    const db = tx || this.prisma;
    const payload = {
      ...data,
      ...(data.sourceKey ? { sourceKey: data.sourceKey.trim() } : {}),
      ...resolveOperator(data),
    };
    try {
      return await db.inventoryTransaction.create({ data: payload });
    } catch (err) {
      if (data.sourceKey && isUniqueViolation(err)) {
        throw new StaleStateException(
          `重复的库存流水写入已被幂等拦截（sourceKey=${data.sourceKey}），请勿重复提交`,
        );
      }
      throw err;
    }
  }

  /**
   * Record multiple inventory changes in bulk (e.g. receiving multiple SKUs).
   */
  recordMany(items: CreateInventoryTxDto[], tx?: any) {
    const db = tx || this.prisma;
    return Promise.resolve(
      db.inventoryTransaction.createMany({
        data: items.map((item) => ({ ...item, ...resolveOperator(item) })),
      }),
    );
  }

  /**
   * Query transaction history for a specific product in a warehouse.
   */
  async listByProduct(query: {
    warehouseId: string;
    productId: string;
    page?: number;
    pageSize?: number;
  }) {
    assertWarehouseAccess(query.warehouseId);
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);

    const where = {
      warehouseId: query.warehouseId,
      productId: query.productId,
    };

    const [rows, total] = await Promise.all([
      this.prisma.inventoryTransaction.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.inventoryTransaction.count({ where }),
    ]);

    return { data: rows, pagination: { page, pageSize, total } };
  }

  /**
   * Query transaction history for a specific source document.
   */
  async listByRef(refType: string, refId: string) {
    const wh = scopedWarehouseId();
    return this.prisma.inventoryTransaction.findMany({
      where: { refType, refId, ...(wh ? { warehouseId: wh } : {}) },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Query all transactions for a specific location (for location audit).
   */
  async listByLocation(locationId: string, page = 1, pageSize = 20) {
    const wh = scopedWarehouseId();
    if (wh) {
      const loc = await this.prisma.location.findUnique({
        where: { id: locationId },
        select: { warehouseId: true },
      });
      if (loc) assertWarehouseAccess(loc.warehouseId);
      else assertWarehouseAccess(undefined);
    }
    const where = { locationId, ...(wh ? { warehouseId: wh } : {}) };

    const [rows, total] = await Promise.all([
      this.prisma.inventoryTransaction.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.inventoryTransaction.count({ where }),
    ]);

    return { data: rows, pagination: { page, pageSize, total } };
  }
}
