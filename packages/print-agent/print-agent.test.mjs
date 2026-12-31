import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {
  createPrintAgentServer,
  isAllowedLanIp,
  isAllowedLanPrinterHost,
  isAllowedTcpPort,
  isLoopbackOrigin,
  isValidAgentToken,
  parseAllowedPorts,
  parseTcpEndpoint,
  sendToOsSpooler,
  validateOsPrinterName,
  WINDOWS_PDF_NOT_SUPPORTED_CODE,
} from './index.mjs';

async function withServer(options, fn) {
  const agent = createPrintAgentServer(options);
  await new Promise((resolve) => agent.listen(0, '127.0.0.1', resolve));
  const agentPort = agent.address().port;
  const baseUrl = `http://127.0.0.1:${agentPort}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => agent.close(resolve));
  }
}

test('parseTcpEndpoint, isAllowedLanIp, and isAllowedLanPrinterHost allow RFC1918/ULA/loopback and block public/CGNAT/metadata IPs', () => {
  assert.deepEqual(parseTcpEndpoint('192.168.1.50:9100'), { host: '192.168.1.50', port: 9100 });
  assert.deepEqual(parseTcpEndpoint('http://10.0.0.25:9100/raw'), { host: '10.0.0.25', port: 9100 });
  assert.deepEqual(parseTcpEndpoint('172.16.5.9'), { host: '172.16.5.9', port: 9100 });

  assert.equal(isAllowedLanPrinterHost('127.0.0.1'), true);
  assert.equal(isAllowedLanPrinterHost('192.168.1.50'), true);
  assert.equal(isAllowedLanPrinterHost('10.20.30.40'), true);
  assert.equal(isAllowedLanPrinterHost('172.20.1.5'), true);
  assert.equal(isAllowedLanIp('::1'), true);
  assert.equal(isAllowedLanIp('fd12:3456:789a::1'), true);
  assert.equal(isAllowedLanIp('::ffff:192.168.1.20'), true);

  // Must block cloud metadata, CGNAT, link-local IPv6, IPv4-mapped public/metadata, & public IPs
  assert.equal(isAllowedLanPrinterHost('169.254.169.254'), false);
  assert.equal(isAllowedLanPrinterHost('100.64.0.1'), false);
  assert.equal(isAllowedLanPrinterHost('8.8.8.8'), false);
  assert.equal(isAllowedLanPrinterHost('evil.example.com'), false);
  assert.equal(isAllowedLanIp('fe80::1'), false);
  assert.equal(isAllowedLanIp('fc::1'), false);
  assert.equal(isAllowedLanIp('::ffff:169.254.169.254'), false);
  assert.equal(isAllowedLanIp('::ffff:8.8.8.8'), false);
});

test('parseAllowedPorts and isAllowedTcpPort enforce default 9100-9109 and support custom ranges/lists', () => {
  const defaults = parseAllowedPorts(undefined);
  assert.equal(isAllowedTcpPort(9100, defaults), true);
  assert.equal(isAllowedTcpPort(9109, defaults), true);
  assert.equal(isAllowedTcpPort(9110, defaults), false);
  assert.equal(isAllowedTcpPort(5432, defaults), false);
  assert.equal(isAllowedTcpPort(6379, defaults), false);

  const custom = parseAllowedPorts('9100-9109,9110, 19105');
  assert.equal(isAllowedTcpPort(9100, custom), true);
  assert.equal(isAllowedTcpPort(9110, custom), true);
  assert.equal(isAllowedTcpPort(19105, custom), true);
  assert.equal(isAllowedTcpPort(6379, custom), false);
});

test('Print agent delivers raw ZPL bytes over loopback TCP, enforces timingSafeEqual token, and blocks non-allowlisted ports', async () => {
  const receivedChunks = [];
  const mockPrinter = net.createServer((socket) => {
    socket.on('data', (chunk) => receivedChunks.push(chunk));
  });
  await new Promise((resolve) => mockPrinter.listen(0, '127.0.0.1', resolve));
  const printerPort = mockPrinter.address().port;

  assert.equal(isValidAgentToken('secret-desk-1', 'secret-desk-1'), true);
  assert.equal(isValidAgentToken('short', 'secret-desk-1'), false);
  assert.equal(isValidAgentToken('secret-desk-2', 'secret-desk-1'), false);
  assert.equal(isValidAgentToken('', ''), true);

  try {
    await withServer(
      { token: 'secret-desk-1', allowedPorts: `9100-9109,${printerPort}` },
      async (baseUrl) => {
        // Health check works without token
        const healthRes = await fetch(`${baseUrl}/health`);
        assert.equal(healthRes.status, 200);
        const health = await healthRes.json();
        assert.equal(health.ok, true);
        assert.equal(health.tokenRequired, true);

        // Missing token rejected with 401
        const unauthRes = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: `127.0.0.1:${printerPort}` }),
        });
        assert.equal(unauthRes.status, 401);

        // Wrong token (different length and same length) rejected with 401 via timingSafeEqual
        for (const badToken of ['wrong', 'secret-desk-2']) {
          const badRes = await fetch(`${baseUrl}/print`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Print-Agent-Token': badToken },
            body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: `127.0.0.1:${printerPort}` }),
          });
          assert.equal(badRes.status, 401);
        }

        // Public/metadata IP rejected with 403
        const ssrfRes = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Print-Agent-Token': 'secret-desk-1' },
          body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: '169.254.169.254:80' }),
        });
        assert.equal(ssrfRes.status, 403);

        // Non-printer ports (:6379 Redis, :5432 Postgres) rejected with 403
        for (const blockedPort of [6379, 5432]) {
          const blockedPortRes = await fetch(`${baseUrl}/print`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Print-Agent-Token': 'secret-desk-1' },
            body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: `127.0.0.1:${blockedPort}` }),
          });
          assert.equal(blockedPortRes.status, 403);
          const blockedJson = await blockedPortRes.json();
          assert.match(blockedJson.error, /port/i);
        }

        // Valid ZPL sent cleanly to allowlisted loopback TCP thermal printer
        const zpl = '^XA^FO40,30^FDCHERRY-TEST-LABEL^FS^XZ\n';
        const printRes = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Print-Agent-Token': 'secret-desk-1' },
          body: JSON.stringify({ format: 'ZPL', payload: zpl, endpoint: `127.0.0.1:${printerPort}` }),
        });
        assert.equal(printRes.status, 200);
        const printJson = await printRes.json();
        assert.equal(printJson.ok, true);
        assert.equal(printJson.mode, 'RAW_TCP');
        assert.equal(printJson.bytesWritten, Buffer.byteLength(zpl, 'utf8'));

        await new Promise((r) => setTimeout(r, 30));
        assert.equal(Buffer.concat(receivedChunks).toString('utf8'), zpl);
      },
    );
  } finally {
    await new Promise((resolve) => mockPrinter.close(resolve));
  }
});

test('PRINT_AGENT_TOKEN is optional by default and custom PRINT_AGENT_ALLOWED_PORTS env works', async () => {
  const prevPorts = process.env.PRINT_AGENT_ALLOWED_PORTS;
  const prevToken = process.env.PRINT_AGENT_TOKEN;
  process.env.PRINT_AGENT_ALLOWED_PORTS = '9100-9109,9125';
  delete process.env.PRINT_AGENT_TOKEN;

  const sent = [];
  try {
    await withServer(
      {
        sendRawTcp: async (host, port, buffer) => {
          sent.push({ host, port, bytes: buffer.length });
          return { bytesWritten: buffer.length };
        },
      },
      async (baseUrl) => {
        const health = await (await fetch(`${baseUrl}/health`)).json();
        assert.equal(health.tokenRequired, false);
        assert.equal(health.allowedPorts, '9100-9109,9125');

        // Custom port 9125 allowed without token
        const okRes = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: '192.168.1.50:9125' }),
        });
        assert.equal(okRes.status, 200);
        assert.deepEqual(sent, [{ host: '192.168.1.50', port: 9125, bytes: 6 }]);

        // Non-allowlisted port 6379 still rejected
        const badRes = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: '192.168.1.50:6379' }),
        });
        assert.equal(badRes.status, 403);
      },
    );
  } finally {
    if (prevPorts === undefined) delete process.env.PRINT_AGENT_ALLOWED_PORTS;
    else process.env.PRINT_AGENT_ALLOWED_PORTS = prevPorts;
    if (prevToken === undefined) delete process.env.PRINT_AGENT_TOKEN;
    else process.env.PRINT_AGENT_TOKEN = prevToken;
  }
});

test('Access-Control-Allow-Private-Network is sent ONLY to allowed origins and never to untrusted origins', async () => {
  await withServer({}, async (baseUrl) => {
    // Disallowed origin on OPTIONS preflight must NOT receive PNA or ACAO headers
    const evilPreflight = await fetch(`${baseUrl}/print`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example.com',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(evilPreflight.status, 403);
    assert.equal(evilPreflight.headers.get('access-control-allow-private-network'), null);
    assert.equal(evilPreflight.headers.get('access-control-allow-origin'), null);

    // Disallowed origin on GET /health must NOT receive PNA or ACAO headers
    const evilGet = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(evilGet.status, 403);
    assert.equal(evilGet.headers.get('access-control-allow-private-network'), null);
    assert.equal(evilGet.headers.get('access-control-allow-origin'), null);

    // Allowed localhost origin on OPTIONS preflight receives PNA + ACAO + 204
    const localPreflight = await fetch(`${baseUrl}/print`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(localPreflight.status, 204);
    assert.equal(localPreflight.headers.get('access-control-allow-private-network'), 'true');
    assert.equal(localPreflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  });
});

test('.local and .lan hostnames are DNS-verified and rejected when resolving to public, CGNAT, or metadata IPs', async () => {
  const dnsMap = new Map([
    ['evil-rebind.local', [{ address: '8.8.8.8', family: 4 }]],
    ['meta-rebind.lan', [{ address: '169.254.169.254', family: 4 }]],
    ['cgnat.local', [{ address: '100.64.10.2', family: 4 }]],
    [
      'mixed-records.local',
      [
        { address: '192.168.1.50', family: 4 },
        { address: '1.1.1.1', family: 4 },
      ],
    ],
    ['zebra-desk1.local', [{ address: '192.168.1.55', family: 4 }]],
  ]);

  const dialed = [];
  await withServer(
    {
      dnsLookup: async (host) => {
        const res = dnsMap.get(host);
        if (!res) throw new Error('ENOTFOUND');
        return res;
      },
      sendRawTcp: async (host, port, buf) => {
        dialed.push({ host, port, bytes: buf.length });
        return { bytesWritten: buf.length };
      },
    },
    async (baseUrl) => {
      for (const badHost of ['evil-rebind.local', 'meta-rebind.lan', 'cgnat.local', 'mixed-records.local']) {
        const res = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: `${badHost}:9100` }),
        });
        assert.equal(res.status, 403, `${badHost} must be rejected`);
        const json = await res.json();
        assert.match(json.error, /disallowed non-LAN IP/i);
      }
      assert.equal(dialed.length, 0);

      // Valid .local resolving strictly to RFC1918 succeeds and connects to verified resolved IP
      const okRes = await fetch(`${baseUrl}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: 'zebra-desk1.local:9100' }),
      });
      assert.equal(okRes.status, 200);
      assert.deepEqual(dialed, [{ host: '192.168.1.55', port: 9100, bytes: 6 }]);
    },
  );
});

