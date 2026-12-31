import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import {
  assertSafeExternalUrl,
  createDefaultConnectorRegistry,
  fetchBinaryWithTimeout,
  fetchJsonWithTimeout,
  isPrivateIp,
  isPrivateIpv4,
  isPrivateIpv6,
  MAX_BINARY_BYTES,
  MAX_JSON_BYTES,
  requestWithPinnedIp,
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

test('unified IPv4/IPv6 CIDR parser and trailing-dot hostname guard block NAT64, 6to4, SIIT, ::127.0.0.1, 198.18/15, Class E, and FQDNs with trailing dots', () => {
  // IPv4 reserved/benchmarking/Class-E/TEST-NET
  for (const ip of [
    '0.0.0.1',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.19.255.254',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
  ]) {
    assert.equal(isPrivateIpv4(ip), true, `Expected IPv4 ${ip} to be blocked`);
    assert.throws(() => assertSafeExternalUrl(`https://${ip}/probe`), /private IPv4/i);
  }
  assert.equal(isPrivateIpv4('8.8.8.8'), false);
  assert.equal(isPrivateIpv4('93.184.216.34'), false);

  // Full 128-bit IPv6 (NAT64, 6to4, SIIT, deprecated IPv4-compatible, Teredo, Discard, Doc, ULA, link/site-local, multicast, expanded)
  for (const ip6 of [
    '::',
    '::1',
    '::127.0.0.1',
    '::169.254.169.254',
    '::ffff:169.254.169.254',
    '0000:0000:0000:0000:0000:ffff:a9fe:a9fe',
    '::ffff:0:127.0.0.1',
    '::ffff:0:169.254.169.254',
    '64:ff9b::169.254.169.254',
    '64:ff9b::a9fe:a9fe',
    '64:ff9b:1::1',
    '2002:a9fe:a9fe::',
    '2002:7f00:0001::',
    '2001:0000::1',
    '100::1',
    '2001:db8::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
  ]) {
    assert.equal(isPrivateIpv6(ip6), true, `Expected IPv6 ${ip6} to be blocked`);
    assert.equal(isPrivateIp(ip6), true, `Expected isPrivateIp(${ip6}) to be true`);
    assert.throws(() => assertSafeExternalUrl(`https://[${ip6}]/probe`), /private IPv6/i);
  }
  assert.equal(isPrivateIpv6('2606:4700:4700::1111'), false);
  assert.equal(isPrivateIpv6('::ffff:8.8.8.8'), false);
  assert.equal(isPrivateIpv6('::ffff:0:8.8.8.8'), false);

  // Trailing-dot internal FQDNs must be normalized & blocked
  for (const host of ['localhost.', 'sub.localhost.', 'printer.local.', 'meta.internal.', '1.0.0.127.in-addr.arpa.', 'intranet.']) {
    assert.throws(() => assertSafeExternalUrl(`https://${host}/admin`), /blocked/i);
  }
  // Trailing dot on allowed public domain still matches allowedHostSuffixes
  const okTrailing = assertSafeExternalUrl('https://api.uniuni.com./v1/rates', ['uniuni.com']);
  assert.equal(okTrailing.hostname, 'api.uniuni.com.');
});

test('requestWithPinnedIp connects strictly to pinned socket IP on real loopback TCP and preserves Host header without OS DNS', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        host: req.headers.host,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (req.url === '/redir') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, echoedHost: req.headers.host }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    // RFC 2606 .invalid domain CANNOT resolve in OS DNS — proves socket connected directly to pinned 127.0.0.1
    const url = new URL(`http://dns-pin-proof.invalid:${port}/echo?x=1`);
    const resp = await requestWithPinnedIp(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hello: 'pinned' }),
      },
      { address: '127.0.0.1', family: 4 },
      5000,
    );
    assert.equal(resp.status, 200);
    const json = await resp.json();
    assert.equal(json.ok, true);
    assert.equal(json.echoedHost, `dns-pin-proof.invalid:${port}`);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].body, '{"hello":"pinned"}');

    // Redirect is NOT followed automatically
    const redirResp = await requestWithPinnedIp(
      new URL(`http://dns-pin-proof.invalid:${port}/redir`),
      { method: 'GET' },
      { address: '127.0.0.1', family: 4 },
      5000,
    );
    assert.equal(redirResp.status, 302);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('fetchJsonWithTimeout pins validated DNS IP into https.request lookup & SNI (defeating DNS-rebinding TOCTOU)', async () => {
  const prevSkipDns = process.env.CONNECTOR_SDK_SKIP_DNS;
  delete process.env.CONNECTOR_SDK_SKIP_DNS;

  let dnsCalls = 0;
  let capturedOptions = null;
  const origHttpsRequest = https.request;

  https.request = (options, cb) => {
    capturedOptions = options;
    const req = new EventEmitter();
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.statusMessage = 'OK';
      res.headers = { 'content-type': 'application/json' };
      res.pause = () => {};
      res.resume = () => {};
      res.destroy = () => {};
      cb(res);
      queueMicrotask(() => {
        res.emit('data', Buffer.from(JSON.stringify({ pinned: true }), 'utf8'));
        res.emit('end');
      });
    };
    return req;
  };

  try {
    const result = await fetchJsonWithTimeout(
      'https://api.uniuni.com./v1/rates',
      { method: 'GET' },
      5000,
      ['uniuni.com'],
      MAX_JSON_BYTES,
      {
        dnsLookupFn: async () => {
          dnsCalls += 1;
          // Simulate DNS rebinding: 1st call returns public IP, 2nd call would return metadata IP
          return dnsCalls === 1
            ? [{ address: '93.184.216.34', family: 4 }]
            : [{ address: '169.254.169.254', family: 4 }];
        },
      },
    );

    assert.equal(result.status, 200);
    assert.deepEqual(result.data, { pinned: true });
    assert.equal(dnsCalls, 1, 'DNS lookup must run exactly once before socket pinning');
    assert.equal(capturedOptions.servername, 'api.uniuni.com', 'TLS SNI must strip trailing dot');
    assert.equal(typeof capturedOptions.lookup, 'function');

    // Verify custom lookup returns pinned IP in both single and { all: true } modes
    const singleResolved = await new Promise((resolve, reject) => {
      capturedOptions.lookup('api.uniuni.com', {}, (err, address, family) =>
        err ? reject(err) : resolve({ address, family }),
      );
    });
    assert.deepEqual(singleResolved, { address: '93.184.216.34', family: 4 });

    const allResolved = await new Promise((resolve, reject) => {
      capturedOptions.lookup('api.uniuni.com', { all: true }, (err, records) =>
        err ? reject(err) : resolve(records),
      );
    });
    assert.deepEqual(allResolved, [{ address: '93.184.216.34', family: 4 }]);
  } finally {
    https.request = origHttpsRequest;
    if (prevSkipDns === undefined) delete process.env.CONNECTOR_SDK_SKIP_DNS;
    else process.env.CONNECTOR_SDK_SKIP_DNS = prevSkipDns;
  }
});

