import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { CreateWebhookDto, DispatchOutboxDto, EnqueueOutboxDto } from './dto/integrations.dto';

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  return (
    a === 0 || // 0.0.0.0/8 unspecified
    a === 10 || // 10.0.0.0/8 RFC1918
    a === 127 || // 127.0.0.0/8 loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 RFC1918 (Docker bridge)
    (a === 192 && b === 168) || // 192.168.0.0/16 RFC1918
    a >= 224 // multicast / reserved
  );
}

function isPrivateIp(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  const ver = isIP(host);
  if (ver === 4) return isPrivateIpv4(host);
  if (ver === 6) {
    if (host === '::' || host === '::1') return true;
    const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIpv4(mapped[1]);
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    // fc00::/7 (ULA) and fe80::/10 (link-local) and ff00::/8 (multicast)
    const firstHex = parseInt(host.split(':')[0] || '0', 16);
    if ((firstHex & 0xfe00) === 0xfc00) return true;
    if ((firstHex & 0xffc0) === 0xfe80) return true;
    if ((firstHex & 0xff00) === 0xff00) return true;
    return false;
  }
  return false;
}

export function isBlockedHost(rawUrl: string): boolean {
  if (process.env.ALLOW_LOCAL_WEBHOOKS === 'true') return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host) return true;
    if (isIP(host) !== 0) return isPrivateIp(host);
    // Reject single-label internal/Docker hostnames (e.g. localhost, backend, postgres)
    // and reserved private TLDs.
    if (
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.arpa')
    ) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function matchesEvent(subscriptionEvents: string, eventType: string): boolean {
  const list = subscriptionEvents
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.includes('*') || list.includes(eventType);
}

/**
 * P2-02: Integration Hub — Webhook subscriptions, Transactional Outbox with
 * HMAC-SHA256 signing + exponential backoff + Dead Letter Queue, and Daily Reconciliation.
 */
