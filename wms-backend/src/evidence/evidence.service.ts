import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertWarehouseAccess, resolveScopedWarehouseForWrite } from '../common/warehouse-scope';
import { isUniqueViolation } from '../common/doc-no';
import { EvidenceStorageService } from './evidence-storage.service';
import {
  CommitEvidenceDto,
  type EvidenceEntityType,
  ListEvidenceQueryDto,
  MAX_EVIDENCE_SIZE_BYTES,
  PresignEvidenceDto,
} from './evidence.dto';

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

@Injectable()
export class EvidenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorageService,
    private readonly opLog: OperationLogService,
  ) {}

  /**
   * Authoritative server-side ownership lookup for an evidence target entity.
   * Prevents clients from omitting customerId (hiding evidence from portal) or spoofing
   * another tenant's customerId / another warehouse's entityId.
   */
  private async resolveEntityOwnership(
    entityType: EvidenceEntityType,
    entityId: string,
    expectedWarehouseId: string,
    suppliedCustomerId?: string | null,
  ): Promise<string | null> {
    const p = this.prisma as any;
    let found: { warehouseId: string | null; customerId: string | null } | null = null;
    let checked = false;

    switch (entityType) {
      case 'RECEIVING_DISCREPANCY':
        if (typeof p.receivingDiscrepancy?.findUnique === 'function') {
          checked = true;
          const row = await p.receivingDiscrepancy.findUnique({
            where: { id: entityId },
            select: { warehouseId: true, customerId: true },
          });
          if (row) found = { warehouseId: row.warehouseId ?? null, customerId: row.customerId ?? null };
        }
        break;
      case 'RECEIVING_EXCEPTION':
        if (typeof p.exceptionCase?.findUnique === 'function') {
          checked = true;
          const row = await p.exceptionCase.findUnique({
            where: { id: entityId },
            select: { warehouseId: true, customerId: true },
          });
          if (row) found = { warehouseId: row.warehouseId ?? null, customerId: row.customerId ?? null };
        }
        break;
      case 'RECEIVING_ORDER':
        if (typeof p.receivingOrder?.findUnique === 'function') {
          checked = true;
          const row = await p.receivingOrder.findUnique({
            where: { id: entityId },
            select: { warehouseId: true, customerId: true },
          });
          if (row) found = { warehouseId: row.warehouseId ?? null, customerId: row.customerId ?? null };
        }
        break;
      case 'RETURN_ITEM':
        if (typeof p.returnOrderItem?.findUnique === 'function') {
          checked = true;
          const row = await p.returnOrderItem.findUnique({
            where: { id: entityId },
            select: { returnOrder: { select: { warehouseId: true, customerId: true } } },
          });
          if (row?.returnOrder) {
            found = {
              warehouseId: row.returnOrder.warehouseId ?? null,
              customerId: row.returnOrder.customerId ?? null,
            };
          }
        }
        break;
      case 'VAS':
        if (typeof p.vasWorkOrder?.findUnique === 'function') {
          checked = true;
          const row = await p.vasWorkOrder.findUnique({
            where: { id: entityId },
            select: { warehouseId: true, customerId: true },
          });
          if (row) found = { warehouseId: row.warehouseId ?? null, customerId: row.customerId ?? null };
        }
        break;
      case 'UNCLAIMED':
        if (typeof p.unclaimedParcel?.findUnique === 'function') {
          checked = true;
          const row = await p.unclaimedParcel.findUnique({
            where: { id: entityId },
            select: { warehouseId: true, claimedCustomerId: true },
          });
          if (row) {
            found = {
              warehouseId: row.warehouseId ?? null,
              customerId: row.claimedCustomerId ?? null,
            };
          }
        }
        break;
      case 'PACK':
        if (typeof p.outboundOrder?.findUnique === 'function') {
          checked = true;
          const row = await p.outboundOrder.findUnique({
            where: { id: entityId },
            select: { warehouseId: true, customerId: true },
          });
          if (row) found = { warehouseId: row.warehouseId ?? null, customerId: row.customerId ?? null };
        }
        break;
    }

    const trimmedSupplied = suppliedCustomerId?.trim() || null;
    if (!checked) {
      return trimmedSupplied;
    }
    if (!found) {
      throw new NotFoundException(`留证关联单据不存在（${entityType}:${entityId}）`);
    }
    if (found.warehouseId && found.warehouseId !== expectedWarehouseId) {
      throw new BadRequestException('留证仓库与目标业务单据所属仓库不一致');
    }
    if (trimmedSupplied && found.customerId && trimmedSupplied !== found.customerId) {
      throw new BadRequestException('留证货主与目标业务单据归属货主不一致，已拦截跨货主绑定');
    }
    if (entityType === 'UNCLAIMED' && !found.customerId) {
      if (trimmedSupplied) {
        throw new BadRequestException('无主包裹尚未被认领，禁止绑定货主归属');
      }
      return null;
    }
    return found.customerId ?? trimmedSupplied;
  }

  async presign(dto: PresignEvidenceDto) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId)!;
    const entityId = dto.entityId.trim();
    await this.resolveEntityOwnership(dto.entityType, entityId, warehouseId, dto.customerId);

    const ext = MIME_TO_EXT[dto.mediaType] ?? 'bin';
    const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const safeEntityType = dto.entityType.toLowerCase();
    const safeEntityId = entityId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const objectKey = `evidence/${warehouseId}/${safeEntityType}/${datePart}/${safeEntityId}-${randomUUID()}.${ext}`;

    return this.storage.presignPut({
      objectKey,
      mediaType: dto.mediaType,
      sizeBytes: dto.sizeBytes,
      expiresInSeconds: 300,
    });
  }

  async commit(dto: CommitEvidenceDto, actor?: { sub?: string }) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId)!;
    const entityId = dto.entityId.trim();
    const objectKey = dto.objectKey.trim();
    const sha256 = dto.sha256.trim().toLowerCase();

    // Defense-in-depth: strictly enforce objectKey belongs to this warehouse + entityType namespace
    // so callers cannot hijack another warehouse's evidence or an OrderLabel key in the same bucket.
    const expectedPrefix = `evidence/${warehouseId}/${dto.entityType.toLowerCase()}/`;
    if (!objectKey.startsWith(expectedPrefix)) {
      throw new BadRequestException('非法的留证对象键前缀（objectKey 与当前仓库/业务类型不匹配）');
    }
    this.storage.resolveSafeKey(objectKey);

    // Authoritative server-side customerId resolution (auto-backfills if omitted; blocks spoofing).
    const resolvedCustomerId = await this.resolveEntityOwnership(
      dto.entityType,
      entityId,
      warehouseId,
      dto.customerId,
    );

    const head = await this.storage.headObject(objectKey);
    if (!head.exists) {
      throw new BadRequestException('对象存储中未找到已上传的文件，请重新上传后再提交');
    }
    if (head.sizeBytes <= 0 || head.sizeBytes > MAX_EVIDENCE_SIZE_BYTES) {
      throw new BadRequestException(`已上传文件大小异常（${head.sizeBytes} 字节）`);
    }
    if (head.sha256Actual && head.sha256Actual !== sha256) {
      throw new BadRequestException('文件 SHA-256 校验不一致，疑似传输损坏或被篡改');
    }

    let created;
    try {
      created = await this.prisma.evidenceFile.create({
        data: {
          warehouseId,
          customerId: resolvedCustomerId,
          entityType: dto.entityType,
          entityId,
          objectKey,
          sha256,
          mediaType: dto.mediaType,
          sizeBytes: head.sizeBytes,
          fileName: dto.fileName?.trim() || null,
          capturedBy: actor?.sub ?? null,
        },
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('该留证对象已登记，请勿重复提交');
      }
      throw err;
    }

    await this.opLog.log({
      entityType: 'EVIDENCE_FILE',
      entityId: created.id,
      action: 'COMMIT',
      afterData: {
        entityType: created.entityType,
        entityId: created.entityId,
        objectKey: created.objectKey,
        sha256: created.sha256,
        sizeBytes: created.sizeBytes,
      },
      description: `上传留证 ${created.entityType}:${created.entityId}（${created.mediaType}，${created.sizeBytes}B）`,
      operatorId: actor?.sub,
    });

    return created;
  }

  async listByEntity(query: ListEvidenceQueryDto) {
    const rows = await this.prisma.evidenceFile.findMany({
      where: {
        entityType: query.entityType,
        entityId: query.entityId.trim(),
      },
      orderBy: { capturedAt: 'desc' },
    });
    const scoped = rows.filter((r) => {
      try {
        assertWarehouseAccess(r.warehouseId);
        return true;
      } catch {
        return false;
      }
    });
    return scoped;
  }

  async getSignedUrl(id: string) {
    const row = await this.prisma.evidenceFile.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('留证文件不存在');
    assertWarehouseAccess(row.warehouseId);
    const signed = await this.storage.presignGet({
      objectKey: row.objectKey,
      expiresInSeconds: 300,
      fileName: row.fileName,
    });
    return {
      id: row.id,
      url: signed.url,
      expiresInSeconds: signed.expiresInSeconds,
      mediaType: row.mediaType,
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
      fileName: row.fileName,
    };
  }

  /** Customer portal read: strictly scoped to customerId (cross-tenant IDOR returns 404). */
  async listByEntityForCustomer(customerId: string, query: ListEvidenceQueryDto) {
    return this.prisma.evidenceFile.findMany({
      where: {
        customerId,
        entityType: query.entityType,
        entityId: query.entityId.trim(),
      },
      orderBy: { capturedAt: 'desc' },
    });
  }

  async getSignedUrlForCustomer(customerId: string, id: string) {
    const row = await this.prisma.evidenceFile.findUnique({ where: { id } });
    if (!row || row.customerId !== customerId) {
      throw new NotFoundException('留证文件不存在');
    }
    const signed = await this.storage.presignGet({
      objectKey: row.objectKey,
      expiresInSeconds: 300,
      fileName: row.fileName,
    });
    return {
      id: row.id,
      url: signed.url,
      expiresInSeconds: signed.expiresInSeconds,
      mediaType: row.mediaType,
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
      fileName: row.fileName,
    };
  }

  async handleLocalUpload(token: string, body: Buffer) {
    const payload = this.storage.verifyLocalToken(token, 'put');
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw new BadRequestException('上传内容为空');
    }
    if (body.length > MAX_EVIDENCE_SIZE_BYTES || (payload.maxBytes && body.length > payload.maxBytes + 1024)) {
      throw new BadRequestException('上传文件超出预签名大小上限');
    }
    await this.storage.putBuffer(payload.key, body, payload.mime ?? 'application/octet-stream');
    return { uploaded: true, objectKey: payload.key, sizeBytes: body.length };
  }

  async handleLocalDownload(token: string): Promise<{ buffer: Buffer; mediaType: string; fileName: string }> {
    const payload = this.storage.verifyLocalToken(token, 'get');
    const row = await this.prisma.evidenceFile.findUnique({ where: { objectKey: payload.key } });
    let buffer: Buffer;
    try {
      buffer = await this.storage.getBuffer(payload.key);
    } catch {
      throw new NotFoundException('对象文件不存在');
    }
    return {
      buffer,
      mediaType: row?.mediaType ?? 'application/octet-stream',
      fileName: row?.fileName ?? payload.key.split('/').pop() ?? 'evidence.bin',
    };
  }
}