test('fetchJsonWithTimeout and fetchBinaryWithTimeout decompress gzip/br/stacked responses and abort gzip-bombs on decompressed byte limit', async () => {
  const prevSkipDns = process.env.CONNECTOR_SDK_SKIP_DNS;
  delete process.env.CONNECTOR_SDK_SKIP_DNS;

  const gzipPayload = gzipSync(
    Buffer.from(JSON.stringify({ ok: true, marketplace: 'amazon-sp-api', compressed: true }), 'utf8'),
  );
  const brPayload = brotliCompressSync(
    Buffer.from(JSON.stringify({ ok: true, codec: 'br' }), 'utf8'),
  );
  const stackedPayload = gzipSync(
    deflateSync(Buffer.from(JSON.stringify({ ok: true, stacked: true }), 'utf8')),
  );
  // ~350 bytes compressed, 256 KB decompressed -> triggers maxBytes=4096 even though wire Content-Length < 4096
  const gzipBomb = gzipSync(Buffer.alloc(256 * 1024, 0x42));
  assert.ok(gzipBomb.byteLength < 4096);

  const server = http.createServer((req, res) => {
    if (req.url === '/v1/gzip-json') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'Content-Length': String(gzipPayload.byteLength),
      });
      res.end(gzipPayload);
      return;
    }
    if (req.url === '/v1/br-json') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Encoding': 'br',
        'Content-Length': String(brPayload.byteLength),
      });
      res.end(brPayload);
      return;
    }
    if (req.url === '/v1/stacked-json') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Encoding': 'deflate, gzip',
        'Content-Length': String(stackedPayload.byteLength),
      });
      res.end(stackedPayload);
      return;
    }
    if (req.url === '/v1/gzip-bomb') {
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Encoding': 'gzip',
        'Content-Length': String(gzipBomb.byteLength),
      });
      res.end(gzipBomb);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  // Route pinned https.request calls through the real local http test server while exercising real zlib decompression & cancel()
  const origHttpsRequest = https.request;
  https.request = (options, cb) =>
    http.request(
      {
        protocol: 'http:',
        hostname: '127.0.0.1',
        port,
        path: options.path,
        method: options.method,
        headers: options.headers,
        signal: options.signal,
      },
      cb,
    );

  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
  try {
    const gzRes = await fetchJsonWithTimeout(
      'https://api.uniuni.com/v1/gzip-json',
      { method: 'GET' },
      5000,
      ['uniuni.com'],
      MAX_JSON_BYTES,
      { dnsLookupFn: publicDns },
    );
    assert.equal(gzRes.status, 200);
    assert.equal(gzRes.headers.get('content-encoding'), null);
    assert.equal(gzRes.headers.get('content-length'), null);
    assert.deepEqual(gzRes.data, { ok: true, marketplace: 'amazon-sp-api', compressed: true });

    const brRes = await fetchJsonWithTimeout(
      'https://api.uniuni.com/v1/br-json',
      { method: 'GET' },
      5000,
      ['uniuni.com'],
      MAX_JSON_BYTES,
      { dnsLookupFn: publicDns },
    );
    assert.equal(brRes.headers.get('content-encoding'), null);
    assert.deepEqual(brRes.data, { ok: true, codec: 'br' });

    const stackedRes = await fetchJsonWithTimeout(
      'https://api.uniuni.com/v1/stacked-json',
      { method: 'GET' },
      5000,
      ['uniuni.com'],
      MAX_JSON_BYTES,
      { dnsLookupFn: publicDns },
    );
    assert.deepEqual(stackedRes.data, { ok: true, stacked: true });

    await assert.rejects(
      () =>
        fetchBinaryWithTimeout(
          'https://api.uniuni.com/v1/gzip-bomb',
          { method: 'GET' },
          5000,
          ['uniuni.com'],
          4096,
          { dnsLookupFn: publicDns },
        ),
      /binary payload exceeds 4096 bytes limit/i,
    );
  } finally {
    https.request = origHttpsRequest;
    await new Promise((resolve) => server.close(resolve));
    if (prevSkipDns === undefined) delete process.env.CONNECTOR_SDK_SKIP_DNS;
    else process.env.CONNECTOR_SDK_SKIP_DNS = prevSkipDns;
  }
});
