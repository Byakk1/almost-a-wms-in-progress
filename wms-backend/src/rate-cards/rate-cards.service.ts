import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertTransition, RATE_CARD_TRANSITIONS } from '../common/state-machine';
import { CreateRateCardDto, RateCardItemDto, ShippingZoneDto } from './dto/create-rate-card.dto';
import { MAX_DISCOUNT_RATIO, MIN_DISCOUNT_RATIO } from './rate-card.constants';
import {
  AddRateCardItemsDto, AddShippingZonesDto, AssignRateCardDto, QuoteDto,
} from './dto/rate-card-ops.dto';
import {
  CompiledCardData,
  compileCardItems,
  compileZoneIndex,
  findTierBinary,
  queryCompiledItems,
  resolveZoneIndexed,
} from './rate-card-index';

const ENTITY = 'RateCard';

/** Most items findOne will inline before the caller must page via listItems(). */
const ITEM_PREVIEW_CAP = 200;

/** Short TTL for in-memory compiled rate card index (invalidated immediately on any write). */
const CACHE_TTL_MS = 15_000;

/** rangeStart/rangeEnd are nullable Decimals meaning 0 and +∞ respectively. */
const lo = (v: any): number => (v === null || v === undefined ? 0 : Number(v));
const hi = (v: any): number => (v === null || v === undefined ? Infinity : Number(v));

/** Money rounds to 2dp at the boundary; unitPrice keeps its stored 4dp precision. */
const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const round4 = (n: number): number => Math.round((n + Number.EPSILON) * 10000) / 10000;

