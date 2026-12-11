import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation } from '../common/doc-no';
import { normalizeCaProvince, normalizeCountry } from '../common/destination';
import {
  BulkImportOdaDto,
  CreateLogisticsRuleDto,
  CreateOdaAreaDto,
  EvaluateLogisticsDto,
  UpdateLogisticsRuleDto,
  UpsertGeoAliasDto,
} from './dto/logistics-rules.dto';
import type { Actor } from '../users/users.service';

export interface RuleConditions {
  countryCodes?: string[];
  postalPrefixes?: string[];
  minWeightKg?: number;
  maxWeightKg?: number;
  maxLengthCm?: number;
  batteryRequired?: boolean;
  hazardousOnly?: boolean;
  odaOnly?: boolean;
}

export interface LogisticsEvaluationResult {
  normalizedCountry: string | null;
  normalizedProvince: string | null;
  isOdaRemote: boolean;
  odaMatchedPrefix: string | null;
  odaSurchargeAmount: number | null;
  addressCheckStatus: 'PASS' | 'WARNING' | 'BLOCKED';
  addressIssues: string[];
  matchedRules: Array<{
    code: string;
    name: string;
    action: string;
    targetCarrier: string | null;
    targetServiceName: string | null;
    blockReason: string | null;
  }>;
  recommendedCarrier: string | null;
  recommendedServiceName: string | null;
  blocked: boolean;
  blockReason: string | null;
}

const normalizeKey = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toUpperCase();

