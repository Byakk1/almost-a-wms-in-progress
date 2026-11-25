-- CustomerBill (customerId, period) uniqueness — additive DDL.
--
-- Applied with:  npx prisma db execute --file prisma/sql/customer_bill_period_unique.sql
--
-- One bill per customer-month. BillsService.generateMonthlyBill() looks for an
-- existing bill before creating one, but that check and the insert are separate
-- statements: two concurrent calls (a double-click, two finance users) both find
-- nothing, both insert, and the customer is charged for the same month twice.
-- Only a constraint can refuse the second insert; the service turns the resulting
-- unique violation into the same 409 the check returns.
--
-- Safe to run: verified immediately beforehand that no (customerId, period) pair
-- occurs more than once (the table held 0 rows). Re-runnable.

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CustomerBill_customerId_period_key"
    ON "CustomerBill"("customerId", "period");
