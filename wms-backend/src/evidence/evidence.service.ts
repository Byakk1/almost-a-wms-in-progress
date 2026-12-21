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
  ListEvidenceQueryDto,
  MAX_EVIDENCE_SIZE_BYTES,
  PresignEvidenceDto,
} from './evidence.dto';

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
};

@Injectable()
export class EvidenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorageService,
    private readonly opLog: OperationLogService,
  ) {}

  async presign(dto: PresignEvidenceDto) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId)!;
    const ext = MIME_TO_EXT[dto.mediaType] ?? 'bin';
    const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const safeEntityType = dto.entityType.toLowerCase();
    const safeEntityId = dto.entityId.replace(/[^a-zA-Z0-9_-]/g, '_');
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
    const sha256 = dto.sha256.trim().toLowerCase();

    const head = await this.storage.headObject(dto.objectKey);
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
          customerId: dto.customerId?.trim() || null,
          entityType: dto.entityType,
          entityId: dto.entityId.trim(),
          objectKey: dto.objectKey.trim(),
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