@Injectable()
export class RateCardsService {
  private readonly cardDataCache = new Map<string, CompiledCardData<any>>();
  private readonly candidatesCache = new Map<
    string,
    { loadedAt: number; value: Array<{ card: any; source: 'CUSTOMER' | 'DEFAULT'; discountRatio: number }> }
  >();

  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
  ) {}

  /** Clear compiled pricing caches (called automatically on every mutation). */
  invalidateCache(): void {
    this.cardDataCache.clear();
    this.candidatesCache.clear();
  }

  private cacheEnabled(): boolean {
    return process.env.RATE_CARD_CACHE !== 'off';
  }

  // ─── Read ───────────────────────────────────────────────────────────

  async list(q: {
    page?: number; pageSize?: number;
    type?: string; cardRole?: string; status?: string; carrier?: string; customerId?: string;
  }) {
    const page = Number(q.page) || 1;
    const pageSize = Math.min(Number(q.pageSize) || 20, 200);

    const where: any = {};
    if (q.type) where.type = q.type;
    if (q.cardRole) where.cardRole = q.cardRole;
    if (q.status) where.status = q.status;
    if (q.carrier) where.carrier = q.carrier;
    if (q.customerId) where.customers = { some: { customerId: q.customerId } };

    const [rows, total] = await Promise.all([
      this.prisma.rateCard.findMany({
        where,
        orderBy: [{ effectiveAt: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { _count: { select: { items: true, zones: true, customers: true } } },
      }),
      this.prisma.rateCard.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        ...r,
        itemCount: r._count.items,
        zoneCount: r._count.zones,
        customerCount: r._count.customers,
        _count: undefined,
      })),
      pagination: { page, pageSize, total },
    };
  }

  async findOne(id: string) {
    const card = await this.prisma.rateCard.findUnique({
      where: { id },
      include: {
        // Items are CAPPED, not unbounded: a shipping card carries one row per
        // (zone × weight band) and runs to several thousand. Returning them all
        // inline would make the detail endpoint unusable. Use listItems() to page.
        items: {
          orderBy: [{ itemCode: 'asc' }, { zone: 'asc' }, { rangeStart: 'asc' }],
          take: ITEM_PREVIEW_CAP,
        },
        customers: { include: { customer: { select: { code: true, name: true } } } },
        _count: { select: { zones: true, items: true } },
      },
    });
    if (!card) throw new NotFoundException('价卡不存在');
    return {
      ...card,
      zoneCount: card._count.zones,
      itemCount: card._count.items,
      itemsTruncated: card._count.items > card.items.length,
      _count: undefined,
      customers: card.customers.map((c) => ({
        customerId: c.customerId,
        customerCode: c.customer.code,
        customerName: c.customer.name,
        priority: c.priority,
        discountRatio: Number(c.discountRatio),
      })),
    };
  }

  async listItems(
    id: string,
    q: { page?: number; pageSize?: number; zone?: string; itemCode?: string },
  ) {
    const page = Number(q.page) || 1;
    const pageSize = Math.min(Number(q.pageSize) || 50, 500);
    const where: any = { rateCardId: id };
    if (q.zone) where.zone = q.zone;
    if (q.itemCode) where.itemCode = q.itemCode;

    const [data, total] = await Promise.all([
      this.prisma.rateCardItem.findMany({
        where,
        orderBy: [{ itemCode: 'asc' }, { zone: 'asc' }, { rangeStart: 'asc' }],
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.rateCardItem.count({ where }),
    ]);
    return { data, pagination: { page, pageSize, total } };
  }

  async listZones(id: string, q: { page?: number; pageSize?: number; zone?: string; origin?: string }) {
    const page = Number(q.page) || 1;
    const pageSize = Math.min(Number(q.pageSize) || 50, 500);
    const where: any = { rateCardId: id };
    if (q.zone) where.zone = q.zone;
    if (q.origin !== undefined) where.origin = q.origin;

    const [data, total] = await Promise.all([
      this.prisma.shippingZone.findMany({
        where, orderBy: [{ origin: 'asc' }, { destination: 'asc' }],
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.shippingZone.count({ where }),
    ]);
    return { data, pagination: { page, pageSize, total } };
  }

  // ─── Write ──────────────────────────────────────────────────────────

  async create(dto: CreateRateCardDto) {
    if (dto.type === 'SHIPPING' && !dto.carrier) {
      throw new BadRequestException('运费价卡必须指定承运商（carrier）');
    }
    (dto.items ?? []).forEach(assertPriceIsKnown);

    const card = await this.prisma.$transaction(async (tx) => {
      const created = await tx.rateCard.create({
        data: {
          name: dto.name,
          type: dto.type,
          cardRole: dto.cardRole ?? 'SELL',
          carrier: dto.carrier ?? null,
          currency: dto.currency ?? 'CAD',
          unitSystem: dto.unitSystem === 'IMPERIAL' ? 'IMPERIAL' : 'METRIC',
          dimDivisor: dto.dimDivisor ?? (dto.unitSystem === 'IMPERIAL' ? 139 : 5000),
          dimExemptionRatio: dto.dimExemptionRatio ?? null,
          peakSeasonMonths: dto.peakSeasonMonths?.trim() || null,
          peakMultiplier: dto.peakMultiplier ?? null,
          isDefault: dto.isDefault ?? false,
          effectiveAt: new Date(dto.effectiveAt),
          expiredAt: dto.expiredAt ? new Date(dto.expiredAt) : null,
          note: dto.note ?? null,
          // status defaults to DRAFT — a card is never born ACTIVE, because
          // activate() is what validates its tiers.
        },
      });
      if (dto.items?.length) {
        await tx.rateCardItem.createMany({ data: dto.items.map((i) => itemRow(created.id, i)) });
      }
      if (dto.zones?.length) {
        await tx.shippingZone.createMany({ data: dto.zones.map((z) => zoneRow(created.id, z)) });
      }
      await this.opLog.log({
        entityType: ENTITY, entityId: created.id, action: 'CREATE',
        afterData: { name: created.name, type: created.type, status: created.status },
        description: `创建价卡 ${created.name}（${created.type}）`,
      }, tx);
      return created;
    });

    this.invalidateCache();
    return this.findOne(card.id);
  }

  async addItems(id: string, dto: AddRateCardItemsDto) {
    const card = await this.mustBeDraft(id, '追加价卡明细');
    dto.items.forEach(assertPriceIsKnown);
    const res = await this.prisma.rateCardItem.createMany({
      data: dto.items.map((i) => itemRow(card.id, i)),
    });
    this.invalidateCache();
    // Returns a summary rather than the whole card: a shipping card is built in
    // chunks of a thousand, and re-serialising thousands of items after every
    // chunk would dominate the import.
    const total = await this.prisma.rateCardItem.count({ where: { rateCardId: card.id } });
    await this.opLog.log({
      entityType: 'RateCard',
      entityId: card.id,
      action: 'ADD_ITEMS',
      afterData: { inserted: res.count, total },
      description: `价卡 ${card.name} 追加明细 ${res.count} 条（累计 ${total}）`,
    });
    return { rateCardId: card.id, inserted: res.count, total };
  }

  async addZones(id: string, dto: AddShippingZonesDto) {
    const card = await this.mustBeDraft(id, '追加分区');
    if (card.type !== 'SHIPPING') {
      throw new BadRequestException(`只有运费价卡可以配置分区，当前类型 [${card.type}]`);
    }
    // skipDuplicates keeps a re-run of a chunked import idempotent — the unique
    // index is (rateCardId, destination).
    const res = await this.prisma.shippingZone.createMany({
      data: dto.zones.map((z) => zoneRow(card.id, z)),
      skipDuplicates: true,
    });
    this.invalidateCache();
    await this.opLog.log({
      entityType: 'RateCard',
      entityId: card.id,
      action: 'ADD_ZONES',
      afterData: { inserted: res.count, submitted: dto.zones.length },
      description: `价卡 ${card.name} 追加分区 ${res.count}/${dto.zones.length} 条`,
    });
    return { rateCardId: card.id, inserted: res.count, submitted: dto.zones.length };
  }

  async removeItem(itemId: string) {
    const out = await this.prisma.$transaction(async (tx) => {
      const item = await tx.rateCardItem.findUnique({
        where: { id: itemId }, include: { rateCard: true },
      });
      if (!item) throw new NotFoundException('价卡明细不存在');
      if (item.rateCard.status !== 'DRAFT') {
        throw new BadRequestException(
          `价卡 [${item.rateCard.status}] 的明细不可删除，改价请新建一张生效日期更晚的价卡`,
        );
      }
      await tx.rateCardItem.delete({ where: { id: itemId } });
      await this.opLog.log(
        {
          entityType: 'RateCard',
          entityId: item.rateCardId,
          action: 'REMOVE_ITEM',
          beforeData: {
            itemId: item.id,
            itemCode: item.itemCode,
            zone: item.zone,
            rangeStart: Number(item.rangeStart),
            unitPrice: item.unitPrice === null ? null : Number(item.unitPrice),
          },
          description: `删除价卡 ${item.rateCard.name} 明细 ${item.itemCode}`,
        },
        tx,
      );
      return { id: itemId, deleted: true };
    });
    this.invalidateCache();
    return out;
  }

  /**
   * DRAFT → ACTIVE. This is the gate: tiers are validated here, once, and the
   * prices are frozen from this point on.
   */
  async activate(id: string) {
    const card = await this.prisma.rateCard.findUnique({ where: { id }, include: { items: true } });
    if (!card) throw new NotFoundException('价卡不存在');
    assertTransition(card.status, 'ACTIVE', RATE_CARD_TRANSITIONS, '价卡');
    if (!card.items.length) throw new BadRequestException('价卡没有任何明细，无法启用');
    if (card.type === 'SHIPPING') {
      const zones = await this.prisma.shippingZone.count({ where: { rateCardId: id } });
      if (!zones) throw new BadRequestException('运费价卡未配置任何分区（ShippingZone），无法启用');
    }

    assertTiersAreSound(card.items);
    await this.assertDefaultNamespaceIsClear(card);

    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.rateCard.update({ where: { id }, data: { status: 'ACTIVE' } });
      await this.opLog.log({
        entityType: ENTITY, entityId: id, action: 'ACTIVATE',
        beforeData: { status: card.status }, afterData: { status: u.status },
        description: `启用价卡 ${u.name}，${card.items.length} 条明细自此冻结`,
      }, tx);
      return u;
    });
    this.invalidateCache();
    return updated;
  }

  /** Phase 4 (M6.1): Submit DRAFT or REJECTED card for formal Finance review. */
  async submitReview(id: string, note?: string, operatorId?: string) {
    const card = await this.prisma.rateCard.findUnique({ where: { id }, include: { items: true } });
    if (!card) throw new NotFoundException('价卡不存在');
    assertTransition(card.status, 'PENDING_REVIEW', RATE_CARD_TRANSITIONS, '价卡');
    if (!card.items.length) throw new BadRequestException('价卡没有任何明细，无法提交审核');
    if (card.type === 'SHIPPING') {
      const zones = await this.prisma.shippingZone.count({ where: { rateCardId: id } });
      if (!zones) throw new BadRequestException('运费价卡未配置任何分区，无法提交审核');
    }
    assertTiersAreSound(card.items);

    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.rateCard.update({
        where: { id },
        data: {
          status: 'PENDING_REVIEW',
          reviewNote: note?.trim() || null,
          submittedAt: new Date(),
          submittedBy: operatorId || null,
        },
      });
      await this.opLog.log(
        {
          entityType: ENTITY,
          entityId: id,
          action: 'SUBMIT_REVIEW',
          beforeData: { status: card.status },
          afterData: { status: u.status, reviewNote: u.reviewNote },
          description: `提交价卡「${u.name}」进入财务审核`,
        },
        tx,
      );
      return u;
    });
    this.invalidateCache();
    return updated;
  }

  /** Phase 4 (M6.1) + PRD-309 SoD: Approve PENDING_REVIEW card -> ACTIVE (validates tiers & freezes prices). */
  async approve(id: string, note?: string, operatorId?: string, actorRole?: string) {
    const card = await this.prisma.rateCard.findUnique({ where: { id }, include: { items: true } });
    if (!card) throw new NotFoundException('价卡不存在');
    assertTransition(card.status, 'ACTIVE', RATE_CARD_TRANSITIONS, '价卡');

    // PRD-309: Practical Segregation of Duties (SoD) — non-SUPER_ADMIN submitters cannot self-approve.
    const isSelfApprove = Boolean(card.submittedBy && operatorId && card.submittedBy === operatorId);
    if (isSelfApprove && actorRole !== 'SUPER_ADMIN') {
      throw new ForbiddenException(
        '职责分离（SoD）：价卡提交人与审核人不可为同一账号，请交由其他财务或超级管理员审核',
      );
    }
    const sodOverride = isSelfApprove && actorRole === 'SUPER_ADMIN';

    if (!card.items.length) throw new BadRequestException('价卡没有任何明细，无法审核通过');
    if (card.type === 'SHIPPING') {
      const zones = await this.prisma.shippingZone.count({ where: { rateCardId: id } });
      if (!zones) throw new BadRequestException('运费价卡未配置任何分区，无法审核通过');
    }
    assertTiersAreSound(card.items);
    await this.assertDefaultNamespaceIsClear(card);

    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.rateCard.update({
        where: { id },
        data: {
          status: 'ACTIVE',
          reviewNote: note?.trim() || card.reviewNote,
          reviewedAt: new Date(),
          reviewedBy: operatorId || null,
        },
      });
      await this.opLog.log(
        {
          entityType: ENTITY,
          entityId: id,
          action: 'APPROVE',
          beforeData: { status: card.status },
          afterData: { status: u.status, reviewNote: u.reviewNote, ...(sodOverride ? { sodOverride: true } : {}) },
          description: `财务审核通过并启用价卡「${u.name}」${sodOverride ? ' [SoD_OVERRIDE]' : ''}`,
        },
        tx,
      );
      return u;
    });
    this.invalidateCache();
    return updated;
  }

  /** Phase 4 (M6.1): Reject PENDING_REVIEW card -> REJECTED with reason. */
  async reject(id: string, reason: string, operatorId?: string) {
    const card = await this.prisma.rateCard.findUnique({ where: { id } });
    if (!card) throw new NotFoundException('价卡不存在');
    assertTransition(card.status, 'REJECTED', RATE_CARD_TRANSITIONS, '价卡');

    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.rateCard.update({
        where: { id },
        data: {
          status: 'REJECTED',
          reviewNote: reason?.trim() || '审核未通过',
          reviewedAt: new Date(),
          reviewedBy: operatorId || null,
        },
      });
      await this.opLog.log(
        {
          entityType: ENTITY,
          entityId: id,
          action: 'REJECT',
          beforeData: { status: card.status },
          afterData: { status: u.status, reviewNote: u.reviewNote },
          description: `驳回价卡「${u.name}」：${u.reviewNote}`,
        },
        tx,
      );
      return u;
    });
    this.invalidateCache();
    return updated;
  }

  /** Phase 4 (M6.1): Return REJECTED card back to DRAFT for price edits. */
  async returnToDraft(id: string) {
    const card = await this.prisma.rateCard.findUnique({ where: { id } });
    if (!card) throw new NotFoundException('价卡不存在');
    assertTransition(card.status, 'DRAFT', RATE_CARD_TRANSITIONS, '价卡');
    const updated = await this.prisma.rateCard.update({
      where: { id },
      data: { status: 'DRAFT' },
    });
    this.invalidateCache();
    return updated;
  }

  async archive(id: string) {
    const card = await this.prisma.rateCard.findUnique({ where: { id } });
    if (!card) throw new NotFoundException('价卡不存在');
    assertTransition(card.status, 'ARCHIVED', RATE_CARD_TRANSITIONS, '价卡');

    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.rateCard.update({ where: { id }, data: { status: 'ARCHIVED' } });
      await this.opLog.log({
        entityType: ENTITY, entityId: id, action: 'ARCHIVE',
        beforeData: { status: card.status }, afterData: { status: u.status },
        description: `归档价卡 ${u.name}`,
      }, tx);
      return u;
    });
    this.invalidateCache();
    return updated;
  }

  // ─── Assignment ─────────────────────────────────────────────────────

  async assign(dto: AssignRateCardDto) {
    const [customer, card] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: dto.customerId } }),
      this.prisma.rateCard.findUnique({ where: { id: dto.rateCardId } }),
    ]);
    if (!customer) throw new NotFoundException('客户不存在');
    if (!card) throw new NotFoundException('价卡不存在');
    if (card.status === 'ARCHIVED') throw new BadRequestException('已归档的价卡不能分配给客户');

    // Re-checked here, not only in the DTO: scripts and background jobs call the
    // service directly and never pass through the ValidationPipe.
    const ratio = dto.discountRatio === undefined ? 1 : Number(dto.discountRatio);
    if (!Number.isFinite(ratio) || ratio < MIN_DISCOUNT_RATIO || ratio > MAX_DISCOUNT_RATIO) {
      throw new BadRequestException(
        `折扣系数 ${dto.discountRatio} 超出允许范围 ` +
        `[${MIN_DISCOUNT_RATIO}, ${MAX_DISCOUNT_RATIO}]，最多 ` +
        `${Math.round((1 - MIN_DISCOUNT_RATIO) * 100)}% 折让`,
      );
    }

    const link = await this.prisma.customerRateCard.upsert({
      where: { customerId_rateCardId: { customerId: dto.customerId, rateCardId: dto.rateCardId } },
      update: { priority: dto.priority ?? 0, discountRatio: ratio },
      create: {
        customerId: dto.customerId, rateCardId: dto.rateCardId,
        priority: dto.priority ?? 0, discountRatio: ratio,
      },
    });
    this.invalidateCache();
    await this.opLog.log({
      entityType: ENTITY, entityId: dto.rateCardId, action: 'ASSIGN',
      afterData: {
        customerId: dto.customerId,
        priority: link.priority,
        discountRatio: Number(link.discountRatio),
      },
      description:
        `价卡 ${card.name} 分配给客户 ${customer.name}（优先级 ${link.priority}，` +
        `折扣系数 ${Number(link.discountRatio)}）`,
    });
    return link;
  }

  async unassign(customerId: string, rateCardId: string) {
    const link = await this.prisma.customerRateCard.findUnique({
      where: { customerId_rateCardId: { customerId, rateCardId } },
    });
    if (!link) throw new NotFoundException('该客户未分配此价卡');
    await this.prisma.customerRateCard.delete({ where: { id: link.id } });
    this.invalidateCache();
    await this.opLog.log({
      entityType: ENTITY, entityId: rateCardId, action: 'UNASSIGN',
      beforeData: { customerId, priority: link.priority },
      description: `解除客户 ${customerId} 的价卡绑定`,
    });
    return { customerId, rateCardId, deleted: true };
  }

  // ─── The engine ─────────────────────────────────────────────────────

  /**
   * Every card that could apply, best first: customer assignments by priority,
   * then the default list prices.
   *
   * Plural on purpose. One `type` routinely spans several cards — the real
   * workbook has a 一件代发 fulfillment card AND an FBA转运 fulfillment card, each
   * carrying different itemCodes. Resolving to a single card would make whichever
   * one lost the sort permanently unreachable, and the symptom is a confusing
   * "no matching item" on a card the caller never asked for.
   */
  private async resolveCandidates(params: {
    customerId?: string; type: string; cardRole?: string; carrier?: string; at?: Date;
  }) {
    const at = params.at ?? new Date();
    const cardRole = params.cardRole ?? 'SELL';
    const cacheKey = `${params.customerId ?? ''}|${params.type}|${cardRole}|${params.carrier ?? ''}|${at.getTime()}`;
    const now = Date.now();
    if (this.cacheEnabled()) {
      const hit = this.candidatesCache.get(cacheKey);
      if (hit && now - hit.loadedAt < CACHE_TTL_MS) return hit.value;
    }

    const dated = {
      type: params.type,
      cardRole,
      status: 'ACTIVE',
      effectiveAt: { lte: at },
      OR: [{ expiredAt: null }, { expiredAt: { gt: at } }],
      ...(params.carrier ? { carrier: params.carrier } : {}),
    };

    const [assigned, defaults] = await Promise.all([
      params.customerId
        ? this.prisma.customerRateCard.findMany({
            where: { customerId: params.customerId, rateCard: dated },
            include: { rateCard: true },
            orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
          })
        : Promise.resolve([]),
      this.prisma.rateCard.findMany({
        where: { ...dated, isDefault: true },
        orderBy: [{ effectiveAt: 'desc' }, { createdAt: 'desc' }],
      }),
    ]);

    const out: Array<{ card: any; source: 'CUSTOMER' | 'DEFAULT'; discountRatio: number }> = assigned.map((a) => ({
      card: a.rateCard,
      source: 'CUSTOMER' as const,
      discountRatio: Number(a.discountRatio),
    }));

    const seen = new Set(out.map((o) => o.card.id));
    // A default card is the published list price — there is no assignment to carry
    // a negotiated multiplier, so it is always billed at 1.0.
    out.push(
      ...defaults.filter((d) => !seen.has(d.id))
        .map((d) => ({ card: d, source: 'DEFAULT' as const, discountRatio: 1 })),
    );

    if (this.cacheEnabled()) {
      if (this.candidatesCache.size > 500) this.candidatesCache.clear();
      this.candidatesCache.set(cacheKey, { loadedAt: now, value: out });
    }
    return out;
  }

  /** Load and compile a card's zones + items once per TTL window for O(1)/O(log K) quoting. */
  private async getCompiledCard(cardId: string, isShipping: boolean): Promise<CompiledCardData<any>> {
    const now = Date.now();
    if (this.cacheEnabled()) {
      const hit = this.cardDataCache.get(cardId);
      if (hit && now - hit.loadedAt < CACHE_TTL_MS) return hit;
    }

    const [items, zoneRows] = await Promise.all([
      this.prisma.rateCardItem.findMany({
        where: { rateCardId: cardId },
        orderBy: { rangeStart: 'asc' },
      }),
      isShipping
        ? this.prisma.shippingZone.findMany({
            where: { rateCardId: cardId },
            select: { origin: true, destination: true, zone: true },
          })
        : Promise.resolve(null),
    ]);

    const compiled: CompiledCardData<any> = {
      loadedAt: now,
      zones: zoneRows ? compileZoneIndex(zoneRows) : null,
      items,
      byExactFilter: compileCardItems(items),
    };
    if (this.cacheEnabled()) {
      if (this.cardDataCache.size > 200) this.cardDataCache.clear();
      this.cardDataCache.set(cardId, compiled);
    }
    return compiled;
  }

  /**
   * Which card applies to this customer, for this fee type, at this instant?
   * The best candidate — see resolveCandidates for why quoting walks the whole
   * list rather than trusting this one.
   */
  async resolveCard(params: {
    customerId?: string; type: string; cardRole?: string; carrier?: string; at?: Date;
  }) {
    const candidates = await this.resolveCandidates(params);
    if (!candidates.length) {
      throw new NotFoundException(
        `未找到适用的价卡：type=${params.type}` +
        `${params.carrier ? ` carrier=${params.carrier}` : ''}` +
        `${params.customerId ? ` customer=${params.customerId}` : ''}` +
        `，且没有可用的默认价卡`,
      );
    }
    return candidates[0];
  }

  /**
   * P0-1: Resolve effective volumetric weight policy for (customer, carrier, type).
   * Precedence: Customer.customDimDivisor -> matched RateCard.dimDivisor -> 5000.
   */
  async resolveDimPolicy(params: {
    customerId?: string;
    customDimDivisor?: number | null;
    type?: string;
    cardRole?: string;
    carrier?: string;
    at?: Date;
  }): Promise<{ dimDivisor: number; dimExemptionRatio: number | null; unitSystem: 'METRIC' | 'IMPERIAL' }> {
    let customerDivisor =
      typeof params.customDimDivisor === 'number' && params.customDimDivisor > 0
        ? params.customDimDivisor
        : null;
    if (customerDivisor === null && params.customerId && this.prisma.customer?.findUnique) {
      const cust = await this.prisma.customer.findUnique({
        where: { id: params.customerId },
        select: { customDimDivisor: true },
      });
      if (cust?.customDimDivisor && cust.customDimDivisor > 0) {
        customerDivisor = cust.customDimDivisor;
      }
    }

    let cardDivisor: number | null = null;
    let dimExemptionRatio: number | null = null;
    let unitSystem: 'METRIC' | 'IMPERIAL' = 'METRIC';
    try {
      const candidates = await this.resolveCandidates({
        customerId: params.customerId,
        type: params.type ?? 'SHIPPING',
        cardRole: params.cardRole ?? 'SELL',
        carrier: params.carrier,
        at: params.at,
      });
      const firstCard = candidates[0]?.card;
      if (firstCard) {
        if (firstCard.unitSystem === 'IMPERIAL') {
          unitSystem = 'IMPERIAL';
        }
        if (typeof firstCard.dimDivisor === 'number' && firstCard.dimDivisor > 0) {
          cardDivisor = firstCard.dimDivisor;
        }
        if (firstCard.dimExemptionRatio !== null && firstCard.dimExemptionRatio !== undefined) {
          const r = Number(firstCard.dimExemptionRatio);
          if (Number.isFinite(r) && r >= 1) dimExemptionRatio = r;
        }
      }
    } catch {
      // Fall back to default divisor if no card exists yet
    }

    const defaultDivisor = unitSystem === 'IMPERIAL' ? 139 : 5000;
    return {
      dimDivisor: customerDivisor ?? cardDivisor ?? defaultDivisor,
      dimExemptionRatio,
      unitSystem,
    };
  }

  /** What does this cost? Resolves the card, matches the tier, computes the amount. */
  async quote(dto: QuoteDto) {
    const at = dto.at ? new Date(dto.at) : new Date();
    const candidates = await this.resolveCandidates({
      customerId: dto.customerId, type: dto.type, cardRole: dto.cardRole, carrier: dto.carrier, at,
    });
    if (!candidates.length) {
      throw new NotFoundException(
        `未找到适用的价卡：type=${dto.type}` +
        `${dto.carrier ? ` carrier=${dto.carrier}` : ''}` +
        `${dto.customerId ? ` customer=${dto.customerId}` : ''}` +
        `，且没有可用的默认价卡`,
      );
    }

    let zoneMiss: string | null = null;
    const triedCards: string[] = [];
    // Every candidate that actually carries the requested item. Collected rather
    // than returned-on-first-hit so an ambiguous DEFAULT lookup can be refused
    // instead of silently resolved — see below.
    const matches: Array<{
      card: any; source: 'CUSTOMER' | 'DEFAULT'; discountRatio: number;
      zone: string | null; items: any[];
    }> = [];

    for (const { card, source, discountRatio } of candidates) {
      const compiled = await this.getCompiledCard(card.id, card.type === 'SHIPPING');

      // SHIPPING: postcode → zone is an O(L) in-memory prefix lookup over the compiled index.
      let zone: string | null = null;
      if (card.type === 'SHIPPING') {
        if (!dto.destination) throw new BadRequestException('运费询价必须提供目的地（destination）');
        zone = compiled.zones
          ? resolveZoneIndexed(compiled.zones, dto.destination, dto.origin ?? '')
          : null;
        if (!zone) {
          zoneMiss =
            `目的地 ${dto.destination} 不在价卡 ${card.name} 的分区表中` +
            `${dto.origin ? `（发货仓 ${dto.origin}）` : ''}`;
          continue;
        }
      }

      const items = queryCompiledItems(compiled.byExactFilter, {
        itemCode: dto.itemCode,
        zone,
        tierBasis: dto.tierBasis,
      });
      if (!items.length) {
        // This card simply doesn't carry the requested item — try the next one.
        triedCards.push(card.name);
        continue;
      }

      matches.push({ card, source, discountRatio, zone, items });

      // A customer assignment carries an explicit priority, which IS the operator's
      // chosen tiebreak — so the first customer match is the answer, no ambiguity.
      if (source === 'CUSTOMER') break;
    }

    if (matches.length) {
      const winner = matches[0];

      // Several DEFAULT cards of the same type legitimately coexist — they are
      // different SERVICE LINES (一件代发 vs FBA转运), each the list price for its
      // own line, and their itemCode namespaces are disjoint. What is NOT
      // legitimate is answering an unqualified lookup by picking whichever happens
      // to sort first: default cards carry no priority, so "first" means "latest
      // effectiveAt", which is a date, not a business decision. Refuse instead.
      if (winner.source === 'DEFAULT' && !dto.itemCode) {
        const rivals = matches.filter((m) => m.source === 'DEFAULT');
        if (rivals.length > 1) {
          throw new BadRequestException(
            `询价条件不足：${rivals.length} 张默认价卡都能匹配` +
            `（${rivals.map((r) => r.card.name).join(' / ')}）。` +
            `它们分属不同业务线，请用 itemCode 指定，例如 ` +
            `${rivals.map((r) => r.items[0]?.itemCode).filter(Boolean).join(' 或 ') || '对应的计费编码'}`,
          );
        }
      }

      return this.priceFrom(
        winner.card, winner.source, winner.zone, winner.items, dto, winner.discountRatio,
      );
    }

    if (zoneMiss) throw new NotFoundException(zoneMiss);
    throw new NotFoundException(
      `价卡 ${triedCards.join(' / ')} 中没有匹配的计费项` +
      `${dto.itemCode ? `（itemCode=${dto.itemCode}）` : ''}`,
    );
  }

  /** Tier match + arithmetic for one already-chosen card. */
  private priceFrom(
    card: any,
    source: 'CUSTOMER' | 'DEFAULT',
    zone: string | null,
    candidates: any[],
    dto: QuoteDto,
    discountRatio = 1,
  ) {
    const flat = candidates.filter((c) => c.tierBasis === 'NONE');
    const tiered = candidates.filter((c) => c.tierBasis !== 'NONE');

    let item: any;
    if (tiered.length) {
      if (dto.value === undefined || dto.value === null) {
        throw new BadRequestException(
          `该计费项按 ${tiered[0].tierBasis} 分梯度，必须提供计费数值（value）`,
        );
      }
      const v = Number(dto.value);
      item = findTierBinary(tiered, v);
      if (!item) {
        throw new NotFoundException(`计费数值 ${v} 未落入价卡 ${card.name} 的任何梯度区间`);
      }
    } else {
      if (flat.length > 1 && !dto.itemCode) {
        throw new BadRequestException(
          `价卡 ${card.name} 有 ${flat.length} 个计费项，请用 itemCode 指定`,
        );
      }
      item = flat[0];
    }

    const quantity = dto.quantity === undefined ? 1 : Number(dto.quantity);
    if (!Number.isFinite(quantity) || quantity < 0) {
      throw new BadRequestException(`计费数量不能为负数或无效值: ${dto.quantity}`);
    }
    const head = {
      rateCardId: card.id, rateCardName: card.name, cardRole: card.cardRole ?? 'SELL',
      unitSystem: (card.unitSystem === 'IMPERIAL' ? 'IMPERIAL' : 'METRIC') as 'METRIC' | 'IMPERIAL',
      dimDivisor: card.dimDivisor ?? (card.unitSystem === 'IMPERIAL' ? 139 : 5000),
      dimExemptionRatio:
        card.dimExemptionRatio !== null && card.dimExemptionRatio !== undefined
          ? Number(card.dimExemptionRatio)
          : null,
      peakSeasonMonths: card.peakSeasonMonths ?? null,
      peakMultiplier:
        card.peakMultiplier !== null && card.peakMultiplier !== undefined
          ? Number(card.peakMultiplier)
          : null,
      source, currency: card.currency,
      zone, itemId: item.id, itemCode: item.itemCode, itemName: item.itemName,
      chargeUnit: item.chargeUnit, tierBasis: item.tierBasis,
      rangeStart: item.rangeStart, rangeEnd: item.rangeEnd,
      quantity, note: item.note,
      discountRatio,
      discountApplied: discountRatio !== 1,
    };

    if (item.quoteOnRequest || item.unitPrice === null) {
      return {
        ...head, listUnitPrice: null, unitPrice: null, listAmount: null, amount: null,
        minFeeApplied: false, quoteOnRequest: true,
        // Deliberately NOT 0 — a 面议 line billed as zero is a silent revenue leak.
        // The discount is reported but cannot be applied to a price that does not exist.
        message: '该项为面议价，需人工报价',
      };
    }

    const listUnitPrice = Number(item.unitPrice);
    // 4dp matches the stored precision of unitPrice, so the discounted rate is
    // representable rather than a repeating value truncated later.
    const unitPrice = round4(listUnitPrice * discountRatio);

    const listAmount = listUnitPrice * quantity;
    const raw = unitPrice * quantity;

    // minFee is an absolute floor and is NOT discounted. It exists to recover a
    // fixed handling cost, so scaling it with the contract multiplier would let a
    // large discount push the charge below the cost the floor was there to cover.
    // Consequence worth knowing: below the floor, a discounted customer pays the
    // same as everyone else — minFeeApplied makes that visible on the response.
    const minFee = item.minFee === null ? null : Number(item.minFee);
    const minFeeApplied = quantity > 0 && minFee !== null && raw < minFee;
    const amount = minFeeApplied ? minFee : raw;

    return {
      ...head,
      listUnitPrice,
      unitPrice,
      listAmount: money(listAmount),
      amount: money(amount),
      minFeeApplied,
      quoteOnRequest: false,
    };
  }

  // ─── helpers ────────────────────────────────────────────────────────

  /**
   * Several DEFAULT cards of the same type are legitimate — they are separate
   * SERVICE LINES (一件代发 vs FBA转运), each the published list price for its own
   * line. What must never happen is two of them claiming the SAME itemCode: a
   * default card carries no priority, so there would be no principled way to pick
   * between them and quote() would answer by sort order, i.e. by effectiveAt.
   *
   * Enforced here rather than in the database because the rule is "these two
   * cards' itemCode SETS must be disjoint", which no unique index can express.
   */
  private async assertDefaultNamespaceIsClear(card: {
    id: string; name: string; type: string; cardRole?: string; carrier: string | null; isDefault: boolean;
  }) {
    if (!card.isDefault) return;

    const mine = (
      await this.prisma.rateCardItem.findMany({
        where: { rateCardId: card.id, itemCode: { not: null } },
        select: { itemCode: true }, distinct: ['itemCode'],
      })
    ).map((i) => i.itemCode!);
    if (!mine.length) return;

    const clash = await this.prisma.rateCardItem.findFirst({
      where: {
        itemCode: { in: mine },
        rateCard: {
          id: { not: card.id },
          isDefault: true,
          status: 'ACTIVE',
          type: card.type,
          cardRole: card.cardRole ?? 'SELL',
          carrier: card.carrier,
        },
      },
      include: { rateCard: { select: { name: true } } },
    });

    if (clash) {
      throw new BadRequestException(
        `计费编码 ${clash.itemCode} 已被另一张生效中的默认价卡「${clash.rateCard.name}」占用。` +
        `同类型的多张默认价卡代表不同业务线，其计费编码必须互不重叠——` +
        `否则询价时无从判断该用哪一张。请改用不同的编码，或先归档那张价卡。`,
      );
    }
  }

  private async mustBeDraft(id: string, action: string) {    const card = await this.prisma.rateCard.findUnique({ where: { id } });
    if (!card) throw new NotFoundException('价卡不存在');
    if (card.status !== 'DRAFT') {
      throw new BadRequestException(
        `价卡状态 [${card.status}] 不允许${action}，只有草稿价卡可以修改；` +
        `改价请新建一张生效日期更晚的价卡`,
      );
    }
    return card;
  }
}

