#!/usr/bin/env node
/**
 * Cherry Local Print Agent (PRD-403)
 * Zero-dependency localhost bridge forwarding ZPL/RAW/PDF payloads from the browser
 * to LAN thermal printers (TCP :9100) or OS raw print queues (CUPS `lp` / Windows spooler).
 *
 * Security invariants:
 * - Binds strictly to 127.0.0.1 (never exposed to LAN/WAN).
 * - Validates CORS Origin against localhost/127.0.0.1 or explicit PRINT_AGENT_ALLOWED_ORIGINS.
 * - Optional shared secret via PRINT_AGENT_TOKEN (`X-Print-Agent-Token`).
 * - Raw TCP target hosts are restricted to private RFC1918 / loopback LAN IPs (prevents SSRF).
 * - OS spooler uses execFile argument arrays only (zero shell interpolation).
 */
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB max label/PDF payload
const TCP_TIMEOUT_MS = 5_000;

export function isAllowedLanPrinterHost(host) {
  if (!host || typeof host !== 'string') return false;
  const trimmed = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!trimmed) return false;
  if (trimmed === 'localhost' || trimmed === '::1') return true;
  if (trimmed.endsWith('.local') || trimmed.endsWith('.lan')) return true;

  const ipType = net.isIP(trimmed);
  if (ipType === 4) {
    const parts = trimmed.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return false;
    }
    const [a, b] = parts;
    // Allow loopback (127.0.0.0/8) and RFC1918 private LAN ranges only; explicitly block 169.254.x.x metadata!
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  if (ipType === 6) {
    // Allow IPv6 unique local (fc00::/7) and loopback (::1) only
    return trimmed === '::1' || trimmed.startsWith('fc') || trimmed.startsWith('fd');
  }
  return false;
}

export function parseTcpEndpoint(rawEndpoint) {
  if (!rawEndpoint || typeof rawEndpoint !== 'string') return null;
  let cleaned = rawEndpoint.trim();
  if (!cleaned) return null;
  cleaned = cleaned.replace(/^(tcp|raw|socket|http|https):\/\//i, '');
  cleaned = cleaned.split('/')[0];
  let host = cleaned;
  let port = 9100;

  if (cleaned.startsWith('[')) {
    const closeIdx = cleaned.indexOf(']');
    if (closeIdx === -1) return null;
    host = cleaned.slice(1, closeIdx);
    const rest = cleaned.slice(closeIdx + 1);
    if (rest.startsWith(':')) port = Number(rest.slice(1));
  } else {
    const colonIdx = cleaned.lastIndexOf(':');
    if (colonIdx > 0) {
      host = cleaned.slice(0, colonIdx);
      port = Number(cleaned.slice(colonIdx + 1));
    }
  }

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return { host, port };
}

export function sendRawTcp(host, port, buffer, timeoutMs = TCP_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve({ bytesWritten: buffer.length });
    };

    socket.setTimeout(timeoutMs);
    socket.once('timeout', () => finish(new Error(`Printer TCP connection timed out (${host}:${port})`)));
    socket.once('error', (err) => finish(err));

    socket.connect(port, host, () => {
      socket.write(buffer, (writeErr) => {
        if (writeErr) {
          finish(writeErr);
          return;
        }
        socket.end(() => finish(null));
      });
    });
  });
}

