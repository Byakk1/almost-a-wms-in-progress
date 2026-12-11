import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { FeeService } from '../fee/fee.service';
import {
  ApplyWeightTemplateDto,
  AssignPricePackageDto,
  CreateBillTemplateDto,
  CreateFreightQuoteDto,
  CreateFuelRateDto,
  CreatePricePackageDto,
  CreateWeightBandTemplateDto,
  CreateZoneSchemeDto,
} from './dto/finance-ops.dto';
import { createWithDocNoRetry } from './doc-sequence.util';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

@Injectable()
export class FinanceTemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly feeService: FeeService,
  ) {}

  // ─── Zone Schemes (M6.2) ─────────────────────────────────────────────

  async listZoneSchemes() {
    return this.prisma.zoneScheme.findMany({
      include: { _count: { select: { entries: true } }, entries: { take: 50, orderBy: { destination: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createZoneScheme(dto: CreateZoneSchemeDto) {
    const code = dto.code.trim().toUpperCase();
    const existing = await this.prisma.zoneScheme.findUnique({ where: { code } });
    if (existing) throw new ConflictException(`分区方案编码 ${code} 已存在`);

    return this.prisma.zoneScheme.create({
      data: {
        code,
        name: dto.name.trim(),
        carrier: dto.carrier?.trim() || null,
        countryCode: (dto.countryCode || 'CA').trim().toUpperCase(),
        remark: dto.remark?.trim() || null,
        entries: dto.entries?.length
          ? {
              create: dto.entries.map((e) => ({
                origin: (e.origin ?? '').trim(),
                destination: e.destination.trim().toUpperCase(),
                zone: e.zone.trim(),
              })),
            }
          : undefined,
      },
      include: { entries: true, _count: { select: { entries: true } } },
    });
  }

  async addZoneSchemeEntries(schemeId: string, entries: Array<{ origin?: string; destination: string; zone: string }>) {
    const scheme = await this.prisma.zoneScheme.findUnique({ where: { id: schemeId } });
    if (!scheme) throw new NotFoundException('分区方案不存在');
    if (!entries?.length) throw new BadRequestException('请提供至少一条分区映射');

    const res = await this.prisma.zoneSchemeEntry.createMany({
      data: entries.map((e) => ({
        schemeId,
        origin: (e.origin ?? '').trim(),
        destination: e.destination.trim().toUpperCase(),
        zone: e.zone.trim(),
      })),
      skipDuplicates: true,
    });
    return { schemeId, inserted: res.count };
  }

  async applyZoneSchemeToRateCard(schemeId: string, rateCardId: string) {
    const [scheme, card] = await Promise.all([
      this.prisma.zoneScheme.findUnique({ where: { id: schemeId }, include: { entries: true } }),
      this.prisma.rateCard.findUnique({ where: { id: rateCardId } }),
    ]);
    if (!scheme) throw new NotFoundException('分区方案不存在');
    if (!card) throw new NotFoundException('目标价卡不存在');
    if (card.status !== 'DRAFT') {
      throw new BadRequestException(`仅草稿（DRAFT）价卡可导入分区方案，当前状态：${card.status}`);
    }
    if (card.type !== 'SHIPPING') {
      throw new BadRequestException(`仅运费价卡（SHIPPING）可导入分区方案`);
    }
    if (!scheme.entries.length) {
      throw new BadRequestException('该分区方案尚未维护邮编分区明细');
    }

    const res = await this.prisma.shippingZone.createMany({
      data: scheme.entries.map((e) => ({
        rateCardId,
        origin: e.origin,
        destination: e.destination,
        zone: e.zone,
      })),
      skipDuplicates: true,
    });

    await this.opLog.log({
      entityType: 'RateCard',
      entityId: rateCardId,
      action: 'APPLY_ZONE_SCHEME',
      afterData: { schemeCode: scheme.code, inserted: res.count },
      description: `向价卡「${card.name}」导入分区方案 ${scheme.code}（新增 ${res.count} 条）`,
    });

    return { rateCardId, schemeCode: scheme.code, inserted: res.count, totalInScheme: scheme.entries.length };
  }

  // ─── Weight Band Templates (M6.2) ────────────────────────────────────

  async listWeightTemplates() {
    return this.prisma.weightBandTemplate.findMany({
      include: { entries: { orderBy: [{ sortOrder: 'asc' }, { rangeStart: 'asc' }] } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createWeightTemplate(dto: CreateWeightBandTemplateDto) {
    const code = dto.code.trim().toUpperCase();
    const existing = await this.prisma.weightBandTemplate.findUnique({ where: { code } });
    if (existing) throw new ConflictException(`重量段模板编码 ${code} 已存在`);
    if (!dto.entries?.length) throw new BadRequestException('至少需要一条重量段明细');

    return this.prisma.weightBandTemplate.create({
      data: {
        code,
        name: dto.name.trim(),
        chargeUnit: dto.chargeUnit || 'PER_ORDER',
        remark: dto.remark?.trim() || null,
        entries: {
          create: dto.entries.map((e, idx) => ({
            rangeStart: e.rangeStart,
            rangeEnd: e.rangeEnd ?? null,
            sortOrder: e.sortOrder ?? idx + 1,
          })),
        },
      },
      include: { entries: { orderBy: { sortOrder: 'asc' } } },
    });
  }

  async applyWeightTemplateToRateCard(templateId: string, rateCardId: string, dto: ApplyWeightTemplateDto) {
    const [tpl, card] = await Promise.all([
      this.prisma.weightBandTemplate.findUnique({
        where: { id: templateId },
        include: { entries: { orderBy: { sortOrder: 'asc' } } },
      }),
      this.prisma.rateCard.findUnique({ where: { id: rateCardId } }),
    ]);
    if (!tpl) throw new NotFoundException('重量段模板不存在');
    if (!card) throw new NotFoundException('目标价卡不存在');
    if (card.status !== 'DRAFT') {
      throw new BadRequestException(`仅草稿（DRAFT）价卡可应用重量段模板，当前状态：${card.status}`);
    }
    const zones = (dto.zones ?? []).map((z) => z.trim()).filter(Boolean);
    if (!zones.length) throw new BadRequestException('请至少指定一个分区名称');

    const defaultPrice = dto.defaultUnitPrice ?? 0;
    const rows: Array<{
      rateCardId: string;
      itemCode: string | null;
      itemName: string;
      zone: string;
      tierBasis: string;
      rangeStart: number;
      rangeEnd: number | null;
      chargeUnit: string;
      unitPrice: number;
    }> = [];

    for (const zone of zones) {
      for (const band of tpl.entries) {
        const rs = Number(band.rangeStart);
        const re = band.rangeEnd === null ? null : Number(band.rangeEnd);
        rows.push({
          rateCardId,
          itemCode: null,
          itemName: `${zone} (${rs}-${re ?? '∞'} kg)`,
          zone,
          tierBasis: 'WEIGHT_KG',
          rangeStart: rs,
          rangeEnd: re,
          chargeUnit: tpl.chargeUnit,
          unitPrice: defaultPrice,
        });
      }
    }

    const res = await this.prisma.rateCardItem.createMany({ data: rows });
    await this.opLog.log({
      entityType: 'RateCard',
      entityId: rateCardId,
      action: 'APPLY_WEIGHT_TEMPLATE',
      afterData: { templateCode: tpl.code, zones, inserted: res.count },
      description: `向价卡「${card.name}」套用重量段模板 ${tpl.code}（生成 ${res.count} 条）`,
    });

    return { rateCardId, templateCode: tpl.code, inserted: res.count };
  }

  // ─── Fuel Surcharge Rates (M6.3) ─────────────────────────────────────

  async listFuelRates(carrier?: string) {
    return this.prisma.fuelSurchargeRate.findMany({
      where: carrier ? { carrier: { contains: carrier, mode: 'insensitive' } } : undefined,
      orderBy: [{ effectiveFrom: 'desc' }, { carrier: 'asc' }],
    });
  }

  async createFuelRate(dto: CreateFuelRateDto) {
    const from = new Date(dto.effectiveFrom);
    const to = dto.effectiveTo ? new Date(dto.effectiveTo) : null;
    if (to && to <= from) {
      throw new BadRequestException('失效日期必须晚于生效日期');
    }
    return this.prisma.fuelSurchargeRate.create({
      data: {
        carrier: dto.carrier.trim(),
        serviceCode: dto.serviceCode?.trim() || null,
        ratePct: dto.ratePct,
        effectiveFrom: from,
        effectiveTo: to,
        isActive: dto.isActive ?? true,
        note: dto.note?.trim() || null,
      },
    });
  }

  async toggleFuelRate(id: string, isActive: boolean) {
    const existing = await this.prisma.fuelSurchargeRate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('燃油费率记录不存在');
    return this.prisma.fuelSurchargeRate.update({ where: { id }, data: { isActive } });
  }

  async resolveActiveFuelRate(carrier: string, at: Date = new Date()) {
    const row = await this.prisma.fuelSurchargeRate.findFirst({
      where: {
        carrier: { equals: carrier.trim(), mode: 'insensitive' },
        isActive: true,
        effectiveFrom: { lte: at },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
      },
      orderBy: { effectiveFrom: 'desc' },
    });
    return row ? { id: row.id, ratePct: Number(row.ratePct), carrier: row.carrier, effectiveFrom: row.effectiveFrom } : null;
  }

  // ─── Price Packages & Formal Quotes (M6.4) ───────────────────────────

  async listPricePackages() {
    const rows = await this.prisma.pricePackage.findMany({ orderBy: { createdAt: 'desc' } });
    return rows.map((r) => ({
      ...r,
      defaultDiscountRatio: Number(r.defaultDiscountRatio),
      rateCardIds: this.parseJsonArray(r.rateCardIdsJson),
    }));
  }

  async createPricePackage(dto: CreatePricePackageDto) {
    const code = dto.code.trim().toUpperCase();
    const existing = await this.prisma.pricePackage.findUnique({ where: { code } });
    if (existing) throw new ConflictException(`价格套餐编码 ${code} 已存在`);

    const created = await this.prisma.pricePackage.create({
      data: {
        code,
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        defaultDiscountRatio: dto.defaultDiscountRatio ?? 1.0,
        rateCardIdsJson: JSON.stringify(dto.rateCardIds ?? []),
      },
    });
    return {
      ...created,
      defaultDiscountRatio: Number(created.defaultDiscountRatio),
      rateCardIds: this.parseJsonArray(created.rateCardIdsJson),
    };
  }

  async assignPackageToCustomer(packageId: string, dto: AssignPricePackageDto) {
    const [pkg, customer] = await Promise.all([
      this.prisma.pricePackage.findUnique({ where: { id: packageId } }),
      this.prisma.customer.findUnique({ where: { id: dto.customerId } }),
    ]);
    if (!pkg) throw new NotFoundException('价格套餐不存在');
    if (!customer) throw new NotFoundException('客户不存在');

    const cardIds = this.parseJsonArray(pkg.rateCardIdsJson);
    const ratio = dto.discountRatio ?? Number(pkg.defaultDiscountRatio);
    let assigned = 0;

    for (const rateCardId of cardIds) {
      const card = await this.prisma.rateCard.findUnique({ where: { id: rateCardId } });
      if (!card || card.status === 'ARCHIVED') continue;
      await this.prisma.customerRateCard.upsert({
        where: { customerId_rateCardId: { customerId: customer.id, rateCardId } },
        create: { customerId: customer.id, rateCardId, discountRatio: ratio, priority: 10 },
        update: { discountRatio: ratio },
      });
      assigned += 1;
    }

    await this.opLog.log({
      entityType: 'Customer',
      entityId: customer.id,
      action: 'ASSIGN_PRICE_PACKAGE',
      afterData: { packageCode: pkg.code, discountRatio: ratio, assigned },
      description: `为客户 ${customer.name} 应用价格套餐 ${pkg.code}（折扣 ${ratio}，绑定 ${assigned} 张价卡）`,
    });

    return { customerId: customer.id, packageCode: pkg.code, discountRatio: ratio, assigned };
  }

  async listFreightQuotes(customerId?: string) {
    return this.prisma.freightQuote.findMany({
      where: customerId ? { customerId } : undefined,
      include: {
        customer: { select: { id: true, code: true, name: true } },
        warehouse: { select: { id: true, code: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async createFreightQuote(dto: CreateFreightQuoteDto, operatorId?: string) {
    const calc = await this.feeService.calculateFee({
      customerId: dto.customerId,
      warehouseId: dto.warehouseId,
      carrier: dto.carrier,
      destination: dto.destination,
      origin: dto.origin,
      actualWeightKg: dto.weightKg,
      length: dto.length,
      width: dto.width,
      height: dto.height,
    });

    const baseAmount = Number(calc.estimatedFee ?? 0);
    const fuel = await this.resolveActiveFuelRate(dto.carrier);
    const fuelRatePct = fuel ? fuel.ratePct : 0;
    const fuelAmount = round2((baseAmount * fuelRatePct) / 100);
    const totalAmount = round2(baseAmount + fuelAmount);
    const quote = await createWithDocNoRetry(
      'QT',
      async (dayPrefix) => {
        const last = await this.prisma.freightQuote.findFirst({
          where: { quoteNo: { startsWith: dayPrefix } },
          orderBy: { quoteNo: 'desc' },
          select: { quoteNo: true },
        });
        return last?.quoteNo ?? null;
      },
      (quoteNo) =>
        this.prisma.freightQuote.create({
          data: {
            quoteNo,
            customerId: dto.customerId || null,
            warehouseId: dto.warehouseId || null,
            carrier: dto.carrier.trim(),
            destination: dto.destination.trim().toUpperCase(),
            weightKg: dto.weightKg,
            dimensionsJson:
              dto.length && dto.width && dto.height
                ? JSON.stringify({ length: dto.length, width: dto.width, height: dto.height })
                : null,
            baseAmount,
            fuelRatePct,
            fuelAmount,
            totalAmount,
            currency: calc.currency || 'CAD',
            breakdownJson: JSON.stringify(calc),
            validUntil: dto.validUntil ? new Date(dto.validUntil) : new Date(Date.now() + 7 * 86400 * 1000),
            status: 'SENT',
            remark: dto.remark?.trim() || null,
            createdBy: operatorId || null,
          },
          include: {
            customer: { select: { id: true, code: true, name: true } },
            warehouse: { select: { id: true, code: true, name: true } },
          },
        }),
    );

    return quote;
  }

  // ─── Bill Templates (M6.5) ───────────────────────────────────────────

  async listBillTemplates() {
    return this.prisma.billTemplate.findMany({
      include: { bankAccount: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createBillTemplate(dto: CreateBillTemplateDto) {
    const code = dto.code.trim().toUpperCase();
    const existing = await this.prisma.billTemplate.findUnique({ where: { code } });
    if (existing) throw new ConflictException(`账单模板编码 ${code} 已存在`);

    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.billTemplate.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      }
      return tx.billTemplate.create({
        data: {
          code,
          name: dto.name.trim(),
          headerTitle: dto.headerTitle?.trim() || 'Monthly Logistics Statement',
          bankAccountId: dto.bankAccountId || null,
          paymentTerms: dto.paymentTerms?.trim() || 'Net 15 Days',
          footerNote: dto.footerNote?.trim() || null,
          showLogo: dto.showLogo ?? true,
          isDefault: dto.isDefault ?? false,
        },
        include: { bankAccount: true },
      });
    });
  }

  private parseJsonArray(raw: string): string[] {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }
}
