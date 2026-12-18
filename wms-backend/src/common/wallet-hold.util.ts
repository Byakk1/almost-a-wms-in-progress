import type { OperationLogService } from './operation-log.service';

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Atomically release a pre-ship wallet hold on an outbound order inside an open Prisma transaction.
 * Idempotent: if `estimatedFreezeAmount <= 0` or `freezeReleasedAt` is already set, returns 0.
 */
export async function releaseOrderFundsHoldInTx(
  tx: any,
  opLog: OperationLogService | undefined,
  params: {
    orderId: string;
    orderNo: string;
    customerId?: string | null;
    reason: string;
    operatorId?: string;
  },
): Promise<number> {
  if (!tx?.outboundOrder?.findUnique || !tx?.customer?.findUnique) return 0;

  const ord = await tx.outboundOrder.findUnique({
    where: { id: params.orderId },
    select: {
      id: true,
      customerId: true,
      estimatedFreezeAmount: true,
      freezeCurrency: true,
      freezeReleasedAt: true,
    },
  });
  const frozenAmt = round2(Number(ord?.estimatedFreezeAmount ?? 0));
  if (!ord || frozenAmt <= 0 || ord.freezeReleasedAt) return 0;

  const claimed = await tx.outboundOrder.updateMany({
    where: {
      id: params.orderId,
      freezeReleasedAt: null,
      estimatedFreezeAmount: { gt: 0 },
    },
    data: {
      freezeReleasedAt: new Date(),
      estimatedFreezeAmount: 0,
    },
  });
  if ((claimed?.count ?? 0) === 0) return 0;

  const custId = params.customerId ?? ord.customerId;
  if (custId) {
    // Acquire row-level lock on Customer matching OutboundOrdersService.allocate()
    // so concurrent allocate() / release() calls cannot overwrite frozenBalance (lost update).
    if (typeof tx.$executeRaw === 'function') {
      await tx.$executeRaw`SELECT id FROM "Customer" WHERE id = ${custId} FOR UPDATE`;
    }
    const cust = await tx.customer.findUnique({
      where: { id: custId },
      select: { frozenBalance: true },
    });
    const curFrozen = round2(Number(cust?.frozenBalance ?? 0));
    const nextFrozen = round2(Math.max(0, curFrozen - frozenAmt));
    await tx.customer.update({
      where: { id: custId },
      data: { frozenBalance: nextFrozen },
    });
  }

  await opLog?.log(
    {
      entityType: 'OUTBOUND_ORDER',
      entityId: params.orderId,
      action: 'RELEASE_FUNDS_HOLD',
      beforeData: { estimatedFreezeAmount: frozenAmt },
      afterData: { estimatedFreezeAmount: 0, releasedAmount: frozenAmt, currency: ord.freezeCurrency ?? null },
      description: `释放出库单 ${params.orderNo} 资金预冻结 ${frozenAmt} ${ord.freezeCurrency ?? ''}（${params.reason}）`,
      operatorId: params.operatorId,
    },
    tx,
  );

  return frozenAmt;
}
