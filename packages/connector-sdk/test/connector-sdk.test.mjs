import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  assertSafeExternalUrl,
  createDefaultConnectorRegistry,
  fetchBinaryWithTimeout,
  fetchJsonWithTimeout,
  MAX_BINARY_BYTES,
  MAX_JSON_BYTES,
} from '../dist/index.js';

const registry = createDefaultConnectorRegistry();

test('registry exposes 4 channel connectors and 4 regional carrier connectors', () => {
  const channels = registry.listChannelManifests().map((m) => m.id).sort();
  const carriers = registry.listCarrierManifests().map((m) => m.id).sort();
  assert.deepEqual(channels, ['AMAZON_SP_API', 'TEMU', 'TIKTOK_SHOP', 'WOOCOMMERCE']);
  assert.deepEqual(carriers, ['AUSTRALIA_POST', 'GOFO', 'ROYAL_MAIL', 'UNIUNI']);
});

test('assertSafeExternalUrl blocks http, localhost, metadata IP, RFC1918, IPv6-mapped RFC1918, and disallowed domains', () => {
  assert.throws(() => assertSafeExternalUrl('http://api.uniuni.com/v1'), /https/i);
  assert.throws(() => assertSafeExternalUrl('https://localhost:3001/admin'), /blocked/i);
  assert.throws(() => assertSafeExternalUrl('https://169.254.169.254/latest/meta-data'), /private IPv4/i);
  assert.throws(() => assertSafeExternalUrl('https://10.0.0.5/internal'), /private IPv4/i);
  assert.throws(() => assertSafeExternalUrl('https://[::ffff:172.16.0.1]/internal'), /private IPv6/i);
  assert.throws(() => assertSafeExternalUrl('https://[::ffff:172.31.255.254]/internal'), /private IPv6/i);
  assert.throws(() => assertSafeExternalUrl('https://[::ffff:169.254.169.254]/latest'), /private IPv6/i);
  assert.throws(() => assertSafeExternalUrl('https://evil.example.com/steal', ['uniuni.com']), /allowed domains/i);
  const ok = assertSafeExternalUrl('https://api.uniuni.com/v1/rates', ['uniuni.com']);
  assert.equal(ok.hostname, 'api.uniuni.com');
});

test('fetchJsonWithTimeout enforces redirect: manual and rejects 3xx SSRF redirects', async () => {
  const originalFetch = globalThis.fetch;
  const prevSkipDns = process.env.CONNECTOR_SDK_SKIP_DNS;
  process.env.CONNECTOR_SDK_SKIP_DNS = 'true';
  let capturedInit = null;
  globalThis.fetch = async (_url, init) => {
    capturedInit = init;
    return new Response('', {
      status: 302,
      headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
    });
  };
  try {
    await assert.rejects(
      () => fetchJsonWithTimeout('https://api.uniuni.com/v1/rates', { method: 'GET' }, 5000, ['uniuni.com']),
      /redirect blocked/i,
    );
    assert.equal(capturedInit?.redirect, 'manual');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevSkipDns === undefined) delete process.env.CONNECTOR_SDK_SKIP_DNS;
    else process.env.CONNECTOR_SDK_SKIP_DNS = prevSkipDns;
  }
});