// ─── module-level pure helpers ────────────────────────────────────────

function assertPriceIsKnown(i: RateCardItemDto) {
  const priced = i.unitPrice !== undefined && i.unitPrice !== null;
  if (!priced && !i.quoteOnRequest) {
    throw new BadRequestException(
      `计费项缺少单价：${i.itemCode ?? i.itemName ?? '(未命名)'}。` +
      `若确为面议价，请显式设置 quoteOnRequest=true`,
    );
  }
}

function itemRow(rateCardId: string, i: RateCardItemDto) {
  return {
    rateCardId,
    itemCode: i.itemCode ?? null,
    itemName: i.itemName ?? null,
    zone: i.zone ?? null,
    tierBasis: i.tierBasis ?? 'NONE',
    rangeStart: i.rangeStart ?? null,
    rangeEnd: i.rangeEnd ?? null,
    chargeUnit: i.chargeUnit,
    unitPrice: i.unitPrice ?? null,
    minFee: i.minFee ?? null,
    quoteOnRequest: i.quoteOnRequest ?? false,
    note: i.note ?? null,
  };
}

function zoneRow(rateCardId: string, z: ShippingZoneDto) {
  return {
    rateCardId,
    origin: z.origin ?? '',
    destination: z.destination.replace(/\s+/g, '').toUpperCase(),
    zone: z.zone,
  };
}

