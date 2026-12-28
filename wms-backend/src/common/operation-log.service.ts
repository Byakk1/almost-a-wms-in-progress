import { createHash, createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { currentActor, resolveOperator } from './actor-context';
import { NO_WAREHOUSE_SENTINEL, scopedWarehouseId } from './warehouse-scope';

export interface CreateOperationLogDto {
  entityType: string;
  entityId: string;
  action: string;
  beforeData?: any;
  afterData?: any;
  description?: string;
  operatorId?: string;
  operatorName?: string;
  warehouseId?: string | null;
  ip?: string;
  userAgent?: string;
}

export interface OperationLogHashFields {
  prevHash: string;
  entityType: string;
  entityId: string;
  action: string;
  beforeData: string | null;
  afterData: string | null;
  description: string | null;
  operatorId: string | null;
  createdAtIso: string;
}

/**
 * Canonical injective SHA-256 hash of an OperationLog entry.
 * Uses JSON array encoding rather than pipe-delimited concatenation so field
 * values containing `|` or distinguishing `null` vs `""` can never collide.
 */
export function computeOperationLogHash(fields: OperationLogHashFields): string {
  const payload = JSON.stringify([
    fields.prevHash,
    fields.entityType,
    fields.entityId,
    fields.action,
    fields.beforeData,
    fields.afterData,
    fields.description,
    fields.operatorId,
    fields.createdAtIso,
  ]);
  const hmacKey = process.env.AUDIT_HMAC_KEY?.trim();
  if (hmacKey && hmacKey.length >= 16) {
    return `hmac:${createHmac('sha256', hmacKey).update(payload).digest('hex')}`;
  }
  return createHash('sha256').update(payload).digest('hex');
}

function computeOperationLogHashUnkeyedV2(fields: OperationLogHashFields): string {
  const payload = JSON.stringify([
    fields.prevHash,
    fields.entityType,
    fields.entityId,
    fields.action,
    fields.beforeData,
    fields.afterData,
    fields.description,
    fields.operatorId,
    fields.createdAtIso,
  ]);
  return createHash('sha256').update(payload).digest('hex');
}

/** Legacy v1 pipe-joined hash retained solely so verifyHashChain validates pre-existing rows. */
export function computeOperationLogHashLegacyV1(fields: OperationLogHashFields): string {
  const payload = [
    fields.prevHash,
    fields.entityType,
    fields.entityId,
    fields.action,
    fields.beforeData ?? '',
    fields.afterData ?? '',
    fields.description ?? '',
    fields.operatorId ?? '',
    fields.createdAtIso,
  ].join('|');
  return createHash('sha256').update(payload).digest('hex');
}

@Injectable()
export class OperationLogService {
  constructor(private prisma: PrismaService) {}

  /**
   * Log a business operation. Automatically serializes before/after data to JSON
   * and seals the row with a tamper-evident SHA-256 hash linking to the prior
   * hashed OperationLog entry (deadlock-free DAG chain).
   */
  async log(dto: CreateOperationLogDto, tx?: any) {
    const db = tx || this.prisma;
    const actor = currentActor();
    const { operatorId, operatorName } = resolveOperator(dto);
    const warehouseId = dto.warehouseId !== undefined ? dto.warehouseId : (actor?.warehouseId ?? null);
    const ip = dto.ip ?? actor?.ip ?? undefined;
    const userAgent = dto.userAgent ?? actor?.userAgent ?? undefined;
    const beforeData = dto.beforeData ? JSON.stringify(dto.beforeData) : null;
    const afterData = dto.afterData ? JSON.stringify(dto.afterData) : null;
    const description = dto.description ?? null;
    const createdAt = new Date();

    const latest = await db.operationLog.findFirst({
      where: { entryHash: { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { entryHash: true },
    });
    const prevHash = latest?.entryHash ?? 'GENESIS';
    const entryHash = computeOperationLogHash({
      prevHash,
      entityType: dto.entityType,
      entityId: dto.entityId,
      action: dto.action,
      beforeData,
      afterData,
      description,
      operatorId: operatorId ?? null,
      createdAtIso: createdAt.toISOString(),
    });

    return db.operationLog.create({
      data: {
        entityType: dto.entityType,
        entityId: dto.entityId,
        action: dto.action,
        beforeData,
        afterData,
        description,
        operatorId,
        operatorName,
        warehouseId,
        ip,
        userAgent,
        prevHash,
        entryHash,
        createdAt,
      },
    });
  }

  /**
   * P2-08 / PRD-401: Verify tamper-evident hash integrity across the newest hashed OperationLog rows
   * so active tail entries are always audited even after >20,000 logs accumulate.
   * Detects both in-place edits (entryHash mismatch) and deletions of referenced ancestors.
   */
  async verifyHashChain(limit = 5000) {
    const cap = Math.min(20000, Math.max(1, Math.trunc(limit) || 5000));
    const [legacyUnhashed, rawRows] = await Promise.all([
      this.prisma.operationLog.count({ where: { entryHash: null } }),
      this.prisma.operationLog.findMany({
        where: { entryHash: { not: null } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: cap,
        select: {
          id: true,
          entityType: true,
          entityId: true,
          action: true,
          beforeData: true,
          afterData: true,
          description: true,
          operatorId: true,
          prevHash: true,
          entryHash: true,
          createdAt: true,
        },
      }),
    ]);
    const rows = rawRows.reverse();

    const knownHashes = new Set<string>(rows.map((r) => r.entryHash!));
    const brokenRows: string[] = [];
    const missingLinks: string[] = [];
    const externalRefsToCheck: Array<{ id: string; prevHash: string }> = [];

    const hmacKeyConfigured = Boolean(
      process.env.AUDIT_HMAC_KEY?.trim() && process.env.AUDIT_HMAC_KEY.trim().length >= 16,
    );
    let hmacChainActive = false;

    for (const r of rows) {
      const hashFields: OperationLogHashFields = {
        prevHash: r.prevHash ?? 'GENESIS',
        entityType: r.entityType,
        entityId: r.entityId,
        action: r.action,
        beforeData: r.beforeData,
        afterData: r.afterData,
        description: r.description,
        operatorId: r.operatorId,
        createdAtIso: r.createdAt.toISOString(),
      };
      const expectedCurrent = computeOperationLogHash(hashFields);
      const expectedUnkeyedV2 = computeOperationLogHashUnkeyedV2(hashFields);
      const expectedV1 = computeOperationLogHashLegacyV1(hashFields);

      if (r.entryHash?.startsWith('hmac:')) {
        hmacChainActive = true;
      }

      // PRD-401 [P2-1]: Once AUDIT_HMAC_KEY is configured and HMAC signing has started
      // in chronological order, forbid silent downgrade back to unkeyed SHA-256.
      const isRowValid =
        hmacKeyConfigured && hmacChainActive
          ? expectedCurrent === r.entryHash
          : expectedCurrent === r.entryHash ||
            expectedUnkeyedV2 === r.entryHash ||
            expectedV1 === r.entryHash;
      if (!isRowValid) {
        brokenRows.push(r.id);
      }
      if (!r.prevHash) {
        // Forged or corrupted hashed row missing prevHash link must never silently pass.
        missingLinks.push(r.id);
      } else if (r.prevHash !== 'GENESIS' && !knownHashes.has(r.prevHash)) {
        externalRefsToCheck.push({ id: r.id, prevHash: r.prevHash });
      }
    }

    // Batch check all ancestors outside the slice window in ONE query (eliminates N+1).
    if (externalRefsToCheck.length > 0) {
      const uniquePrevHashes = [...new Set(externalRefsToCheck.map((x) => x.prevHash))];
      const existing = await this.prisma.operationLog.findMany({
        where: { entryHash: { in: uniquePrevHashes } },
        select: { entryHash: true },
      });
      const existingSet = new Set(existing.map((e) => e.entryHash));
      for (const ref of externalRefsToCheck) {
        if (!existingSet.has(ref.prevHash)) missingLinks.push(ref.id);
      }
    }

    return {
      valid: brokenRows.length === 0 && missingLinks.length === 0,
      checkedHashedRows: rows.length,
      legacyUnhashedRows: legacyUnhashed,
      brokenCount: brokenRows.length,
      missingLinkCount: missingLinks.length,
      brokenRows: brokenRows.slice(0, 20),
      missingLinks: missingLinks.slice(0, 20),
    };
  }

  /**
   * Query operation logs for a specific entity (e.g. a receiving order).
   */
  async listByEntity(entityType: string, entityId: string) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) return [];
    const where: Record<string, unknown> = { entityType, entityId };
    if (wh) where.warehouseId = wh;
    const rows = await this.prisma.operationLog.findMany({
      where,
      orderBy: { createdAt: 'asc' },
    });

    return rows.map((r) => ({
      ...r,
      beforeData: r.beforeData ? JSON.parse(r.beforeData) : null,
      afterData: r.afterData ? JSON.parse(r.afterData) : null,
    }));
  }

  /**
   * Query recent operations by an operator (for KPI / performance).
   */
  async listByOperator(operatorId: string, page = 1, pageSize = 50) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }
    const where: Record<string, unknown> = { operatorId };
    if (wh) where.warehouseId = wh;

    const [rows, total] = await Promise.all([
      this.prisma.operationLog.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.operationLog.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        ...r,
        beforeData: r.beforeData ? JSON.parse(r.beforeData) : null,
        afterData: r.afterData ? JSON.parse(r.afterData) : null,
      })),
      pagination: { page, pageSize, total },
    };
  }

  /**
   * Query recent operations across all entities (admin audit view),
   * with optional filters on entityType, action, operatorId, or keyword.
   */
  async listRecent(
    page = 1,
    pageSize = 50,
    filters?: {
      entityType?: string;
      action?: string;
      operatorId?: string;
      keyword?: string;
    },
  ) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }
    const where: any = {};
    if (wh) {
      where.warehouseId = wh;
    }
    if (filters?.entityType?.trim()) {
      where.entityType = filters.entityType.trim();
    }
    if (filters?.action?.trim()) {
      where.action = filters.action.trim();
    }
    if (filters?.operatorId?.trim()) {
      where.operatorId = filters.operatorId.trim();
    }
    if (filters?.keyword?.trim()) {
      const kw = filters.keyword.trim();
      where.OR = [
        { description: { contains: kw, mode: 'insensitive' } },
        { operatorName: { contains: kw, mode: 'insensitive' } },
        { entityId: { contains: kw, mode: 'insensitive' } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.operationLog.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.operationLog.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        ...r,
        beforeData: r.beforeData ? JSON.parse(r.beforeData) : null,
        afterData: r.afterData ? JSON.parse(r.afterData) : null,
      })),
      pagination: { page, pageSize, total },
    };
  }
}
