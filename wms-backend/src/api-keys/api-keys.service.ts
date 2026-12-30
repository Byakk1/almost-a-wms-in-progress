import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { ALLOWED_API_KEY_ROLES, CreateApiKeyDto } from './dto/api-key.dto';

export interface ApiKeyActor {
  sub?: string;
  email?: string;
}

const SAFE_SELECT = {
  id: true,
  name: true,
  keyPrefix: true,
  role: true,
  warehouseId: true,
  warehouse: { select: { code: true, name: true } },
  customerId: true,
  customer: { select: { code: true, name: true } },
  isActive: true,
  expiresAt: true,
  lastUsedAt: true,
  createdBy: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list() {
    const rows = await this.prisma.apiKey.findMany({
      select: SAFE_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({
      ...r,
      warehouseCode: r.warehouse?.code ?? null,
      warehouseName: r.warehouse?.name ?? null,
      warehouse: undefined,
      customerCode: r.customer?.code ?? null,
      customerName: r.customer?.name ?? null,
      customer: undefined,
    }));
  }

  async create(dto: CreateApiKeyDto, actor?: ApiKeyActor) {
    const name = dto?.name?.trim();
    if (!name) throw new BadRequestException('请填写密钥名称');
    if (!(ALLOWED_API_KEY_ROLES as readonly string[]).includes(dto.role)) {
      throw new BadRequestException(`API Key 不支持角色 ${dto.role}`);
    }

    const warehouseId: string | null = dto.warehouseId?.trim() || null;
    if (warehouseId) {
      const wh = await this.prisma.warehouse.findUnique({ where: { id: warehouseId } });
      if (!wh) throw new NotFoundException('仓库不存在');
    }

    const customerId: string | null = dto.customerId?.trim() || null;
    if (dto.role === 'CUSTOMER') {
      if (!customerId) {
        throw new BadRequestException('签发 CUSTOMER 角色密钥时必须绑定 customerId（归属货主）');
      }
      const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
      if (!customer) throw new NotFoundException('绑定货主不存在');
    } else if (customerId) {
      throw new BadRequestException('仅 CUSTOMER 角色 API Key 允许绑定 customerId');
    }

    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && Number.isNaN(expiresAt.getTime())) {
      throw new BadRequestException('过期时间无效');
    }

    const prefix = dto.role === 'CUSTOMER' ? 'ck_cust_' : 'ck_live_';
    const rawKey = `${prefix}${randomBytes(24).toString('hex')}`;
    const keyPrefix = rawKey.slice(0, 16);
    const keyHash = createHash('sha256').update(rawKey).digest('hex');

    const created = await this.prisma.apiKey.create({
      data: {
        name,
        keyPrefix,
        keyHash,
        role: dto.role,
        warehouseId,
        customerId,
        isActive: true,
        expiresAt,
        createdBy: actor?.email ?? actor?.sub ?? null,
      },
      select: SAFE_SELECT,
    });

    await this.opLog.log({
      entityType: 'API_KEY',
      entityId: created.id,
      action: 'CREATE',
      beforeData: {},
      afterData: {
        name: created.name,
        keyPrefix: created.keyPrefix,
        role: created.role,
        warehouseId: created.warehouseId,
        customerId: created.customerId,
        expiresAt: created.expiresAt,
      },
      description: `创建 API Key ${created.name}（${created.keyPrefix}..., 角色 ${created.role}${created.customerId ? `, 货主 ${created.customerId}` : ''}）`,
      operatorId: actor?.sub,
    });

    return {
      apiKey: rawKey,
      record: {
        ...created,
        warehouseCode: created.warehouse?.code ?? null,
        warehouseName: created.warehouse?.name ?? null,
        warehouse: undefined,
        customerCode: created.customer?.code ?? null,
        customerName: created.customer?.name ?? null,
        customer: undefined,
      },
    };
  }

  async revoke(id: string, actor?: ApiKeyActor) {
    const existing = await this.prisma.apiKey.findUnique({ where: { id }, select: SAFE_SELECT });
    if (!existing) throw new NotFoundException('API Key 不存在');
    const updated = await this.prisma.apiKey.update({
      where: { id },
      data: { isActive: false },
      select: SAFE_SELECT,
    });
    await this.opLog.log({
      entityType: 'API_KEY',
      entityId: id,
      action: 'REVOKE',
      beforeData: { isActive: existing.isActive },
      afterData: { isActive: false },
      description: `停用 API Key ${existing.name}（${existing.keyPrefix}...）`,
      operatorId: actor?.sub,
    });
    return {
      ...updated,
      warehouseCode: updated.warehouse?.code ?? null,
      warehouseName: updated.warehouse?.name ?? null,
      warehouse: undefined,
    };
  }

  async reactivate(id: string, actor?: ApiKeyActor) {
    const existing = await this.prisma.apiKey.findUnique({ where: { id }, select: SAFE_SELECT });
    if (!existing) throw new NotFoundException('API Key 不存在');
    const updated = await this.prisma.apiKey.update({
      where: { id },
      data: { isActive: true },
      select: SAFE_SELECT,
    });
    await this.opLog.log({
      entityType: 'API_KEY',
      entityId: id,
      action: 'REACTIVATE',
      beforeData: { isActive: existing.isActive },
      afterData: { isActive: true },
      description: `恢复启用 API Key ${existing.name}（${existing.keyPrefix}...）`,
      operatorId: actor?.sub,
    });
    return {
      ...updated,
      warehouseCode: updated.warehouse?.code ?? null,
      warehouseName: updated.warehouse?.name ?? null,
      warehouse: undefined,
    };
  }

  async remove(id: string, actor?: ApiKeyActor) {
    const existing = await this.prisma.apiKey.findUnique({ where: { id }, select: SAFE_SELECT });
    if (!existing) throw new NotFoundException('API Key 不存在');
    await this.prisma.apiKey.delete({ where: { id } });
    await this.opLog.log({
      entityType: 'API_KEY',
      entityId: id,
      action: 'DELETE',
      beforeData: { name: existing.name, keyPrefix: existing.keyPrefix, role: existing.role },
      afterData: {},
      description: `删除 API Key ${existing.name}（${existing.keyPrefix}...）`,
      operatorId: actor?.sub,
    });
    return { id, deleted: true };
  }
}