/**
 * Tier soundness, checked once at activation.
 *
 * Tiers are grouped by (itemCode, zone, tierBasis) — bands only compete with the
 * bands they share an axis with. Within a group the bands must form a single
 * continuous run: start at 0, no gaps, no overlaps. Both failures are silent and
 * expensive in production — a gap throws at billing time for one unlucky parcel,
 * an overlap bills two different prices for the same weight depending on row order.
 */
export function assertTiersAreSound(items: Array<{
  itemCode: string | null; zone: string | null; tierBasis: string;
  rangeStart: any; rangeEnd: any;
}>) {
  const groups = new Map<string, typeof items>();
  for (const i of items) {
    if (i.tierBasis === 'NONE') continue;
    const key = `${i.itemCode ?? ''}|${i.zone ?? ''}|${i.tierBasis}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(i);
  }

  for (const [key, group] of groups) {
    const label = key.split('|').filter(Boolean).join(' / ');
    const bands = [...group].sort((a, b) => lo(a.rangeStart) - lo(b.rangeStart));

    for (const b of bands) {
      const start = lo(b.rangeStart);
      const end = hi(b.rangeEnd);
      if (!Number.isFinite(start) || (end !== Infinity && !Number.isFinite(end)) || end <= start) {
        throw new BadRequestException(
          `[${label}] 梯度区间无效：起点 ${start} 不小于终点 ${end}`,
        );
      }
    }

    if (lo(bands[0].rangeStart) !== 0) {
      throw new BadRequestException(
        `[${label}] 梯度未从 0 开始，最低一档起点为 ${lo(bands[0].rangeStart)}`,
      );
    }

    for (let n = 1; n < bands.length; n++) {
      const prevEnd = hi(bands[n - 1].rangeEnd);
      const start = lo(bands[n].rangeStart);
      if (start < prevEnd) {
        throw new BadRequestException(
          `[${label}] 梯度区间重叠：${start} 落在上一档 [${lo(bands[n - 1].rangeStart)}, ${prevEnd}) 内`,
        );
      }
      if (start > prevEnd) {
        throw new BadRequestException(
          `[${label}] 梯度区间不连续：${prevEnd} 到 ${start} 之间没有对应价格`,
        );
      }
    }

    if (hi(bands[bands.length - 1].rangeEnd) !== Infinity) {
      throw new BadRequestException(
        `[${label}] 最高一档必须开口（rangeEnd 留空），否则超出 ` +
        `${hi(bands[bands.length - 1].rangeEnd)} 的业务无价可计`,
      );
    }
  }
}
