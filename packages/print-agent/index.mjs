#!/usr/bin/env node
/**
 * Cherry Local Print Agent (PRD-403)
 * Zero-dependency localhost bridge forwarding ZPL/RAW/PDF payloads from the browser
 * to LAN thermal printers (TCP :9100-9109 by default) or OS raw print queues (CUPS `lp` / Windows spooler).
 *
 * Security invariants:
 * - Binds strictly to 127.0.0.1 (never exposed to LAN/WAN).
 * - Validates CORS Origin against localhost/127.0.0.1 or explicit PRINT_AGENT_ALLOWED_ORIGINS.
 * - Scopes Access-Control-Allow-Private-Network strictly to allowed origins.
 * - Enforces PRINT_AGENT_TOKEN (`X-Print-Agent-Token`, crypto.timingSafeEqual) before body reads;
 *   non-loopback origins fail closed with 401 when PRINT_AGENT_TOKEN is unset.
 * - Raw TCP target hosts are DNS-verified to private RFC1918 / loopback / IPv6-ULA LAN IPs only (prevents SSRF).
 * - Raw TCP target ports are restricted to 9100-9109 by default (configurable via PRINT_AGENT_ALLOWED_PORTS).
 * - OS spooler validates printerName strictly (blocks UNC/path/flag/control chars), uses execFile argument arrays only (zero shell interpolation), and fails fast on Windows PDF.
 */
import crypto from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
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
const DEFAULT_ALLOWED_PORT_RANGES = Object.freeze([{ min: 9100, max: 9109 }]);

export const WINDOWS_PDF_NOT_SUPPORTED_CODE = 'WINDOWS_PDF_NOT_SUPPORTED';
export const WINDOWS_PDF_NOT_SUPPORTED_ERROR =
  'Windows raw spooler does not support binary PDF; use browser print fallback or TCP ZPL :9100';

export function isAllowedLanIp(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const trimmed = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!trimmed) return false;

  const ipType = net.isIP(trimmed);
  if (ipType === 4) {
    const parts = trimmed.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return false;
    }
    const [a, b] = parts;
    // Allow loopback (127.0.0.0/8) and RFC1918 private LAN ranges only;
    // explicitly reject 169.254.x.x metadata, 100.64.0.0/10 CGNAT, and public IPs.
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }

  if (ipType === 6) {
    if (trimmed === '::1') return true;
    if (trimmed.startsWith('::ffff:')) {
      const tail = trimmed.slice('::ffff:'.length);
      if (net.isIP(tail) === 4) {
        return isAllowedLanIp(tail);
      }
      const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isAllowedLanIp(dotted);
      }
      return false;
    }
    // Allow IPv6 unique local (fc00::/7) only; reject link-local (fe80::/10) and global unicast.
    const firstGroup = trimmed.split(':')[0];
    if (firstGroup.length === 4) {
      const firstVal = parseInt(firstGroup, 16);
      if ((firstVal & 0xfe00) === 0xfc00) return true;
    }
    return false;
  }

  return false;
}

export function isAllowedLanPrinterHost(host) {
  if (!host || typeof host !== 'string') return false;
  const trimmed = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!trimmed) return false;
  if (trimmed === 'localhost' || trimmed === '::1') return true;
  if (trimmed.endsWith('.local') || trimmed.endsWith('.lan')) return true;
  return isAllowedLanIp(trimmed);
}

export async function resolveAndVerifyLanPrinterHost(host, lookupFn = dnsLookup) {
  const trimmed = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!isAllowedLanPrinterHost(trimmed)) {
    throw Object.assign(
      new Error(
        `Blocked non-LAN printer host "${trimmed}". Only RFC1918 private LAN, IPv6 ULA, or localhost addresses are allowed.`,
      ),
      { statusCode: 403 },
    );
  }

  const literalType = net.isIP(trimmed);
  if (literalType !== 0) {
    return { host: trimmed, resolvedAddress: trimmed, family: literalType };
  }

  let records;
  try {
    records = await lookupFn(trimmed, { all: true });
  } catch (err) {
    throw Object.assign(
      new Error(`DNS lookup failed for printer host "${trimmed}": ${err instanceof Error ? err.message : String(err)}`),
      { statusCode: 403 },
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw Object.assign(
      new Error(`DNS lookup returned no addresses for printer host "${trimmed}"`),
      { statusCode: 403 },
    );
  }

  for (const rec of records) {
    const addr = typeof rec === 'string' ? rec : rec?.address;
    if (!addr || !isAllowedLanIp(addr)) {
      throw Object.assign(
        new Error(
          `Blocked printer host "${trimmed}": DNS resolved to disallowed non-LAN IP "${addr ?? 'unknown'}"`,
        ),
        { statusCode: 403 },
      );
    }
  }

  const first = records[0];
  const resolvedAddress = typeof first === 'string' ? first : first.address;
  const family = (typeof first === 'object' && first?.family) || net.isIP(resolvedAddress);
  return { host: trimmed, resolvedAddress, family };
}

