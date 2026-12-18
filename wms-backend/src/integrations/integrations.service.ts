import { createHmac, randomBytes } from 'node:crypto';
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
   * Dispatch due PENDING / FAILED outbox events with exponential backoff & DLQ.
   */
  async dispatchOutbox(dto: DispatchOutboxDto = {}) {
    const limit = Math.min(100, Math.max(1, Number(dto.limit) || 25));
    const now = new Date();
    const due = await this.prisma.outboxEvent.findMany({
      where: {
        status: { in: ['PENDING', 'FAILED'] },
        nextRetryAt: { lte: now },
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });

    if (dto.dryRun) {
      return { dryRun: true, dueCount: due.length, events: due.map((e) => ({ id: e.id, eventType: e.eventType, attempts: e.attempts })) };
    }

    const activeSubs = await this.prisma.webhookSubscription.findMany({ where: { isActive: true } });
    let delivered = 0;
    let failed = 0;
    let deadLettered = 0;

    for (const ev of due) {
      const evCustomerId = (ev as any).customerId ?? null;
      const targets = activeSubs.filter((s: any) => {
        if (!matchesEvent(s.events, ev.eventType)) return false;
        if (s.warehouseId && ev.warehouseId && s.warehouseId !== ev.warehouseId) return false;
        // P0-2 Multi-tenant isolation: customer-scoped webhooks ONLY receive events belonging to that exact customerId.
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
          if (!resp.ok) {
            errors.push(`${sub.name}: HTTP ${resp.status}`);
          }
        } catch (err: any) {
          errors.push(`${sub.name}: ${err?.message ?? 'network error'}`);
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
        const backoffSec = Math.min(3600, Math.pow(2, nextAttempts) * 30);
        await this.prisma.outboxEvent.update({
          where: { id: ev.id },
          data: {
            status: isDlq ? 'DEAD_LETTER' : 'FAILED',
            attempts: nextAttempts,
            nextRetryAt: new Date(Date.now() + backoffSec * 1000),
            lastError: errors.join('; ').slice(0, 500),
          },
        });
        if (isDlq) deadLettered += 1;
        else failed += 1;
      }
    }

    return { processed: due.length, delivered, failed, deadLettered };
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
