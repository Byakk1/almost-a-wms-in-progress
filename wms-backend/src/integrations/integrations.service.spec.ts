import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { runAsActor } from '../common/actor-context';
import { IntegrationsService, isBlockedHost } from './integrations.service';

describe('IntegrationsService security (SSRF & warehouse isolation)', () => {
  const origAllowLocal = process.env.ALLOW_LOCAL_WEBHOOKS;

  beforeEach(() => {
    delete process.env.ALLOW_LOCAL_WEBHOOKS;
  });

  afterAll(() => {
    if (origAllowLocal === undefined) delete process.env.ALLOW_LOCAL_WEBHOOKS;
    else process.env.ALLOW_LOCAL_WEBHOOKS = origAllowLocal;
  });

  const makeMocks = () => {
    const prisma: any = {
      webhookSubscription: {
        findUnique: jest.fn(),
        delete: jest.fn().mockResolvedValue({}),
        create: jest.fn(),
      },
      outboxEvent: {
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new IntegrationsService(prisma, opLog);
    return { svc, prisma, opLog };
  };

  it('blocks private IPv4/IPv6, Docker service hostnames, and non-HTTP schemes', () => {
    const blocked = [
      'http://127.0.0.1:3001/hook',
      'http://localhost:8080/hook',
      'http://0.0.0.0/hook',
      'http://10.0.0.5/hook',
      'http://172.16.0.1/hook',
      'http://172.31.255.254/hook',
      'http://192.168.1.10/hook',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.0.1/hook',
      'http://[::1]:3001/hook',
      'http://[::ffff:127.0.0.1]/hook',
      'http://[::ffff:192.168.1.1]/hook',
      'http://[fc00::1]/hook',
      'http://[fe80::1]/hook',
      'http://backend:3001/api/v1/health',
      'http://postgres:5432/',
      'http://svc.internal/hook',
      'http://printer.local/hook',
      'file:///etc/passwd',
      'ftp://hooks.example.com/file',
    ];
    for (const url of blocked) {
      expect(isBlockedHost(url)).toBe(true);
    }
    expect(isBlockedHost('https://hooks.example.com/wms')).toBe(false);
    expect(isBlockedHost('https://8.8.8.8/hook')).toBe(false);
  });

  it('rejects createWebhook with private or Docker-internal URL', async () => {
    const { svc } = makeMocks();
    await expect(
      svc.createWebhook({ name: 'Internal', url: 'http://172.17.0.2:3001/hook' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      svc.createWebhook({ name: 'DockerSvc', url: 'http://backend:3001/hook' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks warehouse-scoped user from deleting another warehouse or global webhook (403)', async () => {
    const { svc, prisma } = makeMocks();
    const whAActor = { sub: 'u-wa', email: 'wa@test.local', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-a' };

    prisma.webhookSubscription.findUnique.mockResolvedValue({
      id: 'sub-b',
      name: 'WH-B Hook',
      warehouseId: 'wh-b',
    });
    await expect(
      runAsActor(whAActor, () => svc.deleteWebhook('sub-b', whAActor)),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.webhookSubscription.delete).not.toHaveBeenCalled();

    prisma.webhookSubscription.findUnique.mockResolvedValue({
      id: 'sub-global',
      name: 'Global Hook',
      warehouseId: null,
    });
    await expect(
      runAsActor(whAActor, () => svc.deleteWebhook('sub-global', whAActor)),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.webhookSubscription.delete).not.toHaveBeenCalled();
  });

  it('allows warehouse-scoped user to delete own warehouse webhook', async () => {
    const { svc, prisma } = makeMocks();
    const whAActor = { sub: 'u-wa', email: 'wa@test.local', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-a' };

    prisma.webhookSubscription.findUnique.mockResolvedValue({
      id: 'sub-a',
      name: 'WH-A Hook',
      warehouseId: 'wh-a',
    });
    const res = await runAsActor(whAActor, () => svc.deleteWebhook('sub-a', whAActor));
    expect(res).toEqual({ deleted: true, id: 'sub-a' });
    expect(prisma.webhookSubscription.delete).toHaveBeenCalledWith({ where: { id: 'sub-a' } });
  });

  it('blocks warehouse-scoped user from retrying another warehouse DLQ event (403)', async () => {
    const { svc, prisma } = makeMocks();
    const whAActor = { sub: 'u-wa', email: 'wa@test.local', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-a' };

    prisma.outboxEvent.findUnique.mockResolvedValue({
      id: 'ev-b',
      warehouseId: 'wh-b',
      status: 'DEAD_LETTER',
    });
    await expect(
      runAsActor(whAActor, () => svc.retryDeadLetter('ev-b')),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.outboxEvent.update).not.toHaveBeenCalled();
  });
});
