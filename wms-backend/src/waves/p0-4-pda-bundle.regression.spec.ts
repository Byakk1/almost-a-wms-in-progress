import { WavesService } from './waves.service';

describe('P0-4 WavesService.getPdaBundle() — Offline PDA Wave Bundle', () => {
  it('routes steps in S_SHAPE order, assigns cart slots, builds multi-code barcodeDict, and excludes completed lines', async () => {
    const prisma: any = {
      wave: {
        findUnique: jest.fn(async () => ({
          id: 'w-1',
          waveNo: 'WV-261218-0001',
          warehouseId: 'wh-1',
          status: 'RELEASED',
          strategy: 'BATCH_SOW',
          warehouse: { id: 'wh-1', code: 'WH-TOR', name: 'Toronto Hub' },
          waveOrders: [
            {
              id: 'wo-1',
              outboundOrder: {
                id: 'ord-1',
                orderNo: 'OB-1',
                status: 'PICKING',
                items: [
                  {
                    id: 'oi-1',
                    productId: 'p-1',
                    requiredQty: 3,
                    pickedQty: 1, // 2 remaining
                    product: { id: 'p-1', sku: 'SKU-ALPHA', name: 'Alpha Item', barcode: '6901234567890', externalSkuId: 'AMZ-A1' },
                    allocations: [
                      {
                        qty: 3,
                        inventory: {
                          location: { code: 'A-02-01', zone: 'A', row: '02', col: 1, floor: 1, pickSeq: 20 },
                        },
                      },
                    ],
                  },
                  {
                    id: 'oi-done',
                    productId: 'p-done',
                    requiredQty: 2,
                    pickedQty: 2, // already picked -> must be omitted
                    product: { id: 'p-done', sku: 'SKU-DONE', name: 'Done Item', barcode: null, externalSkuId: null },
                    allocations: [
                      {
                        qty: 2,
                        inventory: {
                          location: { code: 'A-01-01', zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 1 },
                        },
                      },
                    ],
                  },
                ],
              },
            },
            {
              id: 'wo-2',
              outboundOrder: {
                id: 'ord-2',
                orderNo: 'OB-2',
                status: 'PICKING',
                items: [
                  {
                    id: 'oi-2',
                    productId: 'p-2',
                    requiredQty: 1,
                    pickedQty: 0,
                    product: { id: 'p-2', sku: 'SKU-BETA', name: 'Beta Item', barcode: '6909999999999', externalSkuId: null },
                    allocations: [
                      {
                        qty: 1,
                        inventory: {
                          location: { code: 'A-01-03', zone: 'A', row: '01', col: 3, floor: 1, pickSeq: 10 },
                        },
                      },
                    ],
                  },
                ],
              },
            },
          ],
        })),
      },
      pickCart: {
        findUnique: jest.fn(async () => ({
          id: 'cart-1',
          code: 'CART-01',
          name: '8-Slot Pick Cart',
          slotCount: 8,
          warehouseId: 'wh-1',
        })),
      },
      inventory: {
        findMany: jest.fn(async () => [
          { productId: 'p-1', location: { code: 'A-02-01' } },
          { productId: 'p-1', location: { code: 'B-01-05' } },
        ]),
      },
    };

    const svc = new WavesService(prisma, { log: jest.fn() } as any);
    const bundle = await svc.getPdaBundle('w-1', 'S_SHAPE', 'cart-1');

    expect(bundle.waveNo).toBe('WV-261218-0001');
    expect(bundle.pickCart?.code).toBe('CART-01');
    expect(bundle.orderSlots).toEqual([
      { outboundOrderId: 'ord-1', orderNo: 'OB-1', status: 'PICKING', cartSlotNo: 1, cartSlotLabel: '#1' },
      { outboundOrderId: 'ord-2', orderNo: 'OB-2', status: 'PICKING', cartSlotNo: 2, cartSlotLabel: '#2' },
    ]);

    // Done item excluded; Aisle 01 (A-01-03) comes before Aisle 02 (A-02-01)
    expect(bundle.steps).toHaveLength(2);
    expect(bundle.steps[0].locationCode).toBe('A-01-03');
    expect(bundle.steps[0].cartSlotLabel).toBe('#2');
    expect(bundle.steps[1].locationCode).toBe('A-02-01');
    expect(bundle.steps[1].cartSlotLabel).toBe('#1');
    expect(bundle.steps[1].remainingQty).toBe(2);
    expect(bundle.steps[1].alternateLocationCodes).toEqual(['B-01-05']);

    // Multi-code barcode dictionary resolves sku, barcode, and externalSkuId -> canonical SKU
    expect(bundle.barcodeDict['SKU-ALPHA'].sku).toBe('SKU-ALPHA');
    expect(bundle.barcodeDict['6901234567890'].sku).toBe('SKU-ALPHA');
    expect(bundle.barcodeDict['AMZ-A1'].sku).toBe('SKU-ALPHA');
    expect(bundle.barcodeDict['6909999999999'].sku).toBe('SKU-BETA');
    expect(bundle.totalRemainingUnits).toBe(3);
  });
});
