import './_test-db-guard';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

async function main() {
  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0);
  const url = await app.getUrl();
  const base = `${url}/api/v1`;
  const prisma = app.get(PrismaService);

  let passed = 0;
  let failed = 0;
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`  PASS  ${name}`);
      passed += 1;
    } catch (e: any) {
      console.error(`  FAIL  ${name}: ${e?.message || e}`);
      failed += 1;
    }
  };

  const api = async (method: string, path: string, token?: string, body?: any) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  };

  const tag = `p4-${Date.now().toString().slice(-6)}`;
  const pwdHash = await bcrypt.hash('Phase4Pass!123', 6);

  // Seed isolated test actors, warehouse, 2 customers (A & B) and SKUs
  const wh = await prisma.warehouse.create({
    data: { code: `WH-${tag}`, name: `Phase4 WH ${tag}`, address: '100 King St, Toronto, ON M5V 2T6, Canada', timezone: 'UTC' },
  });
  const custA = await prisma.customer.create({
    data: { code: `CA-${tag}`, name: `Phase4 Customer A ${tag}`, billingCurrency: 'CAD', balance: -200, creditLimit: 0 },
  });
  const custB = await prisma.customer.create({
    data: { code: `CB-${tag}`, name: `Phase4 Customer B ${tag}`, billingCurrency: 'CAD', balance: 500, creditLimit: 0 },
  });
  const skuA = await prisma.product.create({
    data: { sku: `SKU-A-${tag}`, name: `Widget A ${tag}`, customerId: custA.id, weight: 1.2 },
  });
  const skuB = await prisma.product.create({
    data: { sku: `SKU-B-${tag}`, name: `Widget B ${tag}`, customerId: custB.id, weight: 1.0 },
  });

  const adminUser = await prisma.user.create({
    data: { email: `admin-${tag}@test.local`, name: 'P4 Admin', passwordHash: pwdHash, role: 'SUPER_ADMIN' },
  });
  const finUser = await prisma.user.create({
    data: { email: `fin-${tag}@test.local`, name: 'P4 Finance', passwordHash: pwdHash, role: 'FINANCE' },
  });
  const opUser = await prisma.user.create({
    data: { email: `op-${tag}@test.local`, name: 'P4 Operator', passwordHash: pwdHash, role: 'OPERATOR', warehouseId: wh.id },
  });
  const portalUserA = await prisma.user.create({
    data: { email: `portal-${tag}@test.local`, name: 'P4 Portal A', passwordHash: pwdHash, role: 'CUSTOMER', customerId: custA.id },
  });

  const login = async (email: string) => {
    const r = await api('POST', '/auth/login', undefined, { email, password: 'Phase4Pass!123' });
    if (r.status !== 200 && r.status !== 201) throw new Error(`Login failed for ${email}: ${r.status}`);
    return r.json.data.accessToken as string;
  };

  try {
  const adminTok = await login(adminUser.email);
  const finTok = await login(finUser.email);
  const opTok = await login(opUser.email);
  const portalTok = await login(portalUserA.email);

  // T1: Rate Card Approval Flow + Zone Scheme + Weight Template + Fuel Rate
  let activeCardId = '';
  await check('T1 RateCard Approval + Zone/Weight Templates + Fuel Surcharge', async () => {
    const zs = await api('POST', '/finance-ops/zone-schemes', finTok, {
      code: `ZS-${tag}`,
      name: `Zone Scheme ${tag}`,
      carrier: `CAR-${tag}`,
      entries: [{ origin: '', destination: 'M5V', zone: 'Z1' }],
    });
    if (zs.status !== 201) throw new Error(`ZoneScheme failed: ${zs.status}`);

    const wt = await api('POST', '/finance-ops/weight-templates', finTok, {
      code: `WT-${tag}`,
      name: `Weight Tpl ${tag}`,
      chargeUnit: 'PER_ORDER',
      entries: [
        { rangeStart: 0, rangeEnd: 5, sortOrder: 1 },
        { rangeStart: 5, rangeEnd: null, sortOrder: 2 },
      ],
    });
    if (wt.status !== 201) throw new Error(`WeightTpl failed: ${wt.status}`);

    const rc = await api('POST', '/rate-cards', finTok, {
      name: `P4 Shipping ${tag}`,
      type: 'SHIPPING',
      carrier: `CAR-${tag}`,
      currency: 'CAD',
      effectiveAt: '2026-01-01T00:00:00.000Z',
    });
    if (rc.status !== 201) throw new Error(`Create RateCard failed: ${rc.status}`);
    const cardId = rc.json.data.id;

    const az = await api('POST', `/finance-ops/zone-schemes/${zs.json.data.id}/apply/${cardId}`, finTok, {});
    if (az.status !== 201 || az.json.data.inserted !== 1) throw new Error(`Apply ZoneScheme failed: ${JSON.stringify(az.json)}`);

    const aw = await api('POST', `/finance-ops/weight-templates/${wt.json.data.id}/apply/${cardId}`, finTok, {
      zones: ['Z1'],
      defaultUnitPrice: 20,
    });
    if (aw.status !== 201 || aw.json.data.inserted !== 2) throw new Error(`Apply WeightTpl failed: ${JSON.stringify(aw.json)}`);

    // Submit -> Reject -> Return Draft -> Submit -> Approve
    const sub1 = await api('POST', `/rate-cards/${cardId}/submit-review`, finTok, { note: 'v1' });
    if (sub1.json.data.status !== 'PENDING_REVIEW') throw new Error('Expected PENDING_REVIEW');
    const rej = await api('POST', `/rate-cards/${cardId}/reject`, finTok, { reason: 'check tier 2' });
    if (rej.json.data.status !== 'REJECTED') throw new Error('Expected REJECTED');
    const retDraft = await api('POST', `/rate-cards/${cardId}/return-draft`, finTok, {});
    if (retDraft.json.data.status !== 'DRAFT') throw new Error('Expected DRAFT');
    await api('POST', `/rate-cards/${cardId}/submit-review`, finTok, { note: 'v2' });
    const appRes = await api('POST', `/rate-cards/${cardId}/approve`, finTok, { note: 'LGTM' });
    if (appRes.json.data.status !== 'ACTIVE') throw new Error('Expected ACTIVE');
    activeCardId = cardId;

    // Add Fuel Surcharge 15% for CAR-tag
    const fuel = await api('POST', '/finance-ops/fuel-rates', finTok, {
      carrier: `CAR-${tag}`,
      ratePct: 15,
      effectiveFrom: '2026-01-01T00:00:00.000Z',
    });
    if (fuel.status !== 201) throw new Error(`Create FuelRate failed: ${fuel.status}`);
  });

  // T2: Price Package + Formal Quote (with live 15% fuel) + Bill Template
  await check('T2 Price Package + Formal Quote (with 15% Fuel) + Bill Template', async () => {
    const pkg = await api('POST', '/finance-ops/price-packages', finTok, {
      code: `PKG-${tag}`,
      name: `VIP Package ${tag}`,
      defaultDiscountRatio: 0.9,
      rateCardIds: [activeCardId],
    });
    if (pkg.status !== 201) throw new Error(`Create PricePackage failed: ${pkg.status}`);

    const assign = await api('POST', `/finance-ops/price-packages/${pkg.json.data.id}/assign`, finTok, {
      customerId: custA.id,
    });
    if (assign.json.data.assigned !== 1) throw new Error(`Assign package failed: ${JSON.stringify(assign.json)}`);

    const qt = await api('POST', '/finance-ops/quotes', finTok, {
      customerId: custA.id,
      carrier: `CAR-${tag}`,
      destination: 'M5V 2T6',
      weightKg: 2,
    });
    if (qt.status !== 201) throw new Error(`Create quote failed: ${qt.status}`);
    // 20 * 0.9 = 18 base, 15% fuel = 2.70, total = 20.70
    if (Number(qt.json.data.baseAmount) !== 18 || Number(qt.json.data.fuelAmount) !== 2.7 || Number(qt.json.data.totalAmount) !== 20.7) {
      throw new Error(`Quote math mismatch: ${JSON.stringify(qt.json.data)}`);
    }

    const bt = await api('POST', '/finance-ops/bill-templates', finTok, {
      code: `BT-${tag}`,
      name: `Template ${tag}`,
      paymentTerms: 'Net 30',
    });
    if (bt.status !== 201) throw new Error(`BillTemplate failed: ${bt.status}`);
  });

  // T3: Manual Charge + Live Unbilled Preview + Monthly Bill Generation (MANUAL_RECEIVABLE)
  let billId = '';
  const period = '2026-12';
  await check('T3 ManualCharge -> Live Unbilled Preview -> Monthly Bill (MANUAL_RECEIVABLE) + Storage Query', async () => {
    const mc = await api('POST', '/finance-ops/manual-charges', finTok, {
      customerId: custA.id,
      warehouseId: wh.id,
      chargeType: 'VAS',
      description: `Rework Fee ${tag}`,
      amount: 35,
      taxable: false,
      chargeDate: '2026-12-10T12:00:00.000Z',
    });
    if (mc.status !== 201) throw new Error(`ManualCharge failed: ${mc.status}`);

    const unbilled = await api('GET', `/bills/unbilled?customerId=${custA.id}&period=${period}`, finTok);
    if (unbilled.status !== 200) throw new Error(`Unbilled preview failed: ${unbilled.status}`);
    const hasManualLine = (unbilled.json.data.lines || []).some((l: any) => l.feeType === 'MANUAL_RECEIVABLE' && Number(l.totalAmount) === 35);
    if (!hasManualLine) throw new Error(`Unbilled missing MANUAL_RECEIVABLE: ${JSON.stringify(unbilled.json.data.lines)}`);

    const gen = await api('POST', '/bills/generate', finTok, { customerId: custA.id, period });
    if (gen.status !== 201) throw new Error(`Generate bill failed: ${gen.status} ${JSON.stringify(gen.json)}`);
    billId = gen.json.data.id;
    const billedLine = (gen.json.data.items || []).some((l: any) => l.feeType === 'MANUAL_RECEIVABLE' && Number(l.totalAmount) === 35);
    if (!billedLine) throw new Error('Generated bill missing MANUAL_RECEIVABLE line');

    const st = await api('GET', `/finance-ops/storage-fees?customerId=${custA.id}&period=${period}`, finTok);
    const fl = await api('GET', `/finance-ops/fee-ledger?customerId=${custA.id}`, finTok);
    if (st.status !== 200 || fl.status !== 200 || !(fl.json.data || []).length) {
      throw new Error('Storage fees / fee ledger query failed');
    }
  });

  // T4: Unknown Currency Rejection + Partial Payment -> partially_paid + Final Multi-Currency Payment -> paid
  await check('T4 Unknown Currency 400 + Partial Settlement (partially_paid) + Multi-Currency FX Settlement (paid)', async () => {
    // Unknown currency must fail closed (400), never silently default to rate 1
    const badFx = await api('POST', '/portal/payment-notices', portalTok, {
      billId,
      remitCurrency: 'ZZZ',
      remitAmount: 10,
      referenceNo: `BADFX-${tag}`,
      settleBill: true,
    });
    if (badFx.status !== 400) throw new Error(`Expected 400 for unknown currency ZZZ, got ${badFx.status}`);

    // Partial payment of 15 CAD on a 35 CAD bill -> must mark bill partially_paid (paidAmount=15, paidAt=null)
    const pnPartial = await api('POST', '/portal/payment-notices', portalTok, {
      billId,
      remitCurrency: 'CAD',
      remitAmount: 15,
      referenceNo: `PART-${tag}`,
      settleBill: true,
    });
    if (pnPartial.status !== 201) throw new Error(`Partial PaymentNotice failed: ${pnPartial.status}`);
    const verPartial = await api('POST', `/finance-ops/payment-notices/${pnPartial.json.data.id}/verify`, finTok, {
      settleBill: true,
    });
    if (verPartial.status !== 201 || verPartial.json.data.billSettled !== false || verPartial.json.data.billSettlementStatus !== 'partially_paid') {
      throw new Error(`Expected partially_paid on 15/35 payment: ${JSON.stringify(verPartial.json.data)}`);
    }
    const partialBill = await prisma.customerBill.findUnique({ where: { id: billId } });
    if (partialBill?.status !== 'partially_paid' || Number(partialBill.paidAmount) !== 15 || partialBill.paidAt !== null) {
      throw new Error(`Partial bill DB state mismatch: ${JSON.stringify(partialBill)}`);
    }

    // Remaining multi-currency USD payment -> credits 140 CAD, creates FX record, settles bill to paid (35/35)
    const pn = await api('POST', '/portal/payment-notices', portalTok, {
      billId,
      remitCurrency: 'USD',
      remitAmount: 100,
      referenceNo: `WIRE-${tag}`,
      settleBill: true,
    });
    if (pn.status !== 201) throw new Error(`Portal PaymentNotice failed: ${pn.status} ${JSON.stringify(pn.json)}`);
    if (!/^PAY-\d{6}-\d{4}$/.test(pn.json.data.noticeNo)) {
      throw new Error(`Expected sequential PAY docNo, got ${pn.json.data.noticeNo}`);
    }

    const ver = await api('POST', `/finance-ops/payment-notices/${pn.json.data.id}/verify`, finTok, {
      exchangeRate: 1.4,
      settleBill: true,
    });
    if (ver.status !== 201) throw new Error(`Verify PaymentNotice failed: ${ver.status} ${JSON.stringify(ver.json)}`);
    if (!ver.json.data.fxRecord || !ver.json.data.billSettled || Number(ver.json.data.creditedAmount) !== 140) {
      throw new Error(`Expected FX record + billSettled + 140 CAD: ${JSON.stringify(ver.json.data)}`);
    }
    const billCheck = await prisma.customerBill.findUnique({ where: { id: billId } });
    if (billCheck?.status !== 'paid' || Number(billCheck.paidAmount) !== 35 || !billCheck.paidAt) {
      throw new Error(`Expected bill status paid (35/35), got ${JSON.stringify(billCheck)}`);
    }
  });

  // T5 & T6: Interactive Portal Credit Guardrail -> Credit App Approval -> Self-Service Outbound/Inbound/Label + Cross-Tenant SKU Block
  await check('T5/T6 Portal Credit Guard -> Credit Approval -> Self-Service Orders & Label + Tenant SKU Isolation', async () => {
    // custA started at -200, bill deducted 35 (-235), payment credited +140 (-95), creditLimit=0 => available=-95 < 0
    const blockedOrd = await api('POST', '/portal/outbound-orders', portalTok, {
      warehouseId: wh.id,
      recipientName: 'Jane Doe',
      recipientCountry: 'CA',
      recipientProvince: 'ON',
      recipientZip: 'M5V 2T6',
      items: [{ productId: skuA.id, requiredQty: 1 }],
    });
    if (blockedOrd.status !== 400) throw new Error(`Expected 400 credit guardrail block, got ${blockedOrd.status}`);

    // Submit credit limit application via Portal -> Approve via Finance
    const crApp = await api('POST', '/portal/credit-applications', portalTok, {
      requestedLimit: 1000,
      reason: 'Q4 peak season growth',
    });
    if (crApp.status !== 201) throw new Error(`Portal CreditApp failed: ${crApp.status}`);
    const crApproved = await api('POST', `/finance-ops/credit-applications/${crApp.json.data.id}/approve`, finTok, {
      reviewNote: 'Approved 1000 CAD',
    });
    if (crApproved.status !== 201 || Number(crApproved.json.data.customer.creditLimit) !== 1000) {
      throw new Error(`Credit approve failed: ${JSON.stringify(crApproved.json)}`);
    }

    // Cross-tenant SKU block: Customer A cannot use Customer B's SKU
    const crossSku = await api('POST', '/portal/outbound-orders', portalTok, {
      warehouseId: wh.id,
      recipientName: 'Hacker',
      items: [{ productId: skuB.id, requiredQty: 1 }],
    });
    if (crossSku.status !== 400) throw new Error(`Expected 400 cross-tenant SKU block, got ${crossSku.status}`);

    // Now self-service Outbound Order + Label Upload + Inbound Forecast succeed!
    const okOrd = await api('POST', '/portal/outbound-orders', portalTok, {
      warehouseId: wh.id,
      customerRef: `REF-${tag}`,
      recipientName: 'Alice Smith',
      recipientCountry: 'CA',
      recipientProvince: 'ON',
      recipientZip: 'M5V 2T6',
      items: [{ productId: skuA.id, requiredQty: 1 }],
    });
    if (okOrd.status !== 201 || okOrd.json.data.orderSource !== 'PORTAL') {
      throw new Error(`Portal outbound create failed: ${okOrd.status} ${JSON.stringify(okOrd.json)}`);
    }

    const lbl = await api('POST', `/portal/outbound-orders/${okOrd.json.data.id}/labels`, portalTok, {
      fileName: 'portal-label.pdf',
      format: 'PDF',
      contentBase64: Buffer.from('PDF-DEMO').toString('base64'),
      trackingNo: `TRK-${tag}`,
    });
    if (lbl.status !== 201) throw new Error(`Portal label upload failed: ${lbl.status}`);

    const inb = await api('POST', '/portal/receiving-orders', portalTok, {
      warehouseId: wh.id,
      trackingNo: `INB-${tag}`,
      items: [{ productId: skuA.id, expectedQty: 5 }],
    });
    if (inb.status !== 201) throw new Error(`Portal receiving forecast failed: ${inb.status}`);
  });

  // T7: Announcements Audience Isolation + Departments & "My Customers" + Public Branding
  await check('T7 Announcements Isolation + Departments & My Customers + Public Branding', async () => {
    const staffAnn = await api('POST', '/announcements', adminTok, {
      title: `Staff Only ${tag}`,
      content: 'Internal warehouse shift notice',
      audience: 'STAFF',
      publishNow: true,
    });
    const portalAnn = await api('POST', '/announcements', adminTok, {
      title: `Portal Notice ${tag}`,
      content: 'Holiday cutoff 3pm',
      audience: 'PORTAL',
      publishNow: true,
    });
    if (staffAnn.status !== 201 || portalAnn.status !== 201) throw new Error('Create announcements failed');

    const portalFeed = await api('GET', '/portal/announcements', portalTok);
    const titles = (portalFeed.json.data.items || []).map((i: any) => i.title);
    if (!titles.includes(`Portal Notice ${tag}`) || titles.includes(`Staff Only ${tag}`)) {
      throw new Error(`Announcement audience leak: ${JSON.stringify(titles)}`);
    }

    // Department + assign salesOwnerId + verify scope=mine
    const dept = await api('POST', '/departments', adminTok, { code: `DEPT-${tag}`, name: `Sales ${tag}` });
    if (dept.status !== 201) throw new Error(`Create dept failed: ${dept.status}`);
    await api('PUT', `/customers/${custA.id}`, adminTok, { salesOwnerId: adminUser.id, departmentId: dept.json.data.id });
    const myCusts = await api('GET', '/customers?scope=mine', adminTok);
    const myIds = (myCusts.json.data || []).map((c: any) => c.id);
    if (!myIds.includes(custA.id) || myIds.includes(custB.id)) {
      throw new Error(`My Customers scoping mismatch: ${JSON.stringify(myIds)}`);
    }

    // Public GET /branding works without token; PUT requires SUPER_ADMIN
    const pubBrand = await api('GET', '/branding');
    if (pubBrand.status !== 200 || !pubBrand.json.data.brandName) throw new Error('Public /branding failed');
    const prevName = pubBrand.json.data.brandName;
    const updBrand = await api('PUT', '/branding', adminTok, { brandName: `Cherry Test ${tag}` });
    if (updBrand.status !== 200 || updBrand.json.data.brandName !== `Cherry Test ${tag}`) throw new Error('Update branding failed');
    // Restore default brand name
    await api('PUT', '/branding', adminTok, { brandName: prevName });
  });

  // T8: RBAC Isolation
  await check('T8 RBAC Isolation (CUSTOMER 403 on all staff Phase 4 controllers; OPERATOR 403 on Finance/Branding writes)', async () => {
    const r1 = await api('GET', '/finance-ops/payment-notices', portalTok);
    const r2 = await api('GET', '/announcements', portalTok);
    const r3 = await api('GET', '/departments', portalTok);
    const r4 = await api('PUT', '/branding', opTok, { brandName: 'Hacked' });
    const r5 = await api('POST', '/finance-ops/manual-charges', opTok, {
      customerId: custA.id,
      description: 'Unauthorized',
      amount: 10,
    });
    if ([r1.status, r2.status, r3.status, r4.status, r5.status].some((s) => s !== 403)) {
      throw new Error(`Expected all 403, got [${r1.status}, ${r2.status}, ${r3.status}, ${r4.status}, ${r5.status}]`);
    }
  });
  } finally {
    // Clean up all Phase 4 fixtures in FK-safe order (keep append-only OperationLog intact).
    const custIds = [custA.id, custB.id];
    const userIds = [adminUser.id, finUser.id, opUser.id, portalUserA.id];
    const orders = await prisma.outboundOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } });
    const orderIds = orders.map((o) => o.id);
    const rxOrders = await prisma.receivingOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } });
    const rxIds = rxOrders.map((r) => r.id);
    const bills = await prisma.customerBill.findMany({ where: { customerId: { in: custIds } }, select: { id: true } });
    const billIds = bills.map((b) => b.id);
    const cards = await prisma.rateCard.findMany({ where: { name: { contains: tag } }, select: { id: true } });
    const cardIds = cards.map((c) => c.id);

    await prisma.currencyExchangeRecord.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.paymentNotice.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.creditLimitApplication.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.manualCharge.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.freightQuote.deleteMany({ where: { customerId: { in: custIds } } });
    if (billIds.length) {
      await prisma.billItem.deleteMany({ where: { billId: { in: billIds } } });
      await prisma.customerBill.deleteMany({ where: { id: { in: billIds } } });
    }
    await prisma.customerTransaction.deleteMany({ where: { customerId: { in: custIds } } });
    if (orderIds.length) {
      await prisma.orderLabel.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
      await prisma.outboundItem.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
      await prisma.outboundOrder.deleteMany({ where: { id: { in: orderIds } } });
    }
    if (rxIds.length) {
      await prisma.receivingItem.deleteMany({ where: { receivingOrderId: { in: rxIds } } });
      await prisma.receivingOrder.deleteMany({ where: { id: { in: rxIds } } });
    }
    await prisma.customerRateCard.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.pricePackage.deleteMany({ where: { code: `PKG-${tag}` } });
    await prisma.billTemplate.deleteMany({ where: { code: `BT-${tag}` } });
    await prisma.surcharge.deleteMany({ where: { carrier: `CAR-${tag}` } });
    if (cardIds.length) {
      await prisma.shippingZone.deleteMany({ where: { rateCardId: { in: cardIds } } });
      await prisma.rateCardItem.deleteMany({ where: { rateCardId: { in: cardIds } } });
      await prisma.rateCard.deleteMany({ where: { id: { in: cardIds } } });
    }
    await prisma.zoneSchemeEntry.deleteMany({ where: { scheme: { code: `ZS-${tag}` } } });
    await prisma.zoneScheme.deleteMany({ where: { code: `ZS-${tag}` } });
    await prisma.weightBandEntry.deleteMany({ where: { template: { code: `WT-${tag}` } } });
    await prisma.weightBandTemplate.deleteMany({ where: { code: `WT-${tag}` } });
    await prisma.announcement.deleteMany({ where: { title: { contains: tag } } });
    await prisma.product.deleteMany({ where: { id: { in: [skuA.id, skuB.id] } } });
    await prisma.customer.updateMany({ where: { id: { in: custIds } }, data: { salesOwnerId: null, departmentId: null } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
    await prisma.department.deleteMany({ where: { code: `DEPT-${tag}` } });
    await prisma.warehouse.deleteMany({ where: { id: wh.id } });
    await app.close();
  }

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