export function parseAllowedPorts(spec) {
  if (spec === undefined || spec === null) {
    return [...DEFAULT_ALLOWED_PORT_RANGES];
  }
  const tokens = Array.isArray(spec)
    ? spec.flatMap((item) => String(item ?? '').split(','))
    : String(spec).split(',');
  const cleaned = tokens.map((t) => t.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return [...DEFAULT_ALLOWED_PORT_RANGES];
  }

  const ranges = [];
  for (const token of cleaned) {
    if (token.includes('-')) {
      const parts = token.split('-').map((p) => p.trim());
      if (parts.length !== 2) continue;
      const start = Number(parts[0]);
      const end = Number(parts[1]);
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 1 &&
        end <= 65535 &&
        start <= end
      ) {
        ranges.push({ min: start, max: end });
      }
    } else {
      const port = Number(token);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) {
        ranges.push({ min: port, max: port });
      }
    }
  }
  return ranges;
}

export function isAllowedTcpPort(port, allowedRanges = DEFAULT_ALLOWED_PORT_RANGES) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  return allowedRanges.some((r) => port >= r.min && port <= r.max);
}

function formatAllowedPorts(ranges) {
  return ranges.map((r) => (r.min === r.max ? String(r.min) : `${r.min}-${r.max}`)).join(',');
}