test('Windows OS spooler fails fast with HTTP 422 WINDOWS_PDF_NOT_SUPPORTED for PDF payloads', async () => {
  let spoolerCalled = false;
  await withServer(
    {
      platform: 'win32',
      sendToOsSpooler: async (_name, buf) => {
        spoolerCalled = true;
        return { bytesWritten: buf.length };
      },
    },
    async (baseUrl) => {
      const pdfRes = await fetch(`${baseUrl}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: 'PDF',
          encoding: 'base64',
          payload: Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8').toString('base64'),
          printerName: 'Zebra-ZD421',
        }),
      });
      assert.equal(pdfRes.status, 422);
      const json = await pdfRes.json();
      assert.equal(json.ok, false);
      assert.equal(json.code, WINDOWS_PDF_NOT_SUPPORTED_CODE);
      assert.match(json.error, /Windows raw spooler does not support binary PDF/i);
      assert.equal(spoolerCalled, false);

      // ZPL via Windows spooler is still forwarded normally
      const zplRes = await fetch(`${baseUrl}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: 'ZPL',
          payload: '^XA^XZ',
          printerName: 'Zebra-ZD421',
        }),
      });
      assert.equal(zplRes.status, 200);
      assert.equal(spoolerCalled, true);
    },
  );
});

function rawHttpPost(baseUrl, pathName, headers, bodyChunks, { endImmediately = true } = {}) {
  const u = new URL(pathName, baseUrl);
  return new Promise((resolve, reject) => {
    let gotResponse = false;
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method: 'POST',
        headers,
      },
      (res) => {
        gotResponse = true;
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (!req.destroyed) req.destroy();
          resolve({ status: res.statusCode, headers: res.headers, raw, json: JSON.parse(raw) });
        });
      },
    );
    req.on('error', (err) => {
      if (gotResponse && (err.code === 'ECONNRESET' || err.code === 'EPIPE')) return;
      reject(err);
    });

    let idx = 0;
    const pump = () => {
      if (req.destroyed || gotResponse) return;
      if (idx >= bodyChunks.length) {
        if (endImmediately && !req.destroyed) req.end();
        return;
      }
      const ok = req.write(bodyChunks[idx]);
      idx += 1;
      if (ok) setImmediate(pump);
      else req.once('drain', pump);
    };
    pump();
  });
}

