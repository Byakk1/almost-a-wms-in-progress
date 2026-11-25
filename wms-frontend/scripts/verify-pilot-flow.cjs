/* Browser verification of the pilot-critical path (spec 2026-11-06, §2 and §6.2)
   against the REAL backend, as three real non-SUPER_ADMIN users.

   The shared database holds real orders, and the picking workbench opens the next
   order in its queue by itself. So every POST to an order this run did not create
   is answered here with a 409 and recorded; it never reaches the server. */
const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const base = process.env.WMS_UI_URL || 'http://127.0.0.1:5173';
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const backendDir = path.resolve(__dirname, '../../wms-backend');
const shots = path.join(__dirname, 'shots');
const TRACKING = `PILOT-FLOW-${Date.now().toString(36).toUpperCase()}`;

const checks = [];
const check = (name, ok) => { checks.push([name, !!ok]); console.log(`  · ${name} -> ${ok ? 'PASS' : 'FAIL'}`); };
const pageErrors = [];
const consoleErrors = [];
const blockedWrites = [];
const nativeDialogs = [];
const ownOrders = new Set();

const fixtures = (command) => {
  const out = execFileSync('npx', ['ts-node', 'scripts/pilot-flow-fixtures.ts', command], {
    cwd: backendDir, encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  return JSON.parse(out.trim().split('\n').pop());
};

async function login({ email, password }) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  const body = await res.json();
  if (!body.data?.accessToken) throw new Error(`login failed for ${email}`);
  const { accessToken: token, user } = body.data;
  const api = async (method, url, payload) => {
    const r = await fetch(`${base}/api/v1${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const json = await r.json().catch(() => null);
    return { status: r.status, data: json?.data, message: json?.message };
  };
  return { token, user, api };
}

async function poll(fn, what, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function openAs(browser, session) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  // Nothing on the pilot path may fall back to a browser prompt; any that appears
  // is answered so the run goes on, and counted against the run at the end.
  page.on('dialog', (d) => { nativeDialogs.push(d.message()); return d.accept('破损'); });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const hit = req.url().match(/\/api\/v1\/outbound-orders\/([^/?]+)\/[a-z-]+/);
    if (hit && req.method() === 'POST' && !ownOrders.has(hit[1])) {
      blockedWrites.push(req.url());
      return req.respond({
        status: 409, contentType: 'application/json',
        body: JSON.stringify({ statusCode: 409, code: 'STALE_STATE', message: '（测试拦截）非本次测试订单' }),
      });
    }
    return req.continue();
  });
  await page.evaluateOnNewDocument(({ token, user }) => {
    localStorage.setItem('wms-auth-storage', JSON.stringify({ state: { token, userInfo: user, warehouseId: null }, version: 0 }));
  }, { token: session.token, user: session.user });
  return page;
}

// Each role has its own tab. A background tab gets no animation frames, so the one
// being driven is brought to the front first.
const goto = async (page, route) => {
  await page.bringToFront();
  await page.goto(`${base}${route}`, { waitUntil: 'networkidle0', timeout: 30000 });
};

const PAGE_SELECT = '.ant-pro-page-container .ant-select input';

/** Click the first visible link or button whose text is exactly `label`, inside `scope`. */
async function clickLabel(page, label, scope = 'body') {
  const handle = await page.waitForFunction((l, s) => {
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const root = [...document.querySelectorAll(s)].filter(visible).pop();
    if (!root) return null;
    return [...root.querySelectorAll('a,button')].filter(visible)
      .find((el) => el.innerText.replace(/\s/g, '') === l && !el.disabled) || null;
  }, { timeout: 15000, polling: 100 }, label, scope);
  await handle.evaluate((el) => el.click());
}

/** Click a row's action link. The row is the visible <tr> containing `rowText`. */
async function clickRow(page, rowText, label) {
  const handle = await page.waitForFunction((t, l) => {
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const row = [...document.querySelectorAll('tr')].filter(visible).find((tr) => tr.innerText.includes(t));
    return row ? [...row.querySelectorAll('a')].find((a) => a.innerText.replace(/\s/g, '') === l) || null : null;
  }, { timeout: 15000, polling: 100 }, rowText, label);
  await handle.evaluate((el) => el.click());
}

const POPCONFIRM = '.ant-popover:not(.ant-popover-hidden)';
async function confirmRow(page, rowText, label) {
  await clickRow(page, rowText, label);
  await clickLabel(page, '确认', POPCONFIRM);
}

const rowActions = (page, rowText) => page.evaluate((t) => {
  const row = [...document.querySelectorAll('tr')].find((tr) => tr.innerText.includes(t));
  return row ? [...row.querySelectorAll('a')].map((a) => a.innerText.replace(/\s/g, '')) : [];
}, rowText);

/** Type into an antd Select's search box and pick the option containing `text`. */
async function selectOption(page, inputSelector, text) {
  await page.waitForSelector(inputSelector);
  await page.click(inputSelector);
  await page.type(inputSelector, text);
  const option = await page.waitForFunction((t) => [
    ...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option'),
  ].find((el) => el.textContent.includes(t)) || null, { timeout: 15000, polling: 100 }, text);
  await option.evaluate((el) => el.click());
}

/** Text of the visible toolbar and header buttons. */
const pageButtons = (page) => page.evaluate(() => [...document.querySelectorAll('.ant-pro-page-container button')]
  .filter((b) => !!(b.offsetWidth || b.offsetHeight)).map((b) => b.innerText.replace(/\s/g, '')));

/** Fill the 标记异常 / 解决 dialog (components/ReasonModal) and confirm it. */
async function fillReason(page, { type, text }) {
  await page.waitForSelector('#reason-form_text');
  if (type) await selectOption(page, '#reason-form_type', type);
  if (text) await page.type('#reason-form_text', text);
  await page.screenshot({ path: path.join(shots, `pilot-reason-dialog-${type ? 'outbound' : 'inbound'}.png`) });
  await modalOk(page);
}

const modalOk = async (page) => {
  const ok = await page.waitForSelector('.ant-modal-footer .ant-btn-primary:not([disabled])');
  await ok.evaluate((el) => el.click());
};

const waitForScanFocus = (page) => page.waitForFunction(
  () => document.activeElement?.getAttribute('aria-label') === 'Scan SKU', { timeout: 10000, polling: 100 },
);

/** A scanner gun types into whatever holds focus and presses Enter; it cannot click. */
async function gunScan(page, code, expected) {
  await waitForScanFocus(page);
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    (t) => [...document.querySelectorAll('[role="status"]')].some((el) => el.textContent.includes(t)),
    { timeout: 10000, polling: 100 }, expected,
  );
}

async function run(browser, fx) {
  const cs = await login(fx.users.cs);
  const operator = await login(fx.users.operator);
  const admin = await login(fx.users.admin);
  check('three non-SUPER_ADMIN users logged in',
    [cs, operator, admin].every((s) => s.user.role !== 'SUPER_ADMIN'));

  const orderOf = async (id) => (await operator.api('GET', `/outbound-orders/${id}`)).data;
  const waitOrder = (id, status) => poll(async () => {
    const o = await orderOf(id);
    return o.status === status ? o : null;
  }, `order status ${status}`);
  const newestOrder = async () => {
    const list = await cs.api('GET', '/outbound-orders?pageSize=20');
    return list.data.find((o) => o.customerName === fx.customerName);
  };

  // ── 1. CUSTOMER_SERVICE creates the inbound and the outbound order ──
  const csPage = await openAs(browser, cs);
  await goto(csPage, '/inbound/receiving');
  await clickLabel(csPage, '新建收货单');
  await selectOption(csPage, '#customerId', fx.customerName);
  await selectOption(csPage, '#warehouseId', fx.warehouseCode);
  await selectOption(csPage, '#items_0_productId', fx.sku);
  await csPage.type('#items_0_expectedQty', '5');
  await modalOk(csPage);
  const receipt = await poll(async () => {
    const list = await cs.api('GET', `/receiving-orders?customerName=${encodeURIComponent(fx.customerName)}`);
    return list.data?.[0];
  }, 'receiving order');
  check('1 CS created an inbound order in the UI (PENDING, 5 expected)',
    receipt.status === 'PENDING' && receipt.expectedQuantity === 5);
  // The warehouse steps on a receipt belong to OPERATOR; the server refuses them from CS.
  await poll(async () => (await rowActions(csPage, receipt.receivingNo)).length > 0, 'receipt row');
  const csReceiptActions = await rowActions(csPage, receipt.receivingNo);
  check('1 CS is offered 标记异常 on a receipt but not 到货 / 直接验货',
    csReceiptActions.includes('标记异常') && !csReceiptActions.includes('到货') && !csReceiptActions.includes('直接验货'));
  check('1 CS is not offered 快速扫码收货', !(await pageButtons(csPage)).includes('快速扫码收货'));

  await goto(csPage, '/outbound/picking');
  await clickLabel(csPage, '新建出库单');
  await selectOption(csPage, '#customerId', fx.customerName);
  await selectOption(csPage, '#warehouseId', fx.warehouseCode);
  await selectOption(csPage, '#items_0_productId', fx.sku);
  await csPage.type('#items_0_requiredQty', '2');
  await csPage.type('#recipientCountry', 'CA');
  await csPage.type('#recipientProvince', 'BC');
  await csPage.type('#recipientZip', 'V6B 1A1');
  await modalOk(csPage);
  const created = await poll(newestOrder, 'outbound order');
  ownOrders.add(created.id);
  const orderNo = created.orderNo;
  check('1 CS created an outbound order with no weight or tracking',
    created.status === 'PENDING' && created.packageActualWeight === null && created.trackingNo === null);
  await poll(async () => (await rowActions(csPage, orderNo)).length > 0, 'order row');
  const csOrderActions = await rowActions(csPage, orderNo);
  check('1 CS is offered 标记异常 on an order but not 分配库存',
    csOrderActions.includes('标记异常') && !csOrderActions.includes('分配库存'));

  // ── 2. OPERATOR: receive → putaway → allocate → pick → pack → ship ──
  const opPage = await openAs(browser, operator);
  await goto(opPage, '/inbound/receiving');
  await confirmRow(opPage, receipt.receivingNo, '到货');
  await poll(async () => (await operator.api('GET', `/receiving-orders/${receipt.id}`)).data.status === 'ARRIVED', 'ARRIVED');
  await goto(opPage, '/inbound/receiving');
  await confirmRow(opPage, receipt.receivingNo, '开始验货');
  await poll(async () => (await operator.api('GET', `/receiving-orders/${receipt.id}`)).data.status === 'CHECKING', 'CHECKING');

  await goto(opPage, '/inbound/receiving/add');
  await selectOption(opPage, PAGE_SELECT, receipt.receivingNo);
  // A scanner gun types into whatever holds focus; it cannot click. So the cursor
  // must be in the scan box once a receipt is chosen, and back there after every scan.
  const receiveInput = 'input[placeholder^="扫描条码"]';
  const cursorInScanBox = () => opPage.waitForFunction(
    () => (document.activeElement?.getAttribute('placeholder') ?? '').startsWith('扫描条码') && !document.activeElement.disabled,
    { timeout: 5000, polling: 100 },
  ).then(() => true, () => false);
  let clicksNeeded = 0;
  for (let n = 1; n <= 5; n++) {
    if (!(await cursorInScanBox())) {
      clicksNeeded++;
      await opPage.waitForSelector(`${receiveInput}:not([disabled])`);
      await opPage.click(receiveInput);
    }
    await opPage.keyboard.type(fx.barcode);
    await opPage.keyboard.press('Enter');
    await poll(async () => (await operator.api('GET', `/receiving-orders/${receipt.id}`)).data.items[0].receivedQty === n, `received ${n}`);
  }
  check('2 five receiving scans without touching the mouse', clicksNeeded === 0);
  await clickLabel(opPage, '完成收货');
  await poll(async () => ['COMPLETED', 'PUTAWAY_PENDING'].includes((await operator.api('GET', `/receiving-orders/${receipt.id}`)).data.status), 'receipt complete');
  check('2 operator received 5 units by barcode and completed the receipt', true);

  await goto(opPage, '/inbound/putaway');
  await clickLabel(opPage, '开启');
  await selectOption(opPage, PAGE_SELECT, fx.locationCode);
  const putawayInput = 'input[placeholder^="扫描商品 SKU"]';
  await opPage.click(putawayInput);
  await opPage.keyboard.type(fx.sku);
  await opPage.keyboard.press('Enter');
  await clickLabel(opPage, '提交上架(1件)');
  await opPage.waitForFunction(() => document.body.innerText.includes('上架完成'), { timeout: 15000, polling: 100 });

  await goto(opPage, '/outbound/picking');
  await confirmRow(opPage, orderNo, '分配库存');
  await waitOrder(created.id, 'ALLOCATED');
  check('2 putaway put the stock where the UI could allocate it', true);

  await goto(opPage, '/outbound/pick-workbench');
  const openOnQueue = await opPage.waitForSelector(`a[aria-label="Open ${orderNo}"]`);
  await openOnQueue.evaluate((el) => el.click());
  await waitForScanFocus(opPage);
  const detail = await orderOf(created.id);
  check('2 workbench shows where to pick', (await opPage.evaluate(() => document.body.innerText)).includes(fx.locationCode)
    && detail.items[0].allocations[0].locationCode === fx.locationCode);
  await gunScan(opPage, fx.barcode, '1/2');
  await gunScan(opPage, fx.sku, '2/2');
  await opPage.screenshot({ path: path.join(shots, 'pilot-pick-workbench.png') });
  await clickLabel(opPage, '完成拣货');
  await waitOrder(created.id, 'PICKED');
  check('2 picked by scanner with the cursor returning after every scan', true);

  await goto(opPage, '/outbound/picking');
  await clickRow(opPage, orderNo, '开始打包');
  await waitForScanFocus(opPage);
  const qtyBox = await opPage.waitForSelector('input[aria-label="Scan quantity"]');
  // Select the default 1 before typing (puppeteer 25's `clickCount` only reports a
  // count on ONE click, so a "triple-click" selected nothing and 2 became 12).
  await qtyBox.click();
  await opPage.keyboard.down('Control');
  await opPage.keyboard.press('KeyA');
  await opPage.keyboard.up('Control');
  await qtyBox.type('2');
  await opPage.click('input[aria-label="Scan SKU"]');
  await gunScan(opPage, fx.barcode, '2/2');
  await clickLabel(opPage, '完成打包', '.ant-modal');
  const weightBox = await opPage.waitForSelector('input[aria-label="Parcel weight"]');
  await weightBox.type('1.25');
  await clickLabel(opPage, '确认重量并完成打包', '.ant-modal');
  const packed = await waitOrder(created.id, 'PACKED');
  check('2 packed from the list modal with the weight recorded', Number(packed.packageActualWeight) === 1.25);

  await goto(opPage, '/outbound/picking');
  await clickRow(opPage, orderNo, '签出发货');
  await selectOption(opPage, '#carrier', fx.carrier);
  await opPage.type('#trackingNo', TRACKING);
  await modalOk(opPage);
  const shipped = await waitOrder(created.id, 'SHIPPED');
  check('2 shipped with carrier and tracking', shipped.carrier === fx.carrier && shipped.trackingNo === TRACKING && !!shipped.shippedAt);

  // ── 3. WAREHOUSE_ADMIN signs it out by its tracking number ──────────
  const adminPage = await openAs(browser, admin);
  await goto(adminPage, '/outbound/signout');
  const signoutInput = 'input[placeholder^="扫描包裹面单号"]';
  await adminPage.click(signoutInput);
  await adminPage.keyboard.type(TRACKING);
  await adminPage.keyboard.press('Enter');
  await clickLabel(adminPage, '完成签出(1件)');
  await waitOrder(created.id, 'SIGNED');
  check('3 admin signed the order out by scanning its tracking number', true);

  // ── 4. The shipped order bills ──────────────────────────────────────
  const period = new Date(shipped.shippedAt).toISOString().slice(0, 7);
  const bill = await cs.api('POST', '/bills/generate', { customerId: fx.customerId, period });
  const shipping = bill.data?.items?.find((i) => i.feeType === 'SHIPPING');
  check('4 bill prices the order\'s freight from the synthetic card', Number(shipping?.qty) === 1 && Number(shipping?.totalAmount) === 9);
  check('4 no 缺少重量 on the bill', !(bill.data?.warnings ?? []).some((w) => w.includes('缺少重量')));

  // ── 5. Exception paths ──────────────────────────────────────────────
  const productId = (await cs.api('GET', `/products?customerId=${fx.customerId}`)).data[0].id;
  const mkOrder = async () => {
    const res = await cs.api('POST', '/outbound-orders', {
      customerId: fx.customerId, warehouseId: fx.warehouseId,
      items: [{ productId, requiredQty: 1 }],
    });
    ownOrders.add(res.data.id);
    return res.data;
  };

  const retry = await mkOrder();
  await goto(opPage, '/outbound/picking');
  await clickRow(opPage, retry.orderNo, '标记异常');
  await fillReason(opPage, { type: '破损', text: '外箱压损' });
  const parked = await waitOrder(retry.id, 'EXCEPTION');
  const parkedEx = parked.exceptions.find((e) => e.status === 'OPEN');
  check('5 标记异常 dialog recorded the chosen type and the typed reason',
    parkedEx?.type === '破损' && parkedEx?.reason === '外箱压损');
  await goto(opPage, '/outbound/exception');
  await clickRow(opPage, retry.orderNo, '处理');
  await opPage.waitForSelector('.ant-modal-content .ant-radio-group');
  check('5 OPERATOR is not offered 取消订单',
    !(await opPage.$eval('.ant-modal-content', (el) => el.innerText)).includes('取消订单'));
  await modalOk(opPage);
  await waitOrder(retry.id, 'PENDING');
  await goto(opPage, '/outbound/picking');
  await confirmRow(opPage, retry.orderNo, '分配库存');
  await waitOrder(retry.id, 'ALLOCATED');
  check('5 RETRY returned the order to PENDING and it re-allocated', true);

  const toCancel = await mkOrder();
  await operator.api('POST', `/outbound-orders/${toCancel.id}/exception`, { type: 'E2E', reason: 'cancel path' });
  const toCancelEx = (await orderOf(toCancel.id)).exceptions.find((e) => e.status === 'OPEN');
  const refused = await operator.api('POST', `/outbound-exceptions/${toCancelEx.id}/resolve`, { action: 'CANCEL' });
  check('5 OPERATOR cancel via the API → 403', refused.status === 403);
  await goto(opPage, '/outbound/picking');
  await poll(async () => (await rowActions(opPage, toCancel.orderNo)).includes('处理'), 'exception row');
  check('5 OPERATOR sees 处理 but no 取消 on an EXCEPTION row', !(await rowActions(opPage, toCancel.orderNo)).includes('取消'));
  await goto(adminPage, '/outbound/exception');
  await clickRow(adminPage, toCancel.orderNo, '处理');
  const cancelRadio = await adminPage.waitForFunction(
    () => [...document.querySelectorAll('.ant-modal-content label')].find((l) => l.innerText.includes('取消订单')) || null,
    { timeout: 10000, polling: 100 },
  );
  await cancelRadio.evaluate((el) => el.click());
  await modalOk(adminPage);
  await waitOrder(toCancel.id, 'CANCELLED');
  check('5 WAREHOUSE_ADMIN cancel works', true);

  // A stale row: the order is cancelled behind the operator's open screen.
  const stale = await mkOrder();
  await goto(opPage, '/outbound/picking');
  await clickRow(opPage, stale.orderNo, '分配库存');
  await admin.api('POST', `/outbound-orders/${stale.id}/cancel`);
  await clickLabel(opPage, '确认', POPCONFIRM);
  await opPage.waitForFunction(() => document.body.innerText.includes('请刷新页面'), { timeout: 10000, polling: 100 });
  await poll(async () => !(await rowActions(opPage, stale.orderNo)).includes('分配库存'), 'stale row to reload');
  check('§4.7 a stale screen shows the refresh message and reloads itself', true);

  // ── 6. Inbound exception: CS reports, OPERATOR cannot close, ADMIN closes ──
  const damaged = (await cs.api('POST', '/receiving-orders', {
    customerId: fx.customerId, warehouseId: fx.warehouseId, expectedQuantity: 1,
    items: [{ productId, expectedQty: 1 }],
  })).data;
  const receiptOf = async (id) => (await operator.api('GET', `/receiving-orders/${id}`)).data;
  await goto(csPage, '/inbound/receiving');
  await clickRow(csPage, damaged.receivingNo, '标记异常');
  await fillReason(csPage, { text: '到货外箱破损' });
  await poll(async () => (await receiptOf(damaged.id)).status === 'EXCEPTION', 'receipt EXCEPTION');
  check('6 CS reported a receipt exception through the dialog, reason recorded',
    (await receiptOf(damaged.id)).remark === '到货外箱破损');
  await goto(opPage, '/inbound/receiving');
  await poll(async () => (await rowActions(opPage, damaged.receivingNo)).includes('重新验货'), 'exception receipt row');
  check('6 OPERATOR is offered 重新验货 but not 关闭异常',
    !(await rowActions(opPage, damaged.receivingNo)).includes('关闭异常'));
  await goto(adminPage, '/inbound/receiving');
  await confirmRow(adminPage, damaged.receivingNo, '关闭异常');
  await poll(async () => (await receiptOf(damaged.id)).status === 'EXCEPTION_CLOSED', 'receipt EXCEPTION_CLOSED');
  check('6 WAREHOUSE_ADMIN closed the receipt exception', true);

  // ── 7. Exception centre: the resolution is typed into a dialog ──────
  const opened = (await operator.api('POST', '/exceptions', {
    entityType: 'OUTBOUND_ORDER', entityId: created.id, entityNo: orderNo,
    type: 'OTHER', title: 'Pilot flow case', customerId: fx.customerId,
  })).data;
  await goto(opPage, '/exception/center');
  await clickRow(opPage, opened.caseNo, '解决');
  await fillReason(opPage, { text: '已补发' });
  const closed = await poll(async () => {
    const c = (await operator.api('GET', `/exceptions/${opened.id}`)).data;
    return c.status === 'RESOLVED' ? c : null;
  }, 'case RESOLVED');
  check('7 a case was resolved through the dialog, by the logged-in operator',
    closed.resolution === '已补发' && closed.resolvedBy === fx.users.operator.email);
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  console.log('clearing leftovers from any aborted run…');
  fixtures('cleanup');
  const before = fixtures('counts');
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-proxy-server'] });
  let failure = null;
  try {
    const fx = fixtures('setup');
    await run(browser, fx);
  } catch (e) {
    failure = e;
    const pages = await browser.pages();
    await pages[pages.length - 1].screenshot({ path: path.join(shots, 'pilot-failure.png') }).catch(() => {});
    console.error('RUN ERROR:', e.message);
  } finally {
    await browser.close();
  }

  fixtures('cleanup');
  const after = fixtures('counts');
  const changed = Object.keys({ ...before, ...after }).filter((t) => before[t] !== after[t]);
  check(`DB back at baseline in all ${Object.keys(before).length} tables${changed.length ? `, differs: ${changed.join(', ')}` : ''}`, changed.length === 0);
  check('zero pageerrors', pageErrors.length === 0);
  check(`no browser prompt was shown${nativeDialogs.length ? ` (${nativeDialogs.length}: ${nativeDialogs[0]})` : ''}`, nativeDialogs.length === 0);
  if (pageErrors.length) console.log(pageErrors);
  console.log(`  (console errors: ${consoleErrors.length}; writes to other orders blocked: ${blockedWrites.length})`);
  // Counted, not failed: listed so that a new kind of error is noticed.
  const kinds = new Map();
  for (const text of consoleErrors) {
    const key = text.replace(/\s+/g, ' ').slice(0, 160);
    kinds.set(key, (kinds.get(key) ?? 0) + 1);
  }
  for (const [text, n] of kinds) console.log(`    ${n} × ${text}`);

  const ok = !failure && checks.every(([, pass]) => pass);
  console.log(`\n${ok ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error('VERIFY ERROR:', e?.message ?? e);
  process.exit(1);
});