export async function sendToOsSpooler(printerName, buffer, format = 'ZPL') {
  const safeName = String(printerName ?? '').trim();
  if (!safeName || safeName.length > 128 || /[\r\n\0]/.test(safeName)) {
    throw new Error('Invalid printerName for OS spooler');
  }
  const ext = format === 'PDF' ? 'pdf' : 'zpl';
  const tmpFile = path.join(os.tmpdir(), `cherry-print-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.${ext}`);
  await fs.writeFile(tmpFile, buffer);
  try {
    if (process.platform === 'win32') {
      // Raw send via Windows print spooler or copy to UNC/printer share if configured
      await execFileAsync('print', [`/D:${safeName}`, tmpFile], { timeout: 10_000 });
    } else {
      const args = format === 'PDF' ? ['-d', safeName, tmpFile] : ['-d', safeName, '-o', 'raw', tmpFile];
      await execFileAsync('lp', args, { timeout: 10_000 });
    }
    return { bytesWritten: buffer.length };
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
}

function isOriginAllowed(origin, extraAllowed) {
  if (!origin) return true; // non-browser curl / health probe
  if (extraAllowed.has('*') || extraAllowed.has(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]') return true;
    // Allow private LAN warehouse servers (e.g. NAS http://192.168.1.50:8080)
    return isAllowedLanPrinterHost(u.hostname);
  } catch {
    return false;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createPrintAgentServer(options = {}) {
  const token = options.token ?? process.env.PRINT_AGENT_TOKEN ?? '';
  const extraAllowed = new Set(
    String(options.allowedOrigins ?? process.env.PRINT_AGENT_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const tcpSender = options.sendRawTcp ?? sendRawTcp;
  const spoolerSender = options.sendToOsSpooler ?? sendToOsSpooler;

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && isOriginAllowed(origin, extraAllowed)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Print-Agent-Token');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (origin && !isOriginAllowed(origin, extraAllowed)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Origin not allowed by Cherry Local Print Agent' }));
      return;
    }

    const sendJson = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'GET' && req.url === '/health') {
      sendJson(200, {
        ok: true,
        agent: 'cherry-print-agent',
        version: '1.0.0',
        platform: process.platform,
        capabilities: ['RAW_TCP_9100', 'OS_SPOOLER'],
        tokenRequired: Boolean(token),
      });
      return;
    }

    if (token) {
      const provided = String(req.headers['x-print-agent-token'] ?? '');
      if (provided !== token) {
        sendJson(401, { ok: false, error: 'Unauthorized: missing or invalid X-Print-Agent-Token' });
        return;
      }
    }

    if (req.method === 'POST' && req.url === '/print') {
      try {
        const body = await readJsonBody(req);
        const format = String(body.format ?? 'ZPL').toUpperCase();
        const encoding = String(body.encoding ?? (format === 'PDF' ? 'base64' : 'utf8')).toLowerCase();
        const payload = body.payload;
        if (typeof payload !== 'string' || !payload.length) {
          sendJson(400, { ok: false, error: 'payload must be a non-empty string' });
          return;
        }
        const buffer = Buffer.from(payload, encoding === 'base64' ? 'base64' : 'utf8');
        if (buffer.length === 0) {
          sendJson(400, { ok: false, error: 'Decoded payload is empty' });
          return;
        }

        const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
        const printerName = typeof body.printerName === 'string' ? body.printerName.trim() : '';

        if (endpoint) {
          const parsed = parseTcpEndpoint(endpoint);
          if (!parsed) {
            sendJson(400, { ok: false, error: `Invalid TCP printer endpoint: ${endpoint}` });
            return;
          }
          if (!isAllowedLanPrinterHost(parsed.host)) {
            sendJson(403, {
              ok: false,
              error: `Blocked non-LAN printer host "${parsed.host}". Only RFC1918 private LAN or localhost addresses are allowed.`,
            });
            return;
          }
          const result = await tcpSender(parsed.host, parsed.port, buffer);
          sendJson(200, {
            ok: true,
            mode: 'RAW_TCP',
            target: `${parsed.host}:${parsed.port}`,
            bytesWritten: result.bytesWritten,
          });
          return;
        }

        if (printerName) {
          const result = await spoolerSender(printerName, buffer, format);
          sendJson(200, {
            ok: true,
            mode: 'OS_SPOOLER',
            target: printerName,
            bytesWritten: result.bytesWritten,
          });
          return;
        }

        sendJson(400, { ok: false, error: 'Either endpoint (LAN IP:9100) or printerName (OS queue) is required' });
      } catch (err) {
        const status = err?.statusCode || 500;
        sendJson(status, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    sendJson(404, { ok: false, error: 'Not found' });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PRINT_AGENT_PORT) || 19100;
  const host = '127.0.0.1';
  const server = createPrintAgentServer();
  server.listen(port, host, () => {
    console.log(`[cherry-print-agent] listening on http://${host}:${port} (LAN TCP :9100 + OS spooler)`);
  });
}