test('isLoopbackOrigin strictly matches loopback origins and non-loopback POST /print fails closed with 401 before body read', async () => {
  assert.equal(isLoopbackOrigin('http://localhost:5173'), true);
  assert.equal(isLoopbackOrigin('https://127.0.0.1:8443'), true);
  assert.equal(isLoopbackOrigin('http://[::1]:5173'), true);
  assert.equal(isLoopbackOrigin('http://192.168.1.50:8080'), false);
  assert.equal(isLoopbackOrigin('https://wms.lan'), false);
  assert.equal(isLoopbackOrigin('http://localhost.:5173'), false);
  assert.equal(isLoopbackOrigin('ftp://localhost:21'), false);
  assert.equal(isLoopbackOrigin(''), false);

  const sent = [];
  // Unset token: non-loopback LAN and .lan origins must fail closed with 401 BEFORE reading body
  await withServer(
    {
      token: '',
      sendRawTcp: async (host, port, buf) => {
        sent.push({ host, port, bytes: buf.length });
        return { bytesWritten: buf.length };
      },
    },
    async (baseUrl) => {
      for (const lanOrigin of ['http://192.168.1.50:8080', 'https://wms.lan']) {
        // Malformed JSON body must still return 401 (proving auth ran BEFORE readJsonBody)
        const malformedRes = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: { Origin: lanOrigin, 'Content-Type': 'application/json' },
          body: '{not-valid-json',
        });
        assert.equal(malformedRes.status, 401, `${lanOrigin} malformed body must get 401`);
        const malformedJson = await malformedRes.json();
        assert.equal(malformedJson.ok, false);
        assert.match(malformedJson.error, /PRINT_AGENT_TOKEN is required for non-loopback origins/);

        // Oversized >10 MB body must also return 401 (NOT 413), proving auth ran BEFORE body read
        const hugeRes = await rawHttpPost(
          baseUrl,
          '/print',
          {
            Origin: lanOrigin,
            'Content-Type': 'application/json',
            'Content-Length': String(11 * 1024 * 1024),
          },
          [Buffer.alloc(64 * 1024, 0x41)],
          { endImmediately: false },
        );
        assert.equal(hugeRes.status, 401, `${lanOrigin} oversized body must get 401 before body read`);
        assert.equal(hugeRes.json.ok, false);
      }

      // Loopback origin continues zero-config operation when PRINT_AGENT_TOKEN is unset
      const loopbackRes = await fetch(`${baseUrl}/print`, {
        method: 'POST',
        headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: '192.168.1.50:9100' }),
      });
      assert.equal(loopbackRes.status, 200);
      assert.equal(sent.length, 1);
    },
  );

  // Configured token: non-loopback origin succeeds with valid token and fails closed 401 before body read otherwise
  await withServer(
    {
      token: 'lan-secret-token',
      sendRawTcp: async (_host, _port, buf) => ({ bytesWritten: buf.length }),
    },
    async (baseUrl) => {
      const okLan = await fetch(`${baseUrl}/print`, {
        method: 'POST',
        headers: {
          Origin: 'http://192.168.1.50:8080',
          'Content-Type': 'application/json',
          'X-Print-Agent-Token': 'lan-secret-token',
        },
        body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: '192.168.1.50:9100' }),
      });
      assert.equal(okLan.status, 200);

      for (const hdrs of [
        { Origin: 'http://192.168.1.50:8080', 'Content-Type': 'application/json' },
        { Origin: 'https://wms.lan', 'Content-Type': 'application/json', 'X-Print-Agent-Token': 'wrong-token' },
      ]) {
        // Malformed body must still receive 401 (not 400), proving token check precedes readJsonBody
        const res = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: hdrs,
          body: '{broken-json',
        });
        assert.equal(res.status, 401);
        const json = await res.json();
        assert.equal(json.ok, false);
      }
    },
  );
});

