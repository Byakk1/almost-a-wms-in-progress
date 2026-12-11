import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { ANNOUNCEMENT_TRANSITIONS, assertTransition } from '../common/state-machine';
import { CreateAnnouncementDto, UpdateAnnouncementDto } from './dto/org-system.dto';

@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async listStaff(params: { status?: string; audience?: string; category?: string }) {
    return this.prisma.announcement.findMany({
      where: {
        ...(params.status ? { status: params.status } : {}),
        ...(params.audience ? { audience: params.audience } : {}),
        ...(params.category ? { category: params.category } : {}),
      },
      include: { _count: { select: { reads: true } } },
      orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    });
  }

  async feedForUser(userId: string, audienceType: 'STAFF' | 'PORTAL') {
    const now = new Date();
    const audiences = audienceType === 'PORTAL' ? ['ALL', 'PORTAL'] : ['ALL', 'STAFF'];
    const rows = await this.prisma.announcement.findMany({
      where: {
        status: 'PUBLISHED',
        audience: { in: audiences },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      include: {
        reads: { where: { userId }, select: { readAt: true } },
      },
      orderBy: [{ isPinned: 'desc' }, { publishedAt: 'desc' }],
      take: 50,
    });

    const items = rows.map((r) => ({
      id: r.id,
      title: r.title,
      content: r.content,
      category: r.category,
      audience: r.audience,
      priority: r.priority,
      isPinned: r.isPinned,
      publishedAt: r.publishedAt,
      expiresAt: r.expiresAt,
      isRead: r.reads.length > 0,
      readAt: r.reads[0]?.readAt ?? null,
    }));

    return {
      items,
      unreadCount: items.filter((i) => !i.isRead).length,
    };
  }

  async create(dto: CreateAnnouncementDto, operatorId?: string) {
    const publishNow = Boolean(dto.publishNow);
    const created = await this.prisma.announcement.create({
      data: {
        title: dto.title.trim(),
        content: dto.content.trim(),
        category: dto.category || 'SYSTEM',
        audience: dto.audience || 'ALL',
        priority: dto.priority || 'NORMAL',
        isPinned: dto.isPinned ?? false,
        status: publishNow ? 'PUBLISHED' : 'DRAFT',
        publishedAt: publishNow ? new Date() : null,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        createdBy: operatorId || null,
      },
    });
    await this.opLog.log({
      entityType: 'Announcement',
      entityId: created.id,
      action: publishNow ? 'PUBLISH' : 'CREATE',
      afterData: { title: created.title, audience: created.audience, status: created.status },
      description: `${publishNow ? '发布' : '创建'}公告「${created.title}」（受众：${created.audience}）`,
    });
    return created;
  }

  async update(id: string, dto: UpdateAnnouncementDto) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('公告不存在');
    return this.prisma.announcement.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.content !== undefined ? { content: dto.content.trim() } : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.audience !== undefined ? { audience: dto.audience } : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.isPinned !== undefined ? { isPinned: dto.isPinned } : {}),
        ...(dto.expiresAt !== undefined ? { expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null } : {}),
      },
    });
  }

  async publish(id: string) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('公告不存在');
    assertTransition(existing.status, 'PUBLISHED', ANNOUNCEMENT_TRANSITIONS, '公告');
    return this.prisma.announcement.update({
      where: { id },
      data: { status: 'PUBLISHED', publishedAt: new Date() },
    });
  }

  async archive(id: string) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('公告不存在');
    assertTransition(existing.status, 'ARCHIVED', ANNOUNCEMENT_TRANSITIONS, '公告');
    return this.prisma.announcement.update({
      where: { id },
      data: { status: 'ARCHIVED' },
    });
  }

  async markRead(id: string, userId: string) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('公告不存在');
    await this.prisma.announcementRead.upsert({
      where: { announcementId_userId: { announcementId: id, userId } },
      create: { announcementId: id, userId },
      update: { readAt: new Date() },
    });
    return { announcementId: id, read: true };
  }
}