test('all channel connectors run testConnection, pullOrders, pushFulfillment, pushInventory in sandbox mode', async () => {
  for (const id of ['AMAZON_SP_API', 'TIKTOK_SHOP', 'TEMU', 'WOOCOMMERCE']) {
    const conn = registry.getChannel(id);
    assert.ok(conn, `Missing channel ${id}`);
    const cfg = { shopDomainOrAppId: `${id}-SHOP-1`, accessToken: 'sandbox:test-token' };
    const ping = await conn.testConnection(cfg);
    assert.equal(ping.ok, true);
    assert.equal(ping.mode, 'SANDBOX');

    const orders = await conn.pullOrders(cfg, { limit: 5 });
    assert.ok(orders.length >= 1, `${id} should return sample sandbox order`);
    assert.ok(orders[0].externalOrderId);
    assert.ok(orders[0].lines.length >= 1);

    const ful = await conn.pushFulfillment(cfg, {
      externalOrderId: orders[0].externalOrderId,
      carrier: 'UNIUNI',
      trackingNo: 'UU12345678US',
    });
    assert.equal(ful.accepted, true);

    const inv = await conn.pushInventory(cfg, [{ channelSku: 'SKU-1', availableQty: 25 }]);
    assert.equal(inv.updated, 1);
  }

  // Amazon SP-API also exposes FBA Inbound shipment plans
  const amz = registry.getChannel('AMAZON_SP_API');
  const plans = await amz.pullFbaInboundPlans({ shopDomainOrAppId: 'ATVPDKIKX0DER', accessToken: 'sandbox:amz' });
  assert.ok(plans.length >= 1);
  assert.equal(plans[0].destinationFulfillmentCenterId, 'ONT8');
});

test('WooCommerce and TikTok Shop verifyWebhook enforce constant-time HMAC signatures', () => {
  const payload = JSON.stringify({ id: 9001, status: 'processing' });
  const secret = 'whsec_test_12345';

  const woo = registry.getChannel('WOOCOMMERCE');
  const wooSig = createHmac('sha256', secret).update(payload).digest('base64');
  assert.equal(woo.verifyWebhook(payload, wooSig, secret).valid, true);
  assert.equal(woo.verifyWebhook(payload, 'bad-sig', secret).valid, false);

  const tts = registry.getChannel('TIKTOK_SHOP');
  const ttsSig = createHmac('sha256', secret).update(payload).digest('hex');
  assert.equal(tts.verifyWebhook(payload, ttsSig, secret).valid, true);
  assert.equal(tts.verifyWebhook(payload, '00'.repeat(32), secret).valid, false);
});

test('all 4 regional carrier connectors quote, buy valid %PDF-1.4 label, and void in sandbox mode', async () => {
  const req = {
    orderNo: 'OUT-SDK-001',
    from: { name: 'Cherry WH', street1: '100 Port Blvd', city: 'Los Angeles', state: 'CA', zip: '90001', country: 'US' },
    to: { name: 'Alex Buyer', street1: '500 Market St', city: 'San Francisco', state: 'CA', zip: '94105', country: 'US' },
    parcels: [{ weightKg: 1.5, lengthCm: 25, widthCm: 20, heightCm: 15 }],
  };

  for (const id of ['UNIUNI', 'GOFO', 'AUSTRALIA_POST', 'ROYAL_MAIL']) {
    const carrier = registry.getCarrier(id);
    assert.ok(carrier, `Missing carrier ${id}`);
    const cfg = { accountCode: `${id}-ACC`, apiKey: `sandbox:${id.toLowerCase()}` };
    const ping = await carrier.testConnection(cfg);
    assert.equal(ping.ok, true);

    const quotes = await carrier.rateShop(cfg, req);
    assert.ok(quotes.length >= 2, `${id} should return at least 2 service quotes`);
    assert.ok(quotes[0].amount > 0);

    const label = await carrier.buyLabel(cfg, { ...req, rateId: quotes[0].rateId, labelFormat: 'PDF' });
    assert.ok(label.trackingNo.length >= 8);
    const pdfHeader = Buffer.from(label.labelPayloadBase64, 'base64').toString('utf8').slice(0, 8);
    assert.equal(pdfHeader, '%PDF-1.4', `${id} sandbox PDF must start with %PDF-1.4`);

    const voided = await carrier.voidLabel(cfg, { externalShipmentId: label.externalShipmentId });
    assert.equal(voided.status, 'VOIDED');
    assert.equal(voided.refunded, true);
  }
});