test('sendToOsSpooler rejects UNC paths, slashes, leading hyphens, and control/NUL chars with 400 while preserving legitimate printer names', async () => {
  const rejected = [
    '',
    '   ',
    'a'.repeat(129),
    '\\\\169.254.169.254\\share',
    '//server/p',
    'foo\\bar',
    'foo/bar',
    '-o',
    '-dEvil',
    'Zebra\x00Null',
    'Zebra\nNewline',
    'Zebra\rCR',
    'Zebra\tTab',
    'Zebra\x1bEsc',
    'Zebra\x7fDel',
  ];

  for (const badName of rejected) {
    assert.throws(
      () => validateOsPrinterName(badName),
      (err) => err instanceof Error && err.statusCode === 400,
      `validateOsPrinterName should reject ${JSON.stringify(badName)}`,
    );
    await assert.rejects(
      () => sendToOsSpooler(badName, Buffer.from('^XA^XZ'), 'ZPL', 'linux', async () => ({})),
      (err) => err instanceof Error && err.statusCode === 400,
      `sendToOsSpooler should reject ${JSON.stringify(badName)} with statusCode 400`,
    );
  }

  // Legitimate printer names with spaces, parentheses, Unicode/Chinese, and internal hyphens must pass
  const execCalls = [];
  const fakeExecFile = async (bin, args) => {
    execCalls.push({ bin, args });
    return { stdout: '', stderr: '' };
  };
  for (const goodName of ['Zebra ZD421 (Packing-1)', '佳博热敏打印机-2号', 'Brother QL-800']) {
    assert.equal(validateOsPrinterName(goodName), goodName);
    const res = await sendToOsSpooler(goodName, Buffer.from('^XA^XZ'), 'ZPL', 'linux', fakeExecFile);
    assert.equal(res.bytesWritten, 6);
  }
  assert.equal(execCalls.length, 3);
  assert.equal(execCalls[0].args[1], 'Zebra ZD421 (Packing-1)');
  assert.equal(execCalls[1].args[1], '佳博热敏打印机-2号');
  assert.equal(execCalls[2].args[1], 'Brother QL-800');

  // Also verify HTTP POST /print rejects UNC/slash/flag printerName with HTTP 400
  await withServer(
    {
      platform: 'win32',
      sendToOsSpooler: async () => {
        throw new Error('should never invoke spooler for invalid printerName');
      },
    },
    async (baseUrl) => {
      for (const badName of ['\\\\169.254.169.254\\share', '//server/p', 'foo\\bar', '-o']) {
        const res = await fetch(`${baseUrl}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', printerName: badName }),
        });
        assert.equal(res.status, 400, `HTTP /print must return 400 for ${badName}`);
        const json = await res.json();
        assert.equal(json.ok, false);
      }
    },
  );
});

test('Oversized >10 MB payload returns clean HTTP 413 JSON for both Content-Length and chunked streaming requests', async () => {
  await withServer(
    {
      sendRawTcp: async (_host, _port, buf) => ({ bytesWritten: buf.length }),
    },
    async (baseUrl) => {
      const oversizeBytes = Math.floor(10.5 * 1024 * 1024);
      const chunkSize = 256 * 1024;
      const chunkBuf = Buffer.alloc(chunkSize, 0x41);
      const chunkCount = Math.ceil(oversizeBytes / chunkSize);
      const chunks = Array.from({ length: chunkCount }, () => chunkBuf);
      const exactLen = chunkCount * chunkSize;

      // 1) With explicit Content-Length (> 10 MB): immediate 413 JSON flush
      const resWithLength = await rawHttpPost(
        baseUrl,
        '/print',
        {
          'Content-Type': 'application/json',
          'Content-Length': String(exactLen),
        },
        [chunkBuf],
        { endImmediately: false },
      );
      assert.equal(resWithLength.status, 413);
      assert.equal(resWithLength.json.ok, false);
      assert.match(resWithLength.json.error, /Payload too large/i);

      // 2) Full 10.5 MB payload via standard fetch() (with Content-Length): clean 413 JSON flush
      const fetchBigRes = await fetch(`${baseUrl}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'A'.repeat(oversizeBytes),
      });
      assert.equal(fetchBigRes.status, 413);
      const fetchBigJson = await fetchBigRes.json();
      assert.equal(fetchBigJson.ok, false);
      assert.match(fetchBigJson.error, /Payload too large/i);

      // 3) Chunked transfer encoding (no Content-Length, streaming > 10.5 MB): clean 413 JSON flush (no ECONNRESET)
      const resChunked = await rawHttpPost(
        baseUrl,
        '/print',
        {
          'Content-Type': 'application/json',
          'Transfer-Encoding': 'chunked',
        },
        chunks,
      );
      assert.equal(resChunked.status, 413);
      assert.equal(resChunked.json.ok, false);
      assert.match(resChunked.json.error, /Payload too large/i);
    },
  );
});
