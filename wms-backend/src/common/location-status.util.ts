/**
 * Release a storage/pick location back to EMPTY when no positive inventory
 * remains on it. Only transitions OCCUPIED -> EMPTY so DISABLED or RESERVED
 * locations are never accidentally re-opened.
 */
export async function releaseLocationIfEmpty(
  tx: any,
  locationId: string | null | undefined,
): Promise<boolean> {
  if (
    !locationId ||
    typeof tx?.inventory?.aggregate !== 'function' ||
    typeof tx?.location?.updateMany !== 'function'
  ) {
    return false;
  }

  const remaining = await tx.inventory.aggregate({
    where: { locationId, totalQty: { gt: 0 } },
    _sum: { totalQty: true },
  });
  const totalRemaining = Number(remaining?._sum?.totalQty ?? 0);
  if (totalRemaining > 0) {
    return false;
  }

  const updated = await tx.location.updateMany({
    where: { id: locationId, status: 'OCCUPIED' },
    data: { status: 'EMPTY' },
  });
  return (updated?.count ?? 0) > 0;
}
