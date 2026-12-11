import { LogisticsRulesService } from './logistics-rules.service';

describe('LogisticsRulesService', () => {
  it('normalizes province via DB alias, detects ODA remote prefix, and evaluates ASSIGN + BLOCK rules', async () => {
    const prisma: any = {
      country: {
        findUnique: jest.fn().mockResolvedValue({
          code: 'CA',
          postalRegex: '^[A-Za-z]\\d[A-Za-z][ -]?\\d[A-Za-z]\\d$',
        }),
      },
      geoRegionAlias: {
        findFirst: jest.fn().mockResolvedValue({ canonicalCode: 'ON' }),
      },
      odaRemoteArea: {
        findMany: jest.fn().mockResolvedValue([
          { postalPrefix: 'X0A', surchargeAmount: 22.5, currency: 'CAD' },
        ]),
      },
      logisticsRule: {
        findMany: jest.fn().mockResolvedValue([
          {
            code: 'R-BAT',
            name: 'Battery Routing',
            priority: 10,
            action: 'ASSIGN_PRODUCT',
            conditionsJson: JSON.stringify({ countryCodes: ['CA'], batteryRequired: true }),
            targetCarrier: 'UPS',
            targetServiceName: 'UPS Ground Battery',
            blockReason: null,
          },
          {
            code: 'R-HAZ-BLOCK',
            name: 'Block Hazmat to ODA',
            priority: 20,
            action: 'BLOCK',
            conditionsJson: JSON.stringify({ hazardousOnly: true, odaOnly: true }),
            targetCarrier: null,
            targetServiceName: null,
            blockReason: '偏远地区禁止发运危险品',
          },
        ]),
      },
    };
    const opLog: any = { log: jest.fn() };
    const svc = new LogisticsRulesService(prisma, opLog);

    const res = await svc.evaluate({
      country: 'Canada',
      province: 'Ontario',
      postalCode: 'X0A 0H0',
      hasBattery: true,
      isHazardous: true,
    });

    expect(res.normalizedCountry).toBe('CA');
    expect(res.normalizedProvince).toBe('ON');
    expect(res.isOdaRemote).toBe(true);
    expect(res.odaMatchedPrefix).toBe('X0A');
    expect(res.recommendedCarrier).toBe('UPS');
    expect(res.blocked).toBe(true);
    expect(res.blockReason).toBe('偏远地区禁止发运危险品');
    expect(res.addressCheckStatus).toBe('BLOCKED');
  });
});
