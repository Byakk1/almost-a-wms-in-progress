import { evaluateAmazonCartonCompliance, FbaOrdersService } from './fba-orders.service';
import { FbaTransfersService } from './fba-transfers.service';

describe('FBA Services & Compliance Rules', () => {
  it('flags Amazon overweight (>22.7kg) and oversize (>63.5cm) cartons softly while computing charge weight', () => {
    const res = evaluateAmazonCartonCompliance({
      lengthCm: 70,
      widthCm: 40,
      heightCm: 40, // vol = 112000 / 5000 = 22.4 kg
      actualWeightKg: 24.5,
    });
    expect(res.volWeightKg).toBe(22.4);
    expect(res.chargeWeightKg).toBe(24.5);
    expect(res.isOverweight).toBe(true);
    expect(res.isOversize).toBe(true);
    expect(res.alerts).toHaveLength(2);

    const std = evaluateAmazonCartonCompliance({
      lengthCm: 50,
      widthCm: 40,
      heightCm: 30, // vol = 12 kg
      actualWeightKg: 10,
    });
    expect(std.chargeWeightKg).toBe(12);
    expect(std.isOverweight).toBe(false);
    expect(std.isOversize).toBe(false);
    expect(std.alerts).toHaveLength(0);
  });

  it('rejects illegal FbaOrder state transition (PENDING -> DISPATCHED)', async () => {
    const prisma: any = {
      fbaOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fo-1',
          orderNo: 'FBAO-1',
          warehouseId: 'wh-1',
          status: 'PENDING',
          items: [],
        }),
      },
      $transaction: jest.fn((cb: any) => cb(prisma)),
    };
    const svc = new FbaOrdersService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);
    await expect(
      svc.dispatch('fo-1', { carrier: 'UPS', trackingNo: 'TRK-1' }),
    ).rejects.toThrow();
  });

  it('rejects illegal FbaTransfer state transition (PENDING -> COMPLETED)', async () => {
    const prisma: any = {
      fbaTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ft-1',
          transferNo: 'FBAT-1',
          warehouseId: 'wh-1',
          status: 'PENDING',
        }),
      },
    };
    const svc = new FbaTransfersService(prisma, { log: jest.fn() } as any);
    await expect(svc.complete('ft-1')).rejects.toThrow();
  });
});
