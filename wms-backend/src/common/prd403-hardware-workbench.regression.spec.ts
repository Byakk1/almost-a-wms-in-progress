import { BadRequestException } from '@nestjs/common';
import { OutboundPackingService } from '../outbound-orders/outbound-packing.service';

describe('PRD-403 Industrial Hardware Workbench — Server-Side Scale Anti-Cheat Regression', () => {
  it('OutboundPackingService.completePacking() rejects submitted parcel weight below locked scaleWeightKg', async () => {
    const prisma = { $transaction: jest.fn() } as any;
    const svc = new OutboundPackingService(prisma, { log: jest.fn() } as any);

    await expect(
      svc.completePacking('ord-1', {
        actualWeightKg: 0.5,
        scaleWeightKg: 1.25,
      }),
    ).rejects.toThrow(BadRequestException);

    // Multi-parcel total weight below locked scaleWeightKg also rejected
    await expect(
      svc.completePacking('ord-1', {
        packages: [{ actualWeightKg: 0.4 }, { actualWeightKg: 0.4 }],
        scaleWeightKg: 1.25,
      }),
    ).rejects.toThrow(BadRequestException);

    // Never enters DB transaction when rejected by anti-cheat guard
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('OutboundPackingService.packBySkuScan() rejects null weight bypass and under-weighing when scaleWeightKg is locked', async () => {
    const prisma = {
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ord-1',
            orderNo: 'OB-1',
            warehouseId: 'wh1',
            status: 'PICKED',
            carrier: 'UPS',
            trackingNo: null,
            customer: { name: 'C1' },
            items: [
              {
                requiredQty: 1,
                packedQty: 0,
                product: { sku: 'SKU-1', barcode: 'BC-1', name: 'Widget', weight: 0.5 },
              },
            ],
          },
        ]),
      },
      $transaction: jest.fn(),
    } as any;
    const svc = new OutboundPackingService(prisma, { log: jest.fn() } as any);

    // 1. Null weightKg bypass with scaleWeightKg locked -> rejected
    await expect(
      svc.packBySkuScan({
        skuOrBarcode: 'SKU-1',
        scaleWeightKg: 1.25,
      }),
    ).rejects.toThrow(BadRequestException);

    // 2. Manual under-weighing below scaleWeightKg -> rejected
    await expect(
      svc.packBySkuScan({
        skuOrBarcode: 'SKU-1',
        weightKg: 0.9,
        scaleWeightKg: 1.25,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
