import { ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './prisma/prisma.service';

describe('AppController', () => {
  let appController: AppController;
  let queryRaw: jest.Mock;

  beforeEach(async () => {
    queryRaw = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        { provide: PrismaService, useValue: { $queryRaw: queryRaw } },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  it('returns root greeting', () => {
    expect(appController.getHello()).toBe('Hello World!');
  });

  it('returns ok for liveness probe without querying DB', async () => {
    const res = await appController.health('live');
    expect(res.status).toBe('ok');
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('returns db=up for readiness probe when DB succeeds', async () => {
    const res = await appController.health();
    expect(res).toMatchObject({ status: 'ok', db: 'up' });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('throws 503 degraded without leaking internal error strings when DB fails', async () => {
    queryRaw.mockRejectedValueOnce(new Error('secret-host-10.0.0.1 failed'));
    try {
      await appController.health();
      fail('expected ServiceUnavailableException');
    } catch (err) {
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      const body = (err as ServiceUnavailableException).getResponse();
      expect(body).toMatchObject({ status: 'degraded', db: 'down' });
      expect(JSON.stringify(body)).not.toContain('secret-host');
    }
  });
});
