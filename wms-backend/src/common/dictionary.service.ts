import { Injectable, NotFoundException, ConflictException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from './operation-log.service';

@Injectable()
export class DictionaryService {
  constructor(
    private prisma: PrismaService,
    @Optional() private readonly opLog?: OperationLogService,
  ) {}

  async create(dto: {
    category: string;
    code: string;
    label: string;
    labelEn?: string;
    sortOrder?: number;
    parentCode?: string;
    extra?: string;
  }) {
    const existing = await this.prisma.dictionary.findUnique({
      where: { category_code: { category: dto.category, code: dto.code } },
    });
    if (existing) {
      throw new ConflictException(`字典项 [${dto.category}/${dto.code}] 已存在`);
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.dictionary.create({
        data: {
          category: dto.category,
          code: dto.code,
          label: dto.label,
          labelEn: dto.labelEn,
          sortOrder: dto.sortOrder ?? 0,
          parentCode: dto.parentCode,
          extra: dto.extra,
        },
      });
      await this.opLog?.log(
        {
          entityType: 'DICTIONARY',
          entityId: created.id,
          action: 'CREATE',
          afterData: { category: created.category, code: created.code, label: created.label, isActive: created.isActive },
          description: `新建字典项 ${created.category}/${created.code} (${created.label})`,
        },
        tx,
      );
      return created;
    });
  }

  async bulkCreate(items: {
    category: string;
    code: string;
    label: string;
    labelEn?: string;
    sortOrder?: number;
    parentCode?: string;
    extra?: string;
  }[]) {
    const results: any[] = [];
    for (const item of items) {
      const record = await this.prisma.dictionary.upsert({
        where: { category_code: { category: item.category, code: item.code } },
        create: {
          category: item.category,
          code: item.code,
          label: item.label,
          labelEn: item.labelEn,
          sortOrder: item.sortOrder ?? 0,
          parentCode: item.parentCode,
          extra: item.extra,
        },
        update: {
          label: item.label,
          labelEn: item.labelEn,
          sortOrder: item.sortOrder ?? 0,
          parentCode: item.parentCode,
          extra: item.extra,
        },
      });
      results.push(record);
    }
    if (results.length > 0) {
      await this.opLog?.log({
        entityType: 'DICTIONARY',
        entityId: items[0]?.category ?? 'BULK',
        action: 'BULK_UPSERT',
        afterData: { count: results.length },
        description: `批量导入字典项 ${results.length} 条`,
      });
    }
    return results;
  }

  async listByCategory(category: string) {
    return this.prisma.dictionary.findMany({
      where: { category, isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
  }

  async listCategories() {
    const items = await this.prisma.dictionary.findMany({
      select: { category: true },
      distinct: ['category'],
      orderBy: { category: 'asc' },
    });
    return items.map((i) => i.category);
  }

  async update(id: string, dto: {
    label?: string;
    labelEn?: string;
    sortOrder?: number;
    isActive?: boolean;
    parentCode?: string;
    extra?: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.dictionary.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException(`字典项 ${id} 不存在`);

      const updated = await tx.dictionary.update({
        where: { id },
        data: dto,
      });
      await this.opLog?.log(
        {
          entityType: 'DICTIONARY',
          entityId: id,
          action: 'UPDATE',
          beforeData: {
            category: existing.category,
            code: existing.code,
            label: existing.label,
            isActive: existing.isActive,
          },
          afterData: {
            category: updated.category,
            code: updated.code,
            label: updated.label,
            isActive: updated.isActive,
          },
          description: `更新字典项 ${updated.category}/${updated.code}`,
        },
        tx,
      );
      return updated;
    });
  }

  async remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.dictionary.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException(`字典项 ${id} 不存在`);

      const updated = await tx.dictionary.update({
        where: { id },
        data: { isActive: false },
      });
      await this.opLog?.log(
        {
          entityType: 'DICTIONARY',
          entityId: id,
          action: 'DELETE',
          beforeData: { category: existing.category, code: existing.code, isActive: existing.isActive },
          afterData: { isActive: false },
          description: `停用字典项 ${existing.category}/${existing.code}`,
        },
        tx,
      );
      return updated;
    });
  }
}