test('fetchJsonWithTimeout and fetchBinaryWithTimeout enforce streaming byte caps before buffering full body', async () => {
  const originalFetch = globalThis.fetch;
  const prevSkipDns = process.env.CONNECTOR_SDK_SKIP_DNS;
  process.env.CONNECTOR_SDK_SKIP_DNS = 'true';

  const makeChunkedResponse = (chunkSize, totalChunks, headers = {}) => {
    let emitted = 0;
    let cancelled = false;
    const stream = new ReadableStream(
      {
        pull(controller) {
          if (emitted >= totalChunks) {
            controller.close();
            return;
          }
          emitted += 1;
          controller.enqueue(new Uint8Array(chunkSize).fill(0x61)); // 'a'
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return {
      response: new Response(stream, { status: 200, headers }),
      getStats: () => ({ emitted, cancelled }),
    };
  };

  try {
    // 1. Oversized JSON stream (> MAX_JSON_BYTES = 5 MB) aborts mid-stream without draining remaining chunks
    const jsonOver = makeChunkedResponse(1024 * 1024, 12); // 12 MB stream in 1 MB chunks
    globalThis.fetch = async () => jsonOver.response;
    await assert.rejects(
      () => fetchJsonWithTimeout('https://api.uniuni.com/v1/orders', { method: 'GET' }, 5000, ['uniuni.com']),
      new RegExp(`JSON payload exceeds ${MAX_JSON_BYTES} bytes limit`, 'i'),
    );
    const jsonStats = jsonOver.getStats();
    assert.equal(jsonStats.cancelled, true, 'oversized JSON stream must be cancelled early');
    assert.equal(jsonStats.emitted, 6, 'should abort right on the 6th 1 MB chunk (> 5 MB)');

    // 2. Oversized JSON rejected immediately by Content-Length header
    const clOver = makeChunkedResponse(1024, 100, { 'content-length': String(MAX_JSON_BYTES + 1) });
    globalThis.fetch = async () => clOver.response;
    await assert.rejects(
      () => fetchJsonWithTimeout('https://api.uniuni.com/v1/orders', { method: 'GET' }, 5000, ['uniuni.com']),
      /Content-Length/i,
    );
    assert.equal(clOver.getStats().emitted, 0, 'must not read body when Content-Length exceeds cap');
    assert.equal(clOver.getStats().cancelled, true, 'must cancel stream when Content-Length exceeds cap');

    // 3. Oversized binary stream (> MAX_BINARY_BYTES = 8 MB) aborts mid-stream without draining remaining chunks
    const binOver = makeChunkedResponse(1024 * 1024, 15); // 15 MB stream in 1 MB chunks
    globalThis.fetch = async () => binOver.response;
    await assert.rejects(
      () => fetchBinaryWithTimeout('https://api.uniuni.com/v1/label.pdf', { method: 'GET' }, 5000, ['uniuni.com']),
      new RegExp(`binary payload exceeds ${MAX_BINARY_BYTES} bytes limit`, 'i'),
    );
    const binStats = binOver.getStats();
    assert.equal(binStats.cancelled, true, 'oversized binary stream must be cancelled early');
    assert.equal(binStats.emitted, 9, 'should abort right on the 9th 1 MB chunk (> 8 MB)');

    // 4. Valid streamed JSON and binary responses within limits succeed
    const validPayload = JSON.stringify({ ok: true, items: [1, 2, 3] });
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            const bytes = Buffer.from(validPayload, 'utf8');
            controller.enqueue(bytes.subarray(0, 8));
            controller.enqueue(bytes.subarray(8));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const okJson = await fetchJsonWithTimeout('https://api.uniuni.com/v1/orders', { method: 'GET' }, 5000, ['uniuni.com']);
    assert.deepEqual(okJson.data, { ok: true, items: [1, 2, 3] });

    const samplePdf = Buffer.from('%PDF-1.4\nhello-stream\n%%EOF\n', 'utf8');
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(samplePdf.subarray(0, 10));
            controller.enqueue(samplePdf.subarray(10));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'application/pdf' } },
      );
    const okBin = await fetchBinaryWithTimeout('https://api.uniuni.com/v1/label.pdf', { method: 'GET' }, 5000, ['uniuni.com']);
    assert.deepEqual(okBin, samplePdf);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevSkipDns === undefined) delete process.env.CONNECTOR_SDK_SKIP_DNS;
    else process.env.CONNECTOR_SDK_SKIP_DNS = prevSkipDns;
  }
});
