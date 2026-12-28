import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  createPrintAgentServer,
  isAllowedLanPrinterHost,
  parseTcpEndpoint,
} from './index.mjs';

test('parseTcpEndpoint and isAllowedLanPrinterHost allow RFC1918 LAN/loopback and block public/metadata IPs', () => {
  assert.deepEqual(parseTcpEndpoint('192.168.1.50:9100'), { host: '192.168.1.50', port: 9100 });
  assert.deepEqual(parseTcpEndpoint('http://10.0.0.25:9100/raw'), { host: '10.0.0.25', port: 9100 });
  assert.deepEqual(parseTcpEndpoint('172.16.5.9'), { host: '172.16.5.9', port: 9100 });

  assert.equal(isAllowedLanPrinterHost('127.0.0.1'), true);
  assert.equal(isAllowedLanPrinterHost('192.168.1.50'), true);
  assert.equal(isAllowedLanPrinterHost('10.20.30.40'), true);
  assert.equal(isAllowedLanPrinterHost('172.20.1.5'), true);

  // Must block cloud metadata & public IPs
  assert.equal(isAllowedLanPrinterHost('169.254.169.254'), false);
  assert.equal(isAllowedLanPrinterHost('8.8.8.8'), false);
  assert.equal(isAllowedLanPrinterHost('evil.example.com'), false);
});

test('Print agent delivers raw ZPL bytes over loopback TCP :9100 and enforces token & SSRF guard', async () => {
  // 1. Spin up mock thermal printer listening on random loopback TCP port
  const receivedChunks = [];
  const mockPrinter = net.createServer((socket) => {
    socket.on('data', (chunk) => receivedChunks.push(chunk));
  });
  await new Promise((resolve) => mockPrinter.listen(0, '127.0.0.1', resolve));
  const printerPort = mockPrinter.address().port;

  // 2. Spin up Cherry Print Agent with shared token
  const agent = createPrintAgentServer({ token: 'secret-desk-1' });
  await new Promise((resolve) => agent.listen(0, '127.0.0.1', resolve));
  const agentPort = agent.address().port;
  const baseUrl = `http://127.0.0.1:${agentPort}`;

  try {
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

    // Public/metadata IP rejected with 403
    const ssrfRes = await fetch(`${baseUrl}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Print-Agent-Token': 'secret-desk-1' },
      body: JSON.stringify({ format: 'ZPL', payload: '^XA^XZ', endpoint: '169.254.169.254:80' }),
    });
    assert.equal(ssrfRes.status, 403);

    // Valid ZPL sent cleanly to loopback TCP thermal printer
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

    // Give socket end event a tick
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(Buffer.concat(receivedChunks).toString('utf8'), zpl);
  } finally {
    await new Promise((resolve) => agent.close(resolve));
    await new Promise((resolve) => mockPrinter.close(resolve));
  }
});
