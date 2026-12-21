import 'dotenv/config';

const testUrl = process.env.DATABASE_URL_TEST?.trim();
if (testUrl) {
  const parsedTest = new URL(testUrl);
  const prodUrl = process.env.DATABASE_URL?.trim();
  if (prodUrl) {
    const parsedProd = new URL(prodUrl);
    if (
      parsedTest.hostname === parsedProd.hostname &&
      parsedTest.pathname === parsedProd.pathname
    ) {
      throw new Error(
        '[TEST-DB-GUARD] DATABASE_URL_TEST points at the same host and database as DATABASE_URL; refusing to run.',
      );
    }
  }
  process.env.DATABASE_URL = testUrl;
} else if (process.env.ALLOW_SHARED_DB_E2E === '1') {
  console.warn(
    '[TEST-DB-GUARD] WARNING: DATABASE_URL_TEST not set; running against shared DB via ALLOW_SHARED_DB_E2E=1.',
  );
} else {
  throw new Error(
    '[TEST-DB-GUARD] DATABASE_URL_TEST is required for E2E scripts. Set DATABASE_URL_TEST in wms-backend/.env (or pass ALLOW_SHARED_DB_E2E=1 for temporary pre-cutover verification).',
  );
}

/**
 * S1-T3: Test-only ledger cleanup helper.
 * Opens a transaction with `SET LOCAL cherry.allow_ledger_delete = 'on'` so the
 * append-only BEFORE DELETE trigger on InventoryTransaction permits E2E test teardown
 * without weakening normal runtime or production immutability.
 */
export async function deleteInventoryTransactionsForTest(
  prisma: { $transaction: (fn: (tx: any) => Promise<any>) => Promise<any> },
  where: Record<string, unknown>,
): Promise<{ count: number }> {
  return prisma.$transaction(async (tx: any) => {
    await tx.$executeRaw`SELECT set_config('cherry.allow_ledger_delete', 'on', true)`;
    return tx.inventoryTransaction.deleteMany({ where });
  });
}
