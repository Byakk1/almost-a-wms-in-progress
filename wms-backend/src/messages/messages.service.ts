import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { CreateMessageThreadDto, PostTeamMessageDto } from './dto/messages.dto';
import type { Actor } from '../users/users.service';

@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  private buildScopeWhere(warehouseIdParam?: string): Record<string, unknown> | null {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return null;
    if (scope) {
      return { OR: [{ warehouseId: scope }, { warehouseId: null }] };
    }
    if (warehouseIdParam?.trim()) {
      return { OR: [{ warehouseId: warehouseIdParam.trim() }, { warehouseId: null }] };
    }
    return {};
  }

  private async resolveSenderName(actor?: Actor): Promise<string> {
    if (!actor?.sub) return actor?.email ?? 'System';
    const user = await this.prisma.user.findUnique({
      where: { id: actor.sub },
      select: { name: true, email: true },
    });
    return user?.name || user?.email || actor.email || 'Staff';
  }

  private async computeUnreadByThread(
    threadIds: string[],
    userId?: string,
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (!userId || threadIds.length === 0) return counts;

    const [reads, msgs] = await Promise.all([
      this.prisma.messageThreadRead.findMany({
        where: { threadId: { in: threadIds }, userId },
        select: { threadId: true, lastReadAt: true },
      }),
      this.prisma.teamMessage.findMany({
        where: {
          threadId: { in: threadIds },
          NOT: { senderId: userId },
        },
        select: { threadId: true, createdAt: true },
      }),
    ]);

    const readMap = new Map<string, Date>();
    for (const r of reads) readMap.set(r.threadId, r.lastReadAt);

    for (const m of msgs) {
      const lastRead = readMap.get(m.threadId);
      if (!lastRead || m.createdAt > lastRead) {
        counts.set(m.threadId, (counts.get(m.threadId) ?? 0) + 1);
      }
    }
    return counts;
  }

  async listThreads(
    query: { category?: string; q?: string; warehouseId?: string },
    actor?: Actor,
  ) {
    const scopeWhere = this.buildScopeWhere(query.warehouseId);
    if (scopeWhere === null) return [];

    const andClauses: Record<string, unknown>[] = [];
    if (Object.keys(scopeWhere).length > 0) andClauses.push(scopeWhere);
    if (query.category?.trim() && query.category.trim().toUpperCase() !== 'ALL') {
      andClauses.push({ category: query.category.trim().toUpperCase() });
    }
    const q = query.q?.trim();
    if (q) {
      andClauses.push({
        OR: [
          { title: { contains: q, mode: 'insensitive' } },
          { refNo: { contains: q, mode: 'insensitive' } },
          { lastMessagePreview: { contains: q, mode: 'insensitive' } },
        ],
      });
    }

    const threads = await this.prisma.messageThread.findMany({
      where: andClauses.length ? { AND: andClauses } : {},
      orderBy: [{ lastMessageAt: 'desc' }, { createdAt: 'desc' }],
      take: 100,
      include: {
        warehouse: { select: { id: true, code: true, name: true } },
        _count: { select: { messages: true } },
      },
    });

    const unreadMap = await this.computeUnreadByThread(
      threads.map((t) => t.id),
      actor?.sub,
    );

    return threads.map((t) => ({
      id: t.id,
      warehouseId: t.warehouseId,
      warehouse: t.warehouse,
      title: t.title,
      category: t.category,
      refType: t.refType,
      refNo: t.refNo,
      lastMessageAt: t.lastMessageAt,
      lastMessagePreview: t.lastMessagePreview,
      messageCount: t._count.messages,
      unreadCount: unreadMap.get(t.id) ?? 0,
      createdAt: t.createdAt,
    }));
  }

  async getUnreadCount(actor?: Actor) {
    const scopeWhere = this.buildScopeWhere();
    if (scopeWhere === null || !actor?.sub) {
      return { unreadThreadCount: 0, unreadMessageCount: 0 };
    }

    const threads = await this.prisma.messageThread.findMany({
      where: scopeWhere,
      select: { id: true },
      take: 500,
    });
    const unreadMap = await this.computeUnreadByThread(
      threads.map((t) => t.id),
      actor.sub,
    );

    let unreadThreadCount = 0;
    let unreadMessageCount = 0;
    for (const cnt of unreadMap.values()) {
      if (cnt > 0) {
        unreadThreadCount += 1;
        unreadMessageCount += cnt;
      }
    }
    return { unreadThreadCount, unreadMessageCount };
  }

  async createThread(dto: CreateMessageThreadDto, actor?: Actor) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId) ?? null;
    const senderName = await this.resolveSenderName(actor);
    const initialText = dto.initialMessage?.trim() || null;
    const now = new Date();

    const created = await this.prisma.$transaction(async (tx) => {
      const thread = await tx.messageThread.create({
        data: {
          warehouseId,
          title: dto.title.trim(),
          category: dto.category ?? 'TEAMS',
          refType: dto.refType?.trim() || null,
          refNo: dto.refNo?.trim() || null,
          createdById: actor?.sub ?? null,
          lastMessageAt: now,
          lastMessagePreview: initialText ? initialText.slice(0, 160) : null,
        },
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
        },
      });

      const messages: Array<{
        id: string;
        threadId: string;
        senderId: string | null;
        senderName: string;
        content: string;
        createdAt: Date;
      }> = [];
      if (initialText) {
        const msg = await tx.teamMessage.create({
          data: {
            threadId: thread.id,
            senderId: actor?.sub ?? null,
            senderName,
            content: initialText,
            createdAt: now,
          },
        });
        messages.push(msg);
      }

      if (actor?.sub) {
        await tx.messageThreadRead.upsert({
          where: { threadId_userId: { threadId: thread.id, userId: actor.sub } },
          create: { threadId: thread.id, userId: actor.sub, lastReadAt: now },
          update: { lastReadAt: now },
        });
      }

      await this.opLog.log(
        {
          entityType: 'MESSAGE_THREAD',
          entityId: thread.id,
          action: 'CREATE',
          afterData: { title: thread.title, category: thread.category, refNo: thread.refNo },
          description: `创建团队会话「${thread.title}」`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { ...thread, messages, unreadCount: 0 };
    });

    return created;
  }

  async getThread(id: string, actor?: Actor) {
    const thread = await this.prisma.messageThread.findUnique({
      where: { id },
      include: {
        warehouse: { select: { id: true, code: true, name: true } },
        messages: {
          orderBy: { createdAt: 'asc' },
          take: 500,
        },
      },
    });
    if (!thread) throw new NotFoundException('会话不存在');
    if (thread.warehouseId) assertWarehouseAccess(thread.warehouseId);

    const unreadMap = await this.computeUnreadByThread([thread.id], actor?.sub);
    return {
      ...thread,
      unreadCount: unreadMap.get(thread.id) ?? 0,
    };
  }

  async postMessage(threadId: string, dto: PostTeamMessageDto, actor?: Actor) {
    const thread = await this.prisma.messageThread.findUnique({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('会话不存在');
    if (thread.warehouseId) assertWarehouseAccess(thread.warehouseId);

    const content = dto.content.trim();
    const senderName = await this.resolveSenderName(actor);
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const msg = await tx.teamMessage.create({
        data: {
          threadId,
          senderId: actor?.sub ?? null,
          senderName,
          content,
          createdAt: now,
        },
      });

      await tx.messageThread.update({
        where: { id: threadId },
        data: {
          lastMessageAt: now,
          lastMessagePreview: content.slice(0, 160),
        },
      });

      if (actor?.sub) {
        await tx.messageThreadRead.upsert({
          where: { threadId_userId: { threadId, userId: actor.sub } },
          create: { threadId, userId: actor.sub, lastReadAt: now },
          update: { lastReadAt: now },
        });
      }

      return msg;
    });
  }

  async markRead(threadId: string, actor?: Actor) {
    const thread = await this.prisma.messageThread.findUnique({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('会话不存在');
    if (thread.warehouseId) assertWarehouseAccess(thread.warehouseId);

    const now = new Date();
    if (actor?.sub) {
      await this.prisma.messageThreadRead.upsert({
        where: { threadId_userId: { threadId, userId: actor.sub } },
        create: { threadId, userId: actor.sub, lastReadAt: now },
        update: { lastReadAt: now },
      });
    }
    return { threadId, readAt: now };
  }
}