export function isValidAgentToken(provided, expected) {
  if (!expected) return true;
  if (typeof provided !== 'string' || !provided) return false;
  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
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

export function validateOsPrinterName(printerName) {
  if (typeof printerName !== 'string') {
    throw Object.assign(new Error('Invalid printerName for OS spooler'), { statusCode: 400 });
  }
  // Reject any ASCII control characters (including NUL, CR, LF, TAB) or DEL before trimming.
  if (/[\x00-\x1f\x7f]/.test(printerName)) {
    throw Object.assign(new Error('Invalid printerName: control characters are not allowed'), {
      statusCode: 400,
    });
  }
  const safeName = printerName.trim();
  if (!safeName || safeName.length > 128) {
    throw Object.assign(new Error('Invalid printerName: must be 1-128 characters'), {
      statusCode: 400,
    });
  }
  if (
    safeName.startsWith('\\\\') ||
    safeName.startsWith('//') ||
    safeName.startsWith('-') ||
    safeName.includes('\\') ||
    safeName.includes('/')
  ) {
    throw Object.assign(
      new Error('Invalid printerName: UNC paths, path separators, and leading hyphens are not allowed'),
      { statusCode: 400 },
    );
  }
  return safeName;
}

export async function sendToOsSpooler(
  printerName,
  buffer,
  format = 'ZPL',
  platform = process.platform,
  execFileFn = execFileAsync,
) {
  const safeName = validateOsPrinterName(printerName);
  const normalizedFormat = String(format ?? 'ZPL').toUpperCase();
  if (platform === 'win32' && normalizedFormat === 'PDF') {
    throw Object.assign(new Error(WINDOWS_PDF_NOT_SUPPORTED_ERROR), {
      statusCode: 422,
      code: WINDOWS_PDF_NOT_SUPPORTED_CODE,
    });
  }
  const ext = normalizedFormat === 'PDF' ? 'pdf' : 'zpl';
  const tmpFile = path.join(os.tmpdir(), `cherry-print-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.${ext}`);
  await fs.writeFile(tmpFile, buffer);
  try {
    if (platform === 'win32') {
      await execFileFn('print', [`/D:${safeName}`, tmpFile], { timeout: 10_000 });
    } else {
      const args = normalizedFormat === 'PDF' ? ['-d', safeName, tmpFile] : ['-d', safeName, '-o', 'raw', tmpFile];
      await execFileFn('lp', args, { timeout: 10_000 });
    }
    return { bytesWritten: buffer.length };
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
}

export function isLoopbackOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function isOriginAllowed(origin, extraAllowed) {
  if (!origin) return true; // non-browser curl / health probe
  if (extraAllowed.has('*') || extraAllowed.has(origin)) return true;
  if (isLoopbackOrigin(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    // Allow private LAN warehouse servers (e.g. NAS http://192.168.1.50:8080)
    return isAllowedLanPrinterHost(u.hostname);
  } catch {
    return false;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    const declaredLength =
      contentLengthHeader !== undefined ? Number(contentLengthHeader) : NaN;
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      req.resume();
      reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
      return;
    }

    const chunks = [];
    let total = 0;
    let settled = false;
    let tooLarge = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        fail(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled || tooLarge) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => fail(err));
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
  const allowedPortRanges = parseAllowedPorts(
    options.allowedPorts !== undefined ? options.allowedPorts : process.env.PRINT_AGENT_ALLOWED_PORTS,
  );
  const platform = options.platform ?? process.platform;
  const lookupFn = options.dnsLookup ?? dnsLookup;
  const tcpSender = options.sendRawTcp ?? sendRawTcp;
  const spoolerSender = options.sendToOsSpooler ?? ((name, buf, fmt) => sendToOsSpooler(name, buf, fmt, platform));

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const originAllowed = !origin || isOriginAllowed(origin, extraAllowed);

    if (origin && originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Print-Agent-Token');
    }

    if (origin && !originAllowed) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Origin not allowed by Cherry Local Print Agent' }));
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const sendJson = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    const sendJsonAndClose = (status, body) => {
      const payload = JSON.stringify(body);
      const finish = () => {
        if (res.writableEnded) return;
        res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(payload, () => {
          if (!req.destroyed) req.destroy();
        });
      };
      if (req.complete) {
        finish();
        return;
      }
      // Drain unread request bytes (zero buffering) briefly so clients like fetch()/browsers
      // finish flushing without hitting TCP RST before reading the 401/413 JSON response.
      req.resume();
      const timer = setTimeout(finish, 200);
      timer.unref();
      req.once('end', () => {
        clearTimeout(timer);
        finish();
      });
      req.once('error', () => {
        clearTimeout(timer);
        finish();
      });
    };

    if (req.method === 'GET' && req.url === '/health') {
      sendJson(200, {
        ok: true,
        agent: 'cherry-print-agent',
        version: '1.0.0',
        platform,
        capabilities: ['RAW_TCP_9100', 'OS_SPOOLER'],
        allowedPorts: formatAllowedPorts(allowedPortRanges),
        tokenRequired: Boolean(token),
      });
      return;
    }

    // Enforce non-loopback origin fail-closed 401 and token auth STRICTLY BEFORE readJsonBody(req).
    if (origin && !isLoopbackOrigin(origin) && !token) {
      req.resume();
      sendJsonAndClose(401, {
        ok: false,
        error: 'PRINT_AGENT_TOKEN is required for non-loopback origins',
      });
      return;
    }

    if (token) {
      const provided = String(req.headers['x-print-agent-token'] ?? '');
      if (!isValidAgentToken(provided, token)) {
        req.resume();
        sendJsonAndClose(401, {
          ok: false,
          error: 'Unauthorized: missing or invalid X-Print-Agent-Token',
        });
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

        const requestedMode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : '';
        const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
        const hasPrinterName = typeof body.printerName === 'string' && body.printerName.length > 0;

        if (endpoint && requestedMode !== 'spooler') {
          const parsed = parseTcpEndpoint(endpoint);
          if (!parsed) {
            sendJson(400, { ok: false, error: `Invalid TCP printer endpoint: ${endpoint}` });
            return;
          }
          if (!isAllowedLanPrinterHost(parsed.host)) {
            sendJson(403, {
              ok: false,
              error: `Blocked non-LAN printer host "${parsed.host}". Only RFC1918 private LAN, IPv6 ULA, or localhost addresses are allowed.`,
            });
            return;
          }
          if (!isAllowedTcpPort(parsed.port, allowedPortRanges)) {
            sendJson(403, {
              ok: false,
              error: `Blocked non-allowlisted TCP printer port ${parsed.port}. Allowed ports: ${formatAllowedPorts(allowedPortRanges) || 'none'}.`,
            });
            return;
          }
          const verified = await resolveAndVerifyLanPrinterHost(parsed.host, lookupFn);
          const result = await tcpSender(verified.resolvedAddress, parsed.port, buffer);
          sendJson(200, {
            ok: true,
            mode: 'RAW_TCP',
            target: `${parsed.host}:${parsed.port}`,
            bytesWritten: result.bytesWritten,
          });
          return;
        }

        if (hasPrinterName) {
          const safePrinterName = validateOsPrinterName(body.printerName);
          if (platform === 'win32' && format === 'PDF') {
            sendJson(422, {
              ok: false,
              code: WINDOWS_PDF_NOT_SUPPORTED_CODE,
              error: WINDOWS_PDF_NOT_SUPPORTED_ERROR,
            });
            return;
          }
          const result = await spoolerSender(safePrinterName, buffer, format);
          sendJson(200, {
            ok: true,
            mode: 'OS_SPOOLER',
            target: safePrinterName,
            bytesWritten: result.bytesWritten,
          });
          return;
        }

        sendJson(400, { ok: false, error: 'Either endpoint (LAN IP:9100) or printerName (OS queue) is required' });
      } catch (err) {
        const status = err?.statusCode || 500;
        const body = {
          ok: false,
          ...(err?.code ? { code: err.code } : {}),
          error: err instanceof Error ? err.message : String(err),
        };
        if (status === 413) {
          sendJsonAndClose(413, body);
        } else {
          sendJson(status, body);
        }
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
    console.log(`[cherry-print-agent] listening on http://${host}:${port} (LAN TCP :9100-9109 + OS spooler)`);
  });
}
