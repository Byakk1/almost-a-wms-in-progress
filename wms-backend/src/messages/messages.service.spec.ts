import { MessagesService } from './messages.service';

describe('MessagesService', () => {
  it('computes accurate unread thread and message counts excluding self-authored messages', async () => {
    const t1Read = new Date('2026-12-10T10:00:00.000Z');
    const prisma: any = {
      messageThread: {
        findMany: jest.fn().mockResolvedValue([{ id: 't-1' }, { id: 't-2' }]),
      },
      messageThreadRead: {
        findMany: jest.fn().mockResolvedValue([{ threadId: 't-1', lastReadAt: t1Read }]),
      },
      teamMessage: {
        findMany: jest.fn().mockResolvedValue([
          // t-1 before lastReadAt -> read
          { threadId: 't-1', createdAt: new Date('2026-12-10T09:50:00.000Z') },
          // t-1 after lastReadAt -> unread (1)
          { threadId: 't-1', createdAt: new Date('2026-12-10T10:05:00.000Z') },
          // t-2 never read -> unread (2)
          { threadId: 't-2', createdAt: new Date('2026-12-10T08:00:00.000Z') },
          { threadId: 't-2', createdAt: new Date('2026-12-10T08:15:00.000Z') },
        ]),
      },
    };
    const opLog: any = { log: jest.fn() };
    const svc = new MessagesService(prisma, opLog);

    const res = await svc.getUnreadCount({
      sub: 'user-a',
      email: 'a@test.invalid',
      role: 'SUPER_ADMIN',
      warehouseId: null,
    });

    expect(res).toEqual({ unreadThreadCount: 2, unreadMessageCount: 3 });
  });
});
