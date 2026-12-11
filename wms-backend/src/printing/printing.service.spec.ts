import { BadRequestException } from '@nestjs/common';
import { PrintingService } from './printing.service';

describe('PrintingService', () => {
  const makeMocks = () => {
    const prisma: any = {
      outboundOrder: { findUnique: jest.fn(), findFirst: jest.fn() },
      printLog: { count: jest.fn(), create: jest.fn() },
      shipmentManifest: { findUnique: jest.fn() },
    };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const carriers: any = { generateLabel: jest.fn() };
    const svc = new PrintingService(prisma, opLog, carriers);
    return { svc, prisma, opLog, carriers };
  };

  it('requires a reprint reason when reprintCount > 1', async () => {
    const { svc, prisma } = makeMocks();
    prisma.outboundOrder.findUnique.mockResolvedValue({
      id: 'ord-1',
      orderNo: 'OUT-1',
      warehouseId: 'wh-1',
      carrier: 'CP',
      trackingNo: 'TRK-1',
      customer: { code: 'C1', name: 'Cust 1' },
      items: [],
      labels: [],
    });
    prisma.printLog.count.mockResolvedValue(1);

    await expect(
      svc.printDocument({ docType: 'SHIPPING_LABEL', entityId: 'ord-1', format: 'ZPL' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('increments reprintCount and logs print when reason is provided', async () => {
    const { svc, prisma } = makeMocks();
    prisma.outboundOrder.findUnique.mockResolvedValue({
      id: 'ord-1',
      orderNo: 'OUT-1',
      warehouseId: 'wh-1',
      carrier: 'CP',
      trackingNo: 'TRK-1',
      customer: { code: 'C1', name: 'Cust 1' },
      items: [],
      labels: [],
    });
    prisma.printLog.count.mockResolvedValue(1);
    prisma.printLog.create.mockResolvedValue({ id: 'pl-2', reprintCount: 2, reason: 'Label torn' });

    const res = await svc.printDocument({
      docType: 'SHIPPING_LABEL',
      entityId: 'ord-1',
      format: 'ZPL',
      reason: 'Label torn',
    });

    expect(res.reprintCount).toBe(2);
    expect(res.payload).toContain('^XA');
    expect(res.payload).toContain('TRK-1');
  });

  it('renders Scan Form HTML and ZPL summary for a manifest', async () => {
    const { svc, prisma } = makeMocks();
    prisma.shipmentManifest.findUnique.mockResolvedValue({
      id: 'man-1',
      manifestNo: 'MF-261211-0001',
      warehouseId: 'wh-1',
      carrier: 'USPS',
      status: 'READY',
      orderCount: 2,
      boxCount: 2,
      totalWeightKg: 4.5,
      driverName: 'John',
      vehicleNo: 'VAN-9',
      warehouse: { code: 'USLAX1', name: 'LA Hub', address: '123 St' },
      items: [
        { orderNo: 'OUT-1', trackingNo: 'TRK-1', boxCount: 1, weightKg: 2.0 },
        { orderNo: 'OUT-2', trackingNo: 'TRK-2', boxCount: 1, weightKg: 2.5 },
      ],
    });

    const sf = await svc.getManifestScanForm('man-1');
    expect(sf.html).toContain('MF-261211-0001');
    expect(sf.html).toContain('TRK-2');
    expect(sf.zpl).toContain('^FDSCAN FORM - USPS');
  });
});
