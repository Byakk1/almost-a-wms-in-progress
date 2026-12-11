import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation } from '../common/doc-no';
import {
  CreateCarrierProviderDto,
  CreateLogisticsProductDto,
  UpdateCarrierProviderDto,
  UpdateLogisticsProductDto,
} from './dto/logistics.dto';
import type { Actor } from '../users/users.service';

@Injectable()
export class LogisticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async listProviders(includeInactive = false) {
    return this.prisma.carrierProvider.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: { code: 'asc' },
      include: { _count: { select: { products: true } } },
    });
  }

  async createProvider(dto: CreateCarrierProviderDto, actor?: Actor) {
    const code = dto.code.trim().toUpperCase();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.carrierProvider.create({
          data: {
            code,
            name: dto.name.trim(),
            adapterType: dto.adapterType ?? 'SANDBOX',
            apiBaseUrl: dto.apiBaseUrl?.trim() || null,
            returnAddressJson: dto.returnAddressJson?.trim() || null,
            isActive: true,
          },
        });
        await this.opLog.log(
          {
            entityType: 'CARRIER_PROVIDER',
            entityId: created.id,
            action: 'CREATE',
            afterData: { code: created.code, name: created.name, adapterType: created.adapterType },
            description: `新增承运服务商 ${created.code}（${created.name}）`,
            operatorId: actor?.sub,
          },
          tx,
        );
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`服务商编码 ${code} 已存在`);
      }
      throw err;
    }
  }

  async updateProvider(id: string, dto: UpdateCarrierProviderDto, actor?: Actor) {
    const existing = await this.prisma.carrierProvider.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('服务商不存在');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.carrierProvider.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.adapterType !== undefined ? { adapterType: dto.adapterType } : {}),
          ...(dto.apiBaseUrl !== undefined ? { apiBaseUrl: dto.apiBaseUrl.trim() || null } : {}),
          ...(dto.returnAddressJson !== undefined
            ? { returnAddressJson: dto.returnAddressJson.trim() || null }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      await this.opLog.log(
        {
          entityType: 'CARRIER_PROVIDER',
          entityId: id,
          action: 'UPDATE',
          afterData: { code: updated.code, name: updated.name, isActive: updated.isActive },
          description: `更新承运服务商 ${updated.code}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  async listProducts(query: { providerId?: string; includeInactive?: boolean }) {
    return this.prisma.logisticsProduct.findMany({
      where: {
        ...(query.providerId?.trim() ? { providerId: query.providerId.trim() } : {}),
        ...(query.includeInactive ? {} : { isActive: true }),
      },
      orderBy: { code: 'asc' },
      include: { provider: { select: { id: true, code: true, name: true } } },
    });
  }

  async createProduct(dto: CreateLogisticsProductDto, actor?: Actor) {
    const provider = await this.prisma.carrierProvider.findUnique({
      where: { id: dto.providerId },
      select: { id: true, code: true },
    });
    if (!provider) throw new NotFoundException('所属服务商不存在');

    const code = dto.code.trim().toUpperCase();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.logisticsProduct.create({
          data: {
            providerId: dto.providerId,
            code,
            name: dto.name.trim(),
            countryScope: dto.countryScope?.trim().toUpperCase() || null,
            maxWeightKg: dto.maxWeightKg ?? null,
            maxLengthCm: dto.maxLengthCm ?? null,
            labelTemplateZpl: dto.labelTemplateZpl?.trim() || null,
            isActive: true,
          },
          include: { provider: { select: { id: true, code: true, name: true } } },
        });
        await this.opLog.log(
          {
            entityType: 'LOGISTICS_PRODUCT',
            entityId: created.id,
            action: 'CREATE',
            afterData: { code: created.code, name: created.name, providerCode: provider.code },
            description: `新增物流产品 ${created.code}（${created.name}）`,
            operatorId: actor?.sub,
          },
          tx,
        );
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`物流产品编码 ${code} 已存在`);
      }
      throw err;
    }
  }

  async updateProduct(id: string, dto: UpdateLogisticsProductDto, actor?: Actor) {
    const existing = await this.prisma.logisticsProduct.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('物流产品不存在');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.logisticsProduct.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.countryScope !== undefined
            ? { countryScope: dto.countryScope.trim().toUpperCase() || null }
            : {}),
          ...(dto.maxWeightKg !== undefined ? { maxWeightKg: dto.maxWeightKg } : {}),
          ...(dto.maxLengthCm !== undefined ? { maxLengthCm: dto.maxLengthCm } : {}),
          ...(dto.labelTemplateZpl !== undefined
            ? { labelTemplateZpl: dto.labelTemplateZpl.trim() || null }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        include: { provider: { select: { id: true, code: true, name: true } } },
      });
      await this.opLog.log(
        {
          entityType: 'LOGISTICS_PRODUCT',
          entityId: id,
          action: 'UPDATE',
          afterData: { code: updated.code, name: updated.name, isActive: updated.isActive },
          description: `更新物流产品 ${updated.code}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }
}
