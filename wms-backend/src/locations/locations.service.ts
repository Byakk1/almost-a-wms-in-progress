import { Injectable, NotFoundException, BadRequestException, ConflictException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation } from '../common/doc-no';
import { buildCsvText, parseCsvTable, pickCsvCell } from '../common/csv.util';
import { assertWarehouseAccess, resolveScopedWarehouseForWrite, scopedWarehouseId } from '../common/warehouse-scope';
import type { LocationStatus } from '@prisma/client';
import type { BulkImportLocationsDto } from './dto/bulk-import-locations.dto';

interface ListLocationsQuery {
  floor?: number;
  status?: LocationStatus;
  warehouseId?: string;
}

@Injectable()
export class LocationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly opLog?: OperationLogService,
  ) {}

  async list(query: ListLocationsQuery) {
    const wh = scopedWarehouseId();
    const where: any = {};
    if (query.floor !== undefined) where.floor = Number(query.floor);
    if (query.status) where.status = query.status;
    if (wh) where.warehouseId = wh;
    else if (query.warehouseId) where.warehouseId = query.warehouseId;

    return this.prisma.location.findMany({
      where,
      include: { locationTypeConfig: true },
      orderBy: [{ pickSeq: 'asc' }, { zone: 'asc' }, { row: 'asc' }, { col: 'asc' }],
    });
  }

  async create(body: {
    code: string;
    warehouseId: string;
    zone?: string;
    row: string;
    col: number;
    floor?: number;
    pickSeq?: number;
    status?: LocationStatus;
    locationType?: 'PICK' | 'STORAGE';
    locationTypeConfigId?: string | null;
    minQty?: number;
    maxQty?: number;
    dedicatedCustomerId?: string | null;
    dedicatedProductId?: string | null;
  }) {
    const warehouseId = resolveScopedWarehouseForWrite(body.warehouseId);
    if (!warehouseId) {
      throw new BadRequestException('warehouseId is required');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.location.create({
          data: {
            code: body.code,
            warehouseId,
            zone: body.zone,
            row: body.row,
            col: Number(body.col),
            floor: body.floor !== undefined ? Number(body.floor) : undefined,
            pickSeq: body.pickSeq !== undefined ? Number(body.pickSeq) : undefined,
            status: body.status ?? 'EMPTY',
            locationType: body.locationType ?? 'STORAGE',
            locationTypeConfigId: body.locationTypeConfigId || null,
            minQty: body.minQty !== undefined ? Number(body.minQty) : 0,
            maxQty: body.maxQty !== undefined ? Number(body.maxQty) : 0,
            dedicatedCustomerId: body.dedicatedCustomerId || null,
            dedicatedProductId: body.dedicatedProductId || null,
          },
        });
        await this.opLog?.log(
          {
            entityType: 'LOCATION',
            entityId: created.id,
            action: 'CREATE',
            afterData: {
              code: created.code,
              warehouseId: created.warehouseId,
              zone: created.zone,
              row: created.row,
              col: created.col,
              floor: created.floor,
              pickSeq: created.pickSeq,
              status: created.status,
            },
            description: `新建库位 ${created.code}`,
          },
          tx,
        );
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`当前仓库下已存在相同库位编码：${body.code}`);
      }
      throw err;
    }
  }

  async update(
    id: string,
    body: Partial<{
      code: string;
      zone: string;
      row: string;
      col: number;
      floor: number;
      pickSeq: number;
      status: LocationStatus;
      locationType: 'PICK' | 'STORAGE';
      minQty: number;
      maxQty: number;
      dedicatedCustomerId: string | null;
      dedicatedProductId: string | null;
    }>,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.location.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException('库位不存在');
        assertWarehouseAccess(existing.warehouseId);
        const updated = await tx.location.update({ where: { id }, data: body });
        await this.opLog?.log(
          {
            entityType: 'LOCATION',
            entityId: id,
            action: 'UPDATE',
            beforeData: {
              code: existing.code,
              zone: existing.zone,
              row: existing.row,
              col: existing.col,
              floor: existing.floor,
              pickSeq: existing.pickSeq,
              status: existing.status,
            },
            afterData: {
              code: updated.code,
              zone: updated.zone,
              row: updated.row,
              col: updated.col,
              floor: updated.floor,
              pickSeq: updated.pickSeq,
              status: updated.status,
            },
            description: `更新库位 ${updated.code}`,
          },
          tx,
        );
        return updated;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`当前仓库下已存在相同库位编码：${body.code ?? ''}`);
      }
      throw err;
    }
  }

  async remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.location.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('库位不存在');
      assertWarehouseAccess(existing.warehouseId);
      await tx.location.delete({ where: { id } });
      await this.opLog?.log(
        {
          entityType: 'LOCATION',
          entityId: id,
          action: 'DELETE',
          beforeData: {
            code: existing.code,
            warehouseId: existing.warehouseId,
            status: existing.status,
          },
          description: `删除库位 ${existing.code}`,
        },
        tx,
      );
      return true;
    });
  }

  getImportTemplate(): { fileName: string; mimeType: string; csvText: string } {
    const csvText = buildCsvText(
      ['code', 'zone', 'row', 'col', 'floor', 'pickSeq', 'locationType', 'minQty', 'maxQty', 'status'],
      [
        { code: 'A-01-01', zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 10, locationType: 'PICK', minQty: 5, maxQty: 50, status: 'EMPTY' },
        { code: 'A-01-02', zone: 'A', row: '01', col: 2, floor: 1, pickSeq: 20, locationType: 'PICK', minQty: 5, maxQty: 50, status: 'EMPTY' },
        { code: 'B-01-01', zone: 'B', row: '01', col: 1, floor: 1, pickSeq: 100, locationType: 'STORAGE', minQty: 0, maxQty: 0, status: 'EMPTY' },
      ],
    );
    return { fileName: 'locations-import-template.csv', mimeType: 'text/csv; charset=utf-8', csvText };
  }

  async bulkImport(dto: BulkImportLocationsDto) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    if (!warehouseId) {
      throw new BadRequestException('请选择目标仓库（warehouseId 不能为空）');
    }
    const warehouse = await this.prisma.warehouse.findUnique({
      where: { id: warehouseId },
      select: { id: true, code: true, name: true },
    });
    if (!warehouse) {
      throw new NotFoundException('目标仓库不存在');
    }

    const dryRun = Boolean(dto.dryRun);
    const mode = dto.mode ?? 'UPSERT';

    interface RawInputRow {
      rowNo: number;
      code: string;
      zone?: string;
      row?: string;
      col?: string | number;
      floor?: string | number;
      pickSeq?: string | number;
      locationType?: string;
      minQty?: string | number;
      maxQty?: string | number;
      status?: string;
    }

    const rawRows: RawInputRow[] = [];
    if (dto.csvText && dto.csvText.trim()) {
      const parsed = parseCsvTable(dto.csvText);
      for (const r of parsed.rows) {
        rawRows.push({
          rowNo: r.rowNo,
          code: pickCsvCell(r.raw, ['code', 'locationCode', 'binCode', '库位编码', '库位']),
          zone: pickCsvCell(r.raw, ['zone', '区', '库区']),
          row: pickCsvCell(r.raw, ['row', '排', '巷道']),
          col: pickCsvCell(r.raw, ['col', '列']),
          floor: pickCsvCell(r.raw, ['floor', '层']),
          pickSeq: pickCsvCell(r.raw, ['pickSeq', 'pick_seq', '拣货顺序']),
          locationType: pickCsvCell(r.raw, ['locationType', 'location_type', 'type', '库位类型']),
          minQty: pickCsvCell(r.raw, ['minQty', 'min_qty', '最低库存']),
          maxQty: pickCsvCell(r.raw, ['maxQty', 'max_qty', '最高库存']),
          status: pickCsvCell(r.raw, ['status', '状态']),
        });
      }
    } else if (Array.isArray(dto.rows) && dto.rows.length > 0) {
      dto.rows.forEach((r, idx) => {
        rawRows.push({
          rowNo: idx + 2,
          code: String(r.code ?? ''),
          zone: r.zone,
          row: r.row,
          col: r.col,
          floor: r.floor,
          pickSeq: r.pickSeq,
          locationType: r.locationType,
          minQty: r.minQty,
          maxQty: r.maxQty,
          status: r.status,
        });
      });
    }

    if (rawRows.length === 0) {
      throw new BadRequestException('导入内容为空，请上传或粘贴包含数据行的 CSV');
    }
    if (rawRows.length > 5000) {
      throw new BadRequestException('单次最多导入 5,000 个库位，请分批上传');
    }

    const existingRows = await this.prisma.location.findMany({
      where: { warehouseId },
      select: { id: true, code: true, status: true, minQty: true, maxQty: true },
    });
    const existingByCode = new Map(existingRows.map((l) => [l.code.toUpperCase(), l]));

    interface ValidatedLoc {
      rowNo: number;
      code: string;
      zone: string | null;
      hasZone: boolean;
      row: string | null;
      hasRow: boolean;
      col: number | null;
      hasCol: boolean;
      floor: number | null;
      hasFloor: boolean;
      pickSeq: number | null;
      hasPickSeq: boolean;
      locationType: 'PICK' | 'STORAGE';
      hasLocationType: boolean;
      minQty: number;
      hasMinQty: boolean;
      maxQty: number;
      hasMaxQty: boolean;
      status: 'EMPTY' | 'DISABLED';
      hasStatus: boolean;
      existingId: string | null;
      existingStatus: LocationStatus | null;
    }

    const valid: ValidatedLoc[] = [];
    const errors: Array<{ rowNo: number; code: string; message: string }> = [];
    const errorCsvRows: Array<Record<string, unknown>> = [];
    const seenCodes = new Set<string>();

    const parseOptInt = (v: unknown, label: string, minVal: number, maxVal: number): { val: number | null; err?: string } => {
      if (v === undefined || v === null || String(v).trim() === '') return { val: null };
      const n = Number(v);
      if (!Number.isInteger(n) || n < minVal || n > maxVal) {
        return { val: null, err: `${label} 须为 ${minVal}–${maxVal} 的整数` };
      }
      return { val: n };
    };

    for (let idx = 0; idx < rawRows.length; idx++) {
      const r = rawRows[idx];
      const rowErrs: string[] = [];
      const code = String(r.code ?? '').trim().toUpperCase();
      if (!code) {
        rowErrs.push('库位编码 code 不能为空');
      } else if (code.length > 64 || !/^[A-Za-z0-9._-]+$/.test(code)) {
        rowErrs.push('库位编码仅支持字母、数字、点(.)、下划线(_)与短横线(-)，且 ≤ 64 字符');
      } else if (seenCodes.has(code)) {
        rowErrs.push(`同批次 CSV 中存在重复库位编码 ${code}`);
      }

      const existing = code ? existingByCode.get(code) ?? null : null;
      if (existing && mode === 'CREATE_ONLY') {
        rowErrs.push(`库位 ${code} 在目标仓库中已存在（CREATE_ONLY 模式拒绝覆盖）`);
      }

      const colP = parseOptInt(r.col, 'col', 0, 99999);
      if (colP.err) rowErrs.push(colP.err);
      const floorP = parseOptInt(r.floor, 'floor', 1, 99);
      if (floorP.err) rowErrs.push(floorP.err);
      const pickSeqP = parseOptInt(r.pickSeq, 'pickSeq', 0, 999999);
      if (pickSeqP.err) rowErrs.push(pickSeqP.err);
      const minQtyP = parseOptInt(r.minQty, 'minQty', 0, 10_000_000);
      if (minQtyP.err) rowErrs.push(minQtyP.err);
      const maxQtyP = parseOptInt(r.maxQty, 'maxQty', 0, 10_000_000);
      if (maxQtyP.err) rowErrs.push(maxQtyP.err);

      const minQty = minQtyP.val ?? 0;
      const maxQty = maxQtyP.val ?? 0;
      const effectiveMinQty = minQtyP.val ?? (existing?.minQty ?? 0);
      const effectiveMaxQty = maxQtyP.val ?? (existing?.maxQty ?? 0);
      if (effectiveMaxQty > 0 && effectiveMaxQty < effectiveMinQty) {
        rowErrs.push(`maxQty (${effectiveMaxQty}) 不能小于 minQty (${effectiveMinQty})`);
      }

      const rawType = String(r.locationType ?? '').trim().toUpperCase();
      let locationType: 'PICK' | 'STORAGE' = 'STORAGE';
      if (rawType) {
        if (rawType === 'PICK' || rawType === 'STORAGE') locationType = rawType;
        else rowErrs.push(`locationType 无效（${rawType}），仅支持 PICK / STORAGE`);
      }

      const rawStatus = String(r.status ?? '').trim().toUpperCase();
      let status: 'EMPTY' | 'DISABLED' = 'EMPTY';
      if (rawStatus) {
        if (rawStatus === 'EMPTY' || rawStatus === 'DISABLED') status = rawStatus;
        else rowErrs.push(`status 无效（${rawStatus}），批量导入仅支持 EMPTY / DISABLED`);
      }

      if (rowErrs.length > 0) {
        const msg = rowErrs.join('；');
        errors.push({ rowNo: r.rowNo, code, message: msg });
        errorCsvRows.push({
          rowNo: r.rowNo,
          code,
          zone: r.zone ?? '',
          row: r.row ?? '',
          col: r.col ?? '',
          floor: r.floor ?? '',
          pickSeq: r.pickSeq ?? '',
          locationType: r.locationType ?? '',
          minQty: r.minQty ?? '',
          maxQty: r.maxQty ?? '',
          status: r.status ?? '',
          error: msg,
        });
        continue;
      }

      seenCodes.add(code);
      const zoneTrimmed = String(r.zone ?? '').trim();
      const rowTrimmed = String(r.row ?? '').trim();
      const inferredZone = zoneTrimmed || (code.includes('-') ? code.split('-')[0].slice(0, 16) : null);
      valid.push({
        rowNo: r.rowNo,
        code,
        zone: inferredZone,
        hasZone: Boolean(zoneTrimmed),
        row: rowTrimmed || null,
        hasRow: Boolean(rowTrimmed),
        col: colP.val,
        hasCol: colP.val !== null,
        floor: floorP.val,
        hasFloor: floorP.val !== null,
        pickSeq: pickSeqP.val ?? (idx + 1) * 10,
        hasPickSeq: pickSeqP.val !== null,
        locationType,
        hasLocationType: Boolean(rawType),
        minQty,
        hasMinQty: minQtyP.val !== null,
        maxQty,
        hasMaxQty: maxQtyP.val !== null,
        status,
        hasStatus: Boolean(rawStatus),
        existingId: existing?.id ?? null,
        existingStatus: existing?.status ?? null,
      });
    }

    const errorCsv =
      errorCsvRows.length > 0
        ? buildCsvText(
            ['rowNo', 'code', 'zone', 'row', 'col', 'floor', 'pickSeq', 'locationType', 'minQty', 'maxQty', 'status', 'error'],
            errorCsvRows,
          )
        : null;

    const toCreate = valid.filter((v) => !v.existingId);
    const toUpdate = valid.filter((v) => Boolean(v.existingId));

    if (dryRun) {
      return {
        dryRun: true,
        committed: false,
        warehouseCode: warehouse.code,
        totalRows: rawRows.length,
        validCount: valid.length,
        errorCount: errors.length,
        created: toCreate.length,
        updated: toUpdate.length,
        errors,
        errorCsv,
      };
    }

    if (errors.length > 0) {
      throw new BadRequestException({
        message: `库位校验失败：共 ${errors.length} 行存在错误，请下载错误明细修正后重新导入`,
        dryRun: false,
        committed: false,
        totalRows: rawRows.length,
        validCount: valid.length,
        errorCount: errors.length,
        errors,
        errorCsv,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      if (toCreate.length > 0) {
        await tx.location.createMany({
          data: toCreate.map((v) => ({
            warehouseId,
            code: v.code,
            zone: v.zone,
            row: v.row,
            col: v.col,
            floor: v.floor,
            pickSeq: v.pickSeq,
            locationType: v.locationType,
            minQty: v.minQty,
            maxQty: v.maxQty,
            status: v.status,
          })),
        });
      }

      for (const v of toUpdate) {
        // Conditional merge: only overwrite columns actually supplied in the CSV/JSON row,
        // and never overwrite OCCUPIED/RESERVED status back to EMPTY/DISABLED.
        const updateData: Record<string, unknown> = {};
        if (v.hasZone) updateData.zone = v.zone;
        if (v.hasRow) updateData.row = v.row;
        if (v.hasCol) updateData.col = v.col;
        if (v.hasFloor) updateData.floor = v.floor;
        if (v.hasPickSeq) updateData.pickSeq = v.pickSeq;
        if (v.hasLocationType) updateData.locationType = v.locationType;
        if (v.hasMinQty) updateData.minQty = v.minQty;
        if (v.hasMaxQty) updateData.maxQty = v.maxQty;
        if (
          v.hasStatus &&
          v.existingStatus !== 'OCCUPIED' &&
          v.existingStatus !== 'RESERVED'
        ) {
          updateData.status = v.status;
        }
        if (Object.keys(updateData).length === 0) continue;
        await tx.location.update({
          where: { id: v.existingId! },
          data: updateData,
        });
      }

      await this.opLog?.log(
        {
          entityType: 'LOCATION',
          entityId: warehouseId,
          action: 'BULK_IMPORT',
          afterData: {
            warehouseCode: warehouse.code,
            mode,
            created: toCreate.length,
            updated: toUpdate.length,
          },
          description: `批量导入库位（仓库 ${warehouse.code}）：新增 ${toCreate.length}，更新 ${toUpdate.length}`,
        },
        tx,
      );
    });

    return {
      dryRun: false,
      committed: true,
      warehouseCode: warehouse.code,
      totalRows: rawRows.length,
      validCount: valid.length,
      errorCount: 0,
      created: toCreate.length,
      updated: toUpdate.length,
      errors: [],
      errorCsv: null,
    };
  }
}