@Injectable()
export class LogisticsRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  // ─── ODA Remote Areas ───────────────────────────────────────────────

  async listOdaAreas(countryCode?: string) {
    return this.prisma.odaRemoteArea.findMany({
      where: countryCode ? { countryCode: countryCode.trim().toUpperCase() } : {},
      orderBy: [{ countryCode: 'asc' }, { postalPrefix: 'asc' }],
      take: 500,
    });
  }

  async createOdaArea(dto: CreateOdaAreaDto, actor?: Actor) {
    const countryCode = dto.countryCode.trim().toUpperCase();
    const postalPrefix = dto.postalPrefix.trim().toUpperCase().replace(/\s+/g, '');
    const carrierCode = dto.carrierCode?.trim().toUpperCase() || '';
    try {
      const row = await this.prisma.odaRemoteArea.create({
        data: {
          countryCode,
          postalPrefix,
          carrierCode,
          surchargeAmount: dto.surchargeAmount ?? null,
          currency: (dto.currency ?? 'USD').toUpperCase(),
          regionName: dto.regionName?.trim() || null,
        },
      });
      await this.opLog.log({
        entityType: 'ODA_REMOTE_AREA',
        entityId: row.id,
        action: 'CREATE',
        afterData: { countryCode, postalPrefix, carrierCode },
        description: `新增 ODA 偏远邮编前缀 ${countryCode}/${postalPrefix}`,
        operatorId: actor?.sub,
      });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new ConflictException(`ODA 邮编前缀 ${countryCode}/${postalPrefix} 已存在`);
      }
      throw e;
    }
  }

  async bulkImportOda(dto: BulkImportOdaDto, actor?: Actor) {
    const countryCode = dto.countryCode.trim().toUpperCase();
    const carrierCode = dto.carrierCode?.trim().toUpperCase() || '';
    const currency = (dto.currency ?? 'USD').toUpperCase();
    const prefixes = [
      ...new Set(
        dto.prefixesText
          .split(/[\r\n,;]+/)
          .map((s) => s.trim().toUpperCase().replace(/\s+/g, ''))
          .filter(Boolean),
      ),
    ];
    if (prefixes.length === 0) {
      throw new BadRequestException('请至少提供 1 个邮编前缀');
    }
    let upserted = 0;
    for (const postalPrefix of prefixes) {
      await this.prisma.odaRemoteArea.upsert({
        where: {
          countryCode_postalPrefix_carrierCode: { countryCode, postalPrefix, carrierCode },
        },
        create: {
          countryCode,
          postalPrefix,
          carrierCode,
          surchargeAmount: dto.surchargeAmount ?? null,
          currency,
          isActive: true,
        },
        update: {
          ...(dto.surchargeAmount !== undefined ? { surchargeAmount: dto.surchargeAmount } : {}),
          currency,
          isActive: true,
        },
      });
      upserted += 1;
    }
    await this.opLog.log({
      entityType: 'ODA_REMOTE_AREA',
      entityId: `${countryCode}:${carrierCode || 'ALL'}`,
      action: 'BULK_IMPORT',
      afterData: { countryCode, carrierCode, count: upserted },
      description: `批量导入 ${countryCode} ODA 偏远前缀 ${upserted} 条`,
      operatorId: actor?.sub,
    });
    return { countryCode, carrierCode, importedCount: upserted };
  }

  async deleteOdaArea(id: string) {
    const row = await this.prisma.odaRemoteArea.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('ODA 偏远配置不存在');
    await this.prisma.odaRemoteArea.delete({ where: { id } });
    return { id, deleted: true };
  }

  // ─── Geo Region Aliases ─────────────────────────────────────────────

  async listGeoAliases(countryCode?: string) {
    return this.prisma.geoRegionAlias.findMany({
      where: countryCode ? { countryCode: countryCode.trim().toUpperCase() } : {},
      orderBy: [{ countryCode: 'asc' }, { canonicalCode: 'asc' }, { aliasName: 'asc' }],
      take: 500,
    });
  }

  async upsertGeoAlias(dto: UpsertGeoAliasDto, actor?: Actor) {
    const countryCode = dto.countryCode.trim().toUpperCase();
    const canonicalCode = dto.canonicalCode.trim().toUpperCase();
    const aliasName = normalizeKey(dto.aliasName);
    const row = await this.prisma.geoRegionAlias.upsert({
      where: { countryCode_aliasName: { countryCode, aliasName } },
      create: {
        countryCode,
        canonicalCode,
        aliasName,
        cityName: dto.cityName?.trim() || null,
        isActive: dto.isActive ?? true,
      },
      update: {
        canonicalCode,
        cityName: dto.cityName?.trim() || null,
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'GEO_REGION_ALIAS',
      entityId: row.id,
      action: 'UPSERT',
      afterData: { countryCode, aliasName, canonicalCode },
      description: `维护地区简码映射 ${countryCode}: ${aliasName} → ${canonicalCode}`,
      operatorId: actor?.sub,
    });
    return row;
  }

  async deleteGeoAlias(id: string) {
    const row = await this.prisma.geoRegionAlias.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('地区简码映射不存在');
    await this.prisma.geoRegionAlias.delete({ where: { id } });
    return { id, deleted: true };
  }

  // ─── Logistics Routing & Blocking Rules ─────────────────────────────

  async listRules(includeInactive = false) {
    const rows = await this.prisma.logisticsRule.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((r) => ({
      ...r,
      conditions: this.parseConditions(r.conditionsJson),
    }));
  }

  async createRule(dto: CreateLogisticsRuleDto, actor?: Actor) {
    const code = dto.code.trim().toUpperCase();
    try {
      const row = await this.prisma.logisticsRule.create({
        data: {
          code,
          name: dto.name.trim(),
          priority: dto.priority ?? 100,
          ruleType: dto.ruleType ?? 'ROUTING',
          action: dto.action ?? 'ASSIGN_PRODUCT',
          conditionsJson: JSON.stringify(dto.conditions ?? {}),
          targetCarrier: dto.targetCarrier?.trim() || null,
          targetServiceName: dto.targetServiceName?.trim() || null,
          blockReason: dto.blockReason?.trim() || null,
        },
      });
      await this.opLog.log({
        entityType: 'LOGISTICS_RULE',
        entityId: row.id,
        action: 'CREATE',
        afterData: { code: row.code, action: row.action, priority: row.priority },
        description: `新建物流规则 ${row.code} (${row.name})`,
        operatorId: actor?.sub,
      });
      return { ...row, conditions: this.parseConditions(row.conditionsJson) };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`物流规则编码「${code}」已存在`);
      throw e;
    }
  }

  async updateRule(id: string, dto: UpdateLogisticsRuleDto, actor?: Actor) {
    const existing = await this.prisma.logisticsRule.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('物流规则不存在');
    const row = await this.prisma.logisticsRule.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.ruleType !== undefined ? { ruleType: dto.ruleType } : {}),
        ...(dto.action !== undefined ? { action: dto.action } : {}),
        ...(dto.conditions !== undefined ? { conditionsJson: JSON.stringify(dto.conditions) } : {}),
        ...(dto.targetCarrier !== undefined ? { targetCarrier: dto.targetCarrier?.trim() || null } : {}),
        ...(dto.targetServiceName !== undefined
          ? { targetServiceName: dto.targetServiceName?.trim() || null }
          : {}),
        ...(dto.blockReason !== undefined ? { blockReason: dto.blockReason?.trim() || null } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'LOGISTICS_RULE',
      entityId: id,
      action: 'UPDATE',
      afterData: { code: row.code, isActive: row.isActive, action: row.action },
      description: `更新物流规则 ${row.code}`,
      operatorId: actor?.sub,
    });
    return { ...row, conditions: this.parseConditions(row.conditionsJson) };
  }

  async deleteRule(id: string) {
    const existing = await this.prisma.logisticsRule.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('物流规则不存在');
    await this.prisma.logisticsRule.delete({ where: { id } });
    return { id, deleted: true };
  }

  // ─── Real-Time Evaluation & Address Validation Engine ───────────────

  async evaluate(input: EvaluateLogisticsDto): Promise<LogisticsEvaluationResult> {
    const rawCountry = input.country?.trim() || '';
    const rawProvince = input.province?.trim() || '';
    const rawPostal = input.postalCode?.trim() || '';
    const compactPostal = rawPostal.toUpperCase().replace(/\s+/g, '');

    // 1. Country normalization (built-in table + DB Country master)
    let normalizedCountry = normalizeCountry(rawCountry);
    let countryRow = normalizedCountry
      ? await this.prisma.country.findUnique({ where: { code: normalizedCountry } })
      : null;
    if (!countryRow && rawCountry) {
      const upper = rawCountry.toUpperCase();
      countryRow = await this.prisma.country.findFirst({
        where: {
          isActive: true,
          OR: [
            { code: upper },
            { iso3: upper },
            { nameEn: { equals: rawCountry, mode: 'insensitive' } },
            { nameZh: rawCountry },
          ],
        },
      });
      if (countryRow) normalizedCountry = countryRow.code;
    }

    // 2. Province / State canonicalization (DB GeoRegionAlias first, then CA built-in)
    let normalizedProvince: string | null = rawProvince || null;
    if (normalizedCountry && rawProvince) {
      const aliasKey = normalizeKey(rawProvince);
      const dbAlias = await this.prisma.geoRegionAlias.findFirst({
        where: { countryCode: normalizedCountry, aliasName: aliasKey, isActive: true },
      });
      if (dbAlias) {
        normalizedProvince = dbAlias.canonicalCode;
      } else if (normalizedCountry === 'CA') {
        normalizedProvince = normalizeCaProvince(rawProvince) ?? rawProvince;
      }
    }

    // 3. Address validation checks (non-blocking warnings unless a BLOCK rule matches)
    const addressIssues: string[] = [];
    if (rawCountry && !normalizedCountry) {
      addressIssues.push(`未识别的国家/地区：${rawCountry}`);
    }
    if (rawPostal && countryRow?.postalRegex) {
      try {
        const re = new RegExp(countryRow.postalRegex);
        if (!re.test(rawPostal)) {
          addressIssues.push(`${countryRow.code} 邮编格式不规范（${rawPostal}）`);
        }
      } catch {
        // ignore invalid regex
      }
    }
    if (input.address1 && input.address1.trim().length > 120) {
      addressIssues.push('地址行超过 120 字符，部分承运商面单可能截断');
    }

    // 4. ODA Remote Area check (longest matching prefix wins)
    let isOdaRemote = false;
    let odaMatchedPrefix: string | null = null;
    let odaSurchargeAmount: number | null = null;
    if (normalizedCountry && compactPostal) {
      const carrierKey = input.carrier?.trim().toUpperCase() || '';
      const candidates = await this.prisma.odaRemoteArea.findMany({
        where: {
          countryCode: normalizedCountry,
          isActive: true,
          carrierCode: { in: carrierKey ? [carrierKey, ''] : [''] },
        },
      });
      const matched = candidates
        .filter((c) => compactPostal.startsWith(c.postalPrefix.toUpperCase()))
        .sort((a, b) => b.postalPrefix.length - a.postalPrefix.length);
      if (matched.length > 0) {
        isOdaRemote = true;
        odaMatchedPrefix = matched[0].postalPrefix;
        odaSurchargeAmount =
          matched[0].surchargeAmount != null ? Number(matched[0].surchargeAmount) : null;
      }
    }

    // 5. Evaluate active LogisticsRules in priority order
    const rules = await this.prisma.logisticsRule.findMany({
      where: { isActive: true },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });

    const matchedRules: LogisticsEvaluationResult['matchedRules'] = [];
    let recommendedCarrier: string | null = null;
    let recommendedServiceName: string | null = null;
    let blocked = false;
    let blockReason: string | null = null;

    for (const rule of rules) {
      const cond = this.parseConditions(rule.conditionsJson);
      if (
        !this.matchesConditions(cond, {
          country: normalizedCountry,
          compactPostal,
          weightKg: input.weightKg,
          maxLengthCm: input.maxLengthCm,
          hasBattery: Boolean(input.hasBattery),
          isHazardous: Boolean(input.isHazardous),
          isOdaRemote,
          hasAddressIssues: addressIssues.length > 0,
        })
      ) {
        continue;
      }

      matchedRules.push({
        code: rule.code,
        name: rule.name,
        action: rule.action,
        targetCarrier: rule.targetCarrier,
        targetServiceName: rule.targetServiceName,
        blockReason: rule.blockReason,
      });

      if (rule.action === 'ASSIGN_PRODUCT' && !recommendedCarrier && !recommendedServiceName) {
        recommendedCarrier = rule.targetCarrier ?? null;
        recommendedServiceName = rule.targetServiceName ?? null;
      } else if (rule.action === 'FLAG_WARNING' && rule.blockReason) {
        addressIssues.push(`[规则 ${rule.code}] ${rule.blockReason}`);
      } else if (rule.action === 'BLOCK' && !blocked) {
        blocked = true;
        blockReason = rule.blockReason || `命中物流拦截规则「${rule.name}」(${rule.code})`;
      }
    }

    const addressCheckStatus: 'PASS' | 'WARNING' | 'BLOCKED' = blocked
      ? 'BLOCKED'
      : addressIssues.length > 0 || isOdaRemote
        ? 'WARNING'
        : 'PASS';

    return {
      normalizedCountry,
      normalizedProvince,
      isOdaRemote,
      odaMatchedPrefix,
      odaSurchargeAmount,
      addressCheckStatus,
      addressIssues,
      matchedRules,
      recommendedCarrier,
      recommendedServiceName,
      blocked,
      blockReason,
    };
  }

  private parseConditions(raw: string): RuleConditions {
    try {
      return (JSON.parse(raw || '{}') ?? {}) as RuleConditions;
    } catch {
      return {};
    }
  }

  private matchesConditions(
    cond: RuleConditions,
    ctx: {
      country: string | null;
      compactPostal: string;
      weightKg?: number;
      maxLengthCm?: number;
      hasBattery: boolean;
      isHazardous: boolean;
      isOdaRemote: boolean;
      hasAddressIssues: boolean;
    },
  ): boolean {
    if (cond.countryCodes && cond.countryCodes.length > 0) {
      const upperSet = new Set(cond.countryCodes.map((c) => c.toUpperCase()));
      if (!ctx.country || !upperSet.has(ctx.country)) return false;
    }
    if (cond.postalPrefixes && cond.postalPrefixes.length > 0) {
      const okPrefix = cond.postalPrefixes.some((p) =>
        ctx.compactPostal.startsWith(p.trim().toUpperCase().replace(/\s+/g, '')),
      );
      if (!okPrefix) return false;
    }
    if (cond.minWeightKg !== undefined && (ctx.weightKg === undefined || ctx.weightKg < cond.minWeightKg)) {
      return false;
    }
    if (cond.maxWeightKg !== undefined && (ctx.weightKg === undefined || ctx.weightKg > cond.maxWeightKg)) {
      return false;
    }
    if (cond.maxLengthCm !== undefined && (ctx.maxLengthCm === undefined || ctx.maxLengthCm <= cond.maxLengthCm)) {
      return false;
    }
    if (cond.batteryRequired === true && !ctx.hasBattery) return false;
    if (cond.hazardousOnly === true && !ctx.isHazardous) return false;
    if (cond.odaOnly === true && !ctx.isOdaRemote) return false;
    return true;
  }
}