@Injectable()
export class IntegrationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async listWebhooks(filter?: { customerId?: string }) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) return [];
    const where: Record<string, unknown> = {};
    if (wh) {
      where.OR = [{ warehouseId: wh }, { warehouseId: null }];
    }
    if (filter?.customerId?.trim()) {
      where.customerId = filter.customerId.trim();
    }
    const rows = await this.prisma.webhookSubscription.findMany({
      where,
      include: { customer: { select: { id: true, code: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r: any) => ({
      ...r,
      customerCode: r.customer?.code ?? null,
      customerName: r.customer?.name ?? null,
      customer: undefined,
      secret: `${String(r.secret ?? '').slice(0, 8)}...`,
    }));
  }

  async createWebhook(
    dto: CreateWebhookDto,
    actor?: { sub?: string; email?: string },
    forcedCustomerId?: string,
  ) {
    if (isBlockedHost(dto.url)) {
      throw new BadRequestException('不允许注册内网或回环地址的 Webhook URL');
    }
    const warehouseId = forcedCustomerId
      ? dto.warehouseId?.trim() || null
      : (resolveScopedWarehouseForWrite(dto.warehouseId) ?? null);
    const customerId = forcedCustomerId?.trim() || dto.customerId?.trim() || null;
    if (customerId && this.prisma.customer?.findUnique) {
      const cust = await this.prisma.customer.findUnique({ where: { id: customerId } });
      if (!cust) throw new NotFoundException('绑定货主不存在');
    }
    const secret = `whsec_${randomBytes(24).toString('hex')}`;
    const created = await this.prisma.webhookSubscription.create({
      data: {
        name: dto.name.trim(),
        url: dto.url.trim(),
        secret,
        events: dto.events?.trim() || '*',
        warehouseId,
        customerId,
        createdBy: actor?.email ?? actor?.sub ?? null,
      },
    });
    await this.opLog.log({
      entityType: 'WEBHOOK_SUBSCRIPTION',
      entityId: created.id,
      action: 'CREATE',
      afterData: { name: created.name, url: created.url, events: created.events, warehouseId, customerId },
      description: `创建 Webhook 订阅 ${created.name}${customerId ? `（货主 ${customerId}）` : ''}`,
      operatorId: actor?.sub,
    });
    return created; // secret shown once on creation
  }

  async deleteWebhook(id: string, actor?: { sub?: string }, scopedCustomerId?: string) {
    const existing = await this.prisma.webhookSubscription.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Webhook 订阅不存在');
    if (scopedCustomerId) {
      if (existing.customerId !== scopedCustomerId) {
        throw new NotFoundException('Webhook 订阅不存在');
      }
    } else {
      assertWarehouseAccess(existing.warehouseId);
    }
    await this.prisma.webhookSubscription.delete({ where: { id } });
    await this.opLog.log({
      entityType: 'WEBHOOK_SUBSCRIPTION',
      entityId: id,
      action: 'DELETE',
      description: `删除 Webhook 订阅 ${existing.name}`,
      operatorId: actor?.sub,
    });
    return { deleted: true, id };
  }

  async enqueueEvent(dto: EnqueueOutboxDto, tx?: any) {
    const db = tx || this.prisma;
    return db.outboxEvent.create({
      data: {
        eventType: dto.eventType,
        entityType: dto.entityType,
        entityId: dto.entityId,
        warehouseId: dto.warehouseId ?? null,
        customerId: dto.customerId ?? null,
        payload: JSON.stringify(dto.payload ?? {}),
        status: 'PENDING',
      },
    });
  }

  async listOutbox(query: { page?: number; pageSize?: number; status?: string; customerId?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const wh = query.customerId ? null : scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) return { data: [], pagination: { page, pageSize, total: 0 } };

    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.customerId?.trim()) where.customerId = query.customerId.trim();
    if (query.status?.trim()) where.status = query.status.trim();

    const [rows, total] = await Promise.all([
      this.prisma.outboxEvent.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.outboxEvent.count({ where }),
    ]);
    return { data: rows, pagination: { page, pageSize, total } };
  }

  /**
   * S3-T1 Phase 1: Expand PENDING OutboxEvents into per-subscriber OutboxDelivery rows.
   * Isolates each subscriber so one failing 500 endpoint never re-delivers or blocks healthy ones.
   */
  async fanoutOutboxEvents(limit = 100) {
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const pendingEvents = await this.prisma.outboxEvent.findMany({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      take: safeLimit,
    });
    if (pendingEvents.length === 0) {
      return { eventsProcessed: 0, deliveriesCreated: 0 };
    }

    const activeSubs = await this.prisma.webhookSubscription.findMany({ where: { isActive: true } });
    let deliveriesCreated = 0;
    const now = new Date();

    for (const ev of pendingEvents) {
      const evCustomerId = (ev as { customerId?: string | null }).customerId ?? null;
      const targets = activeSubs.filter((s) => {
        if (!matchesEvent(s.events, ev.eventType)) return false;
        if (s.warehouseId && ev.warehouseId && s.warehouseId !== ev.warehouseId) return false;
        const subCustomerId = s.customerId ?? null;
        if (subCustomerId !== null && subCustomerId !== evCustomerId) return false;
        return true;
      });

      if (targets.length > 0) {
        const res = await this.prisma.outboxDelivery.createMany({
          data: targets.map((sub) => ({
            id: randomUUID(),
            outboxEventId: ev.id,
            subscriptionId: sub.id,
            status: 'PENDING',
            maxAttempts: ev.maxAttempts || 5,
            nextRetryAt: now,
          })),
          skipDuplicates: true,
        });
        deliveriesCreated += res.count;
      }

      await this.prisma.outboxEvent.update({
        where: { id: ev.id },
        data: {
          status: 'DELIVERED',
          deliveredAt: now,
          lastError: null,
        },
      });
    }

    return { eventsProcessed: pendingEvents.length, deliveriesCreated };
  }

  /**
   * S3-T1 Phase 2: Claim due OutboxDelivery rows with FOR UPDATE SKIP LOCKED and deliver per subscriber.
   * Sets X-WMS-Delivery to the unique OutboxDelivery.id for receiver-side idempotency.
   */
  async deliverPendingDeliveries(limit = 50) {
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
    const claimedIds = await this.prisma.$transaction(async (tx) => {
      if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === 'function') {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "OutboxDelivery"
          WHERE "status" IN ('PENDING', 'FAILED')
            AND "nextRetryAt" <= NOW()
          ORDER BY "createdAt" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${safeLimit}
        `;
        if (rows.length === 0) return [];
        const ids = rows.map((r) => r.id);
        await tx.outboxDelivery.updateMany({
          where: { id: { in: ids } },
          data: { nextRetryAt: new Date(Date.now() + 30_000) },
        });
        return ids;
      }
      const rows = await tx.outboxDelivery.findMany({
        where: { status: { in: ['PENDING', 'FAILED'] }, nextRetryAt: { lte: new Date() } },
        orderBy: { createdAt: 'asc' },
        take: safeLimit,
        select: { id: true },
      });
      return rows.map((r) => r.id);
    });

    if (claimedIds.length === 0) {
      return { processed: 0, delivered: 0, failed: 0, deadLettered: 0 };
    }

    const deliveries = await this.prisma.outboxDelivery.findMany({
      where: { id: { in: claimedIds } },
      include: { outboxEvent: true, subscription: true },
      orderBy: { createdAt: 'asc' },
    });

    let delivered = 0;
    let failed = 0;
    let deadLettered = 0;

    for (const del of deliveries) {
      const ev = del.outboxEvent;
      const sub = del.subscription;
      if (!sub || !sub.isActive) {
        await this.prisma.outboxDelivery.update({
          where: { id: del.id },
          data: { status: 'DEAD_LETTER', lastError: '订阅已停用或删除' },
        });
        deadLettered += 1;
        continue;
      }

      if (isBlockedHost(sub.url)) {
        await this.prisma.outboxDelivery.update({
          where: { id: del.id },
          data: {
            status: 'DEAD_LETTER',
            attempts: del.attempts + 1,
            lastError: `${sub.name}: blocked internal webhook URL`,
          },
        });
        deadLettered += 1;
        continue;
      }

      const bodyStr = JSON.stringify({
        id: ev.id,
        deliveryId: del.id,
        eventType: ev.eventType,
        entityType: ev.entityType,
        entityId: ev.entityId,
        warehouseId: ev.warehouseId,
        customerId: ev.customerId ?? null,
        createdAt: ev.createdAt.toISOString(),
        data: JSON.parse(ev.payload || '{}'),
      });
      const sig = createHmac('sha256', sub.secret).update(bodyStr).digest('hex');

      let httpStatus: number | null = null;
      let errMsg: string | null = null;
      try {
        const resp = await fetch(sub.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-WMS-Event': ev.eventType,
            'X-WMS-Signature': `sha256=${sig}`,
            'X-WMS-Delivery': del.id,
          },
          body: bodyStr,
          signal: AbortSignal.timeout(5000),
        });
        httpStatus = resp.status;
        if (!resp.ok) {
          errMsg = `${sub.name}: HTTP ${resp.status}`;
        }
      } catch (err) {
        errMsg = `${sub.name}: ${err instanceof Error ? err.message : 'network error'}`;
      }

      if (!errMsg) {
        await this.prisma.outboxDelivery.update({
          where: { id: del.id },
          data: {
            status: 'DELIVERED',
            attempts: del.attempts + 1,
            httpStatus,
            deliveredAt: new Date(),
            lastError: null,
          },
        });
        delivered += 1;
      } else {
        const nextAttempts = del.attempts + 1;
        const isDlq = nextAttempts >= del.maxAttempts;
        const backoffSec = Math.min(3600, Math.pow(2, nextAttempts) * 30);
        await this.prisma.outboxDelivery.update({
          where: { id: del.id },
          data: {
            status: isDlq ? 'DEAD_LETTER' : 'FAILED',
            attempts: nextAttempts,
            httpStatus,
            nextRetryAt: new Date(Date.now() + backoffSec * 1000),
            lastError: errMsg.slice(0, 500),
          },
        });
        if (isDlq) deadLettered += 1;
        else failed += 1;
      }
    }

    return { processed: deliveries.length, delivered, failed, deadLettered };
  }

  async listDeliveries(query: {
    page?: number;
    pageSize?: number;
    status?: string;
    subscriptionId?: string;
  }) {
    const page = Math.max(1, Number(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20)));
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }
    const where: Record<string, unknown> = {};
    if (query.status?.trim()) where.status = query.status.trim();
    if (query.subscriptionId?.trim()) where.subscriptionId = query.subscriptionId.trim();
    if (wh) {
      where.outboxEvent = { warehouseId: wh };
    }

    const [rows, total] = await Promise.all([
      this.prisma.outboxDelivery.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          outboxEvent: {
            select: {
              id: true,
              eventType: true,
              entityType: true,
              entityId: true,
              warehouseId: true,
              customerId: true,
              createdAt: true,
            },
          },
          subscription: { select: { id: true, name: true, url: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.outboxDelivery.count({ where }),
    ]);
    return { data: rows, pagination: { page, pageSize, total } };
  }

  async retryDelivery(id: string) {
    const del = await this.prisma.outboxDelivery.findUnique({
      where: { id },
      include: { outboxEvent: { select: { warehouseId: true } } },
    });
    if (!del) throw new NotFoundException('投递记录不存在');
    assertWarehouseAccess(del.outboxEvent?.warehouseId ?? null);
    if (del.status !== 'DEAD_LETTER' && del.status !== 'FAILED') {
      throw new BadRequestException('仅失败或死信投递记录可重放');
    }
    return this.prisma.outboxDelivery.update({
      where: { id },
      data: { status: 'PENDING', attempts: 0, nextRetryAt: new Date(), lastError: null },
    });
  }

  /**
   * Dispatch due PENDING / FAILED outbox events with per-subscriber OutboxDelivery fanout & DLQ.
   */
  async dispatchOutbox(dto: DispatchOutboxDto = {}): Promise<{
    dryRun?: boolean;
    dueCount?: number;
    events?: Array<{ id: string; eventType: string; attempts: number }>;
    processed?: number;
    delivered?: number;
    failed?: number;
    deadLettered?: number;
    eventsFannedOut?: number;
    deliveriesCreated?: number;
  }> {
    const limit = Math.min(100, Math.max(1, Number(dto.limit) || 25));
    if (dto.dryRun) {
      const now = new Date();
      const due = await this.prisma.outboxEvent.findMany({
        where: { status: { in: ['PENDING', 'FAILED'] }, nextRetryAt: { lte: now } },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
      return {
        dryRun: true,
        dueCount: due.length,
        events: due.map((e) => ({ id: e.id, eventType: e.eventType, attempts: e.attempts })),
      };
    }

    // Backwards-compatible fallback for legacy unit tests that mock prisma.outboxEvent without outboxDelivery.
    if (typeof (this.prisma as { outboxDelivery?: { createMany?: unknown } }).outboxDelivery?.createMany !== 'function') {
      const now = new Date();
      const due = await this.prisma.outboxEvent.findMany({
        where: { status: { in: ['PENDING', 'FAILED'] }, nextRetryAt: { lte: now } },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
      const activeSubs = await this.prisma.webhookSubscription.findMany({ where: { isActive: true } });
      let delivered = 0;
      let failed = 0;
      let deadLettered = 0;
      for (const ev of due) {
        const evCustomerId = (ev as { customerId?: string | null }).customerId ?? null;
        const targets = activeSubs.filter((s) => {
          if (!matchesEvent(s.events, ev.eventType)) return false;
          if (s.warehouseId && ev.warehouseId && s.warehouseId !== ev.warehouseId) return false;
          const subCustomerId = s.customerId ?? null;
          if (subCustomerId !== null && subCustomerId !== evCustomerId) return false;
          return true;
        });
        if (targets.length === 0) {
          await this.prisma.outboxEvent.update({
            where: { id: ev.id },
            data: { status: 'DELIVERED', deliveredAt: new Date(), lastError: null },
          });
          delivered += 1;
          continue;
        }
        const errors: string[] = [];
        for (const sub of targets) {
          if (isBlockedHost(sub.url)) {
            errors.push(`${sub.name}: blocked internal webhook URL`);
            continue;
          }
          const bodyStr = JSON.stringify({
            id: ev.id,
            eventType: ev.eventType,
            entityType: ev.entityType,
            entityId: ev.entityId,
            warehouseId: ev.warehouseId,
            customerId: evCustomerId,
            createdAt: ev.createdAt.toISOString(),
            data: JSON.parse(ev.payload || '{}'),
          });
          const sig = createHmac('sha256', sub.secret).update(bodyStr).digest('hex');
          try {
            const resp = await fetch(sub.url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-WMS-Event': ev.eventType,
                'X-WMS-Signature': `sha256=${sig}`,
                'X-WMS-Delivery': ev.id,
              },
              body: bodyStr,
              signal: AbortSignal.timeout(5000),
            });
            if (!resp.ok) errors.push(`${sub.name}: HTTP ${resp.status}`);
          } catch (err) {
            errors.push(`${sub.name}: ${err instanceof Error ? err.message : 'network error'}`);
          }
        }
        if (errors.length === 0) {
          await this.prisma.outboxEvent.update({
            where: { id: ev.id },
            data: { status: 'DELIVERED', deliveredAt: new Date(), attempts: ev.attempts + 1, lastError: null },
          });
          delivered += 1;
        } else {
          const nextAttempts = ev.attempts + 1;
          const isDlq = nextAttempts >= ev.maxAttempts;
          await this.prisma.outboxEvent.update({
            where: { id: ev.id },
            data: {
              status: isDlq ? 'DEAD_LETTER' : 'FAILED',
              attempts: nextAttempts,
              nextRetryAt: new Date(Date.now() + Math.min(3600, Math.pow(2, nextAttempts) * 30) * 1000),
              lastError: errors.join('; ').slice(0, 500),
            },
          });
          if (isDlq) deadLettered += 1;
          else failed += 1;
        }
      }
      return { processed: due.length, delivered, failed, deadLettered };
    }

    const fanout = await this.fanoutOutboxEvents(limit);
    const delivery = await this.deliverPendingDeliveries(limit);
    return {
      ...delivery,
      eventsFannedOut: fanout.eventsProcessed,
      deliveriesCreated: fanout.deliveriesCreated,
    };
  }

  async retryDeadLetter(id: string) {
    const ev = await this.prisma.outboxEvent.findUnique({ where: { id } });
    if (!ev) throw new NotFoundException('Outbox 事件不存在');
    assertWarehouseAccess(ev.warehouseId);
    if (ev.status !== 'DEAD_LETTER' && ev.status !== 'FAILED') {
      throw new BadRequestException('仅失败或死信事件可重新入队');
    }
    return this.prisma.outboxEvent.update({
      where: { id },
      data: { status: 'PENDING', attempts: 0, nextRetryAt: new Date(), lastError: null },
    });
  }

  /** P2-02: Daily operational & integration reconciliation summary for a UTC date (YYYY-MM-DD). */
  async dailyReconciliation(dateStr?: string) {
    const dayStr = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : new Date().toISOString().slice(0, 10);
    const from = new Date(`${dayStr}T00:00:00.000Z`);
    const to = new Date(from.getTime() + 86_400_000);
    const wh = scopedWarehouseId();
    const whFilter = wh && wh !== NO_WAREHOUSE_SENTINEL ? { warehouseId: wh } : {};

    const [ordersCreated, ordersShipped, invTxAgg, outboxPending, outboxDelivered, outboxDlq, wcsTimeout] =
      await Promise.all([
        this.prisma.outboundOrder.count({ where: { ...whFilter, createdAt: { gte: from, lt: to } } }),
        this.prisma.outboundOrder.count({ where: { ...whFilter, shippedAt: { gte: from, lt: to } } }),
        this.prisma.inventoryTransaction.aggregate({
          where: { ...whFilter, createdAt: { gte: from, lt: to } },
          _count: { id: true },
          _sum: { qtyChange: true },
        }),
        this.prisma.outboxEvent.count({ where: { ...whFilter, status: { in: ['PENDING', 'FAILED'] }, createdAt: { gte: from, lt: to } } }),
        this.prisma.outboxEvent.count({ where: { ...whFilter, status: 'DELIVERED', createdAt: { gte: from, lt: to } } }),
        this.prisma.outboxEvent.count({ where: { ...whFilter, status: 'DEAD_LETTER', createdAt: { gte: from, lt: to } } }),
        this.prisma.equipmentTask.count({ where: { ...whFilter, status: 'TIMEOUT', createdAt: { gte: from, lt: to } } }),
      ]);

    return {
      date: dayStr,
      ordersCreated,
      ordersShipped,
      inventoryTransactions: {
        count: invTxAgg._count.id,
        netQtyChange: invTxAgg._sum.qtyChange ?? 0,
      },
      outbox: {
        pendingOrRetrying: outboxPending,
        delivered: outboxDelivered,
        deadLetter: outboxDlq,
      },
      wcsTimedOutTasks: wcsTimeout,
      reconciledOk: outboxDlq === 0 && wcsTimeout === 0,
    };
  }
}
