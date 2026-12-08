import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { resolveOperator } from './actor-context';
import { scopedWarehouseId, assertWarehouseAccess } from './warehouse-scope';

export interface CreateInventoryTxDto {
  warehouseId: string;
  customerId?: string;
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
    const db = tx || this.prisma;
    return db.inventoryTransaction.create({ data: { ...data, ...resolveOperator(data) } });
  }

  /**
   * Record multiple inventory changes in bulk (e.g. receiving multiple SKUs).
   */
  async recordMany(items: CreateInventoryTxDto[], tx?: any) {
    const db = tx || this.prisma;
    return db.inventoryTransaction.createMany({
      data: items.map((item) => ({ ...item, ...resolveOperator(item) })),
    });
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
