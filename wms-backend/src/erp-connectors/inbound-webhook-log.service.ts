import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  scopedWarehouseId,
} from '../common/warehouse-scope';

export type InboundWebhookProvider =
  | 'SHOPIFY'
  | 'WOOCOMMERCE'
  | 'TIKTOK_SHOP'
  | 'TEMU'
  | 'EASYPOST'
  | 'SHIPPO';

@Injectable()
export class InboundWebhookLogService {
  constructor(private readonly prisma: PrismaService) {}

  private hasTable(): boolean {
    return Boolean((this.prisma as any).inboundWebhookLog?.create);
  }

  async recordReceived(input: {
    provider: InboundWebhookProvider;
    eventType: string;
    externalEventId?: string | null;
    appId?: string | null;
    warehouseId?: string | null;
    customerId?: string | null;
    signatureValid: boolean;
    payload: unknown;
    headers?: Record<string, string | undefined>;
    errorMessage?: string | null;
    status?: 'RECEIVED' | 'PROCESSED' | 'FAILED';
  }): Promise<{ id: string } | null> {
    if (!this.hasTable()) return null;
    const sanitizedHeaders = input.headers
      ? Object.fromEntries(
          Object.entries(input.headers)
            .filter(([k, v]) => v !== undefined && !/authorization|cookie|secret|token/i.test(k))
            .map(([k, v]) => [k.toLowerCase(), String(v).slice(0, 200)]),
        )
      : undefined;
    return this.prisma.inboundWebhookLog.create({
      data: {
        provider: input.provider,
        eventType: input.eventType,
        externalEventId: input.externalEventId?.trim() || null,
        appId: input.appId || null,
        warehouseId: input.warehouseId || null,
        customerId: input.customerId || null,
        signatureValid: input.signatureValid,
        status: input.status ?? (input.signatureValid ? 'RECEIVED' : 'FAILED'),
        payloadJson: (input.payload ?? {}) as any,
        headersJson: (sanitizedHeaders ?? undefined) as any,
        errorMessage: input.errorMessage?.slice(0, 1000) || null,
        attempts: 1,
        lastAttemptAt: new Date(),
      },
      select: { id: true },
    });
  }

  async markProcessed(id: string | null | undefined, replayed = false): Promise<void> {
    if (!id || !this.hasTable()) return;
    await this.prisma.inboundWebhookLog.update({
      where: { id },
      data: {
        status: replayed ? 'REPLAYED' : 'PROCESSED',
        errorMessage: null,
        lastAttemptAt: new Date(),
      },
    });
  }

  async markFailed(id: string | null | undefined, error: unknown): Promise<void> {
    if (!id || !this.hasTable()) return;
    const msg = error instanceof Error ? error.message : String(error);
    await this.prisma.inboundWebhookLog.update({
      where: { id },
      data: {
        status: 'FAILED',
        errorMessage: msg.slice(0, 1000),
        lastAttemptAt: new Date(),
      },
    });
  }

  async incrementAttempt(id: string): Promise<void> {
    if (!this.hasTable()) return;
    await this.prisma.inboundWebhookLog.update({
      where: { id },
      data: {
        attempts: { increment: 1 },
        lastAttemptAt: new Date(),
      },
    });
  }

  async listLogs(query?: {
    provider?: string;
    status?: string;
    warehouseId?: string;
    page?: number;
    pageSize?: number;
  }) {
    if (!this.hasTable()) {
      return { data: [], pagination: { page: 1, pageSize: 50, total: 0 } };
    }
    const page = Math.max(1, Number(query?.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query?.pageSize) || 50));
    const whScope = scopedWarehouseId();
    if (whScope === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }
    const where: Record<string, unknown> = {
      ...(whScope ? { warehouseId: whScope } : query?.warehouseId ? { warehouseId: query.warehouseId } : {}),
      ...(query?.provider ? { provider: query.provider.trim().toUpperCase() } : {}),
      ...(query?.status ? { status: query.status.trim().toUpperCase() } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.inboundWebhookLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.inboundWebhookLog.count({ where }),
    ]);
    return {
      data: rows,
      pagination: { page, pageSize, total },
    };
  }

  async findByIdScoped(id: string) {
    if (!this.hasTable()) throw new NotFoundException('InboundWebhookLog 不可用');
    const row = await this.prisma.inboundWebhookLog.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('入站 Webhook 日志不存在');
    assertWarehouseAccess(row.warehouseId);
    return row;
  }
}
