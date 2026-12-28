import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';

const DEFAULT_TIMEOUT_MS = 12_000;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    /^fe[89ab][0-9a-f]:/.test(lower)
  ) {
    return true;
  }
  // IPv4-mapped IPv6 in dotted form (e.g. ::ffff:172.16.0.1)
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice('::ffff:'.length);
    if (net.isIP(tail) === 4) {
      return isPrivateIpv4(tail);
    }
    // IPv4-mapped IPv6 in hex form (e.g. ::ffff:ac10:0001 -> 172.16.0.1)
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIpv4(dotted);
    }
    return true;
  }
  return false;
}

/**
 * Validates that an outbound connector endpoint is HTTPS and not targeting
 * localhost, link-local metadata services, or RFC1918 private networks.
 */
export function assertSafeExternalUrl(rawUrl: string, allowedHostSuffixes?: string[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid connector URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Connector endpoint must use https:// (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Connector endpoint URL must not embed credentials');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`Connector endpoint host is blocked: ${host}`);
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4 && isPrivateIpv4(host)) {
    throw new Error(`Connector endpoint targets private IPv4 address: ${host}`);
  }
  if (ipVer === 6 && isPrivateIpv6(host)) {
    throw new Error(`Connector endpoint targets private IPv6 address: ${host}`);
  }
  if (allowedHostSuffixes && allowedHostSuffixes.length > 0) {
    const allowed = allowedHostSuffixes.some((suffix) => {
      const s = suffix.toLowerCase();
      return host === s || host.endsWith(`.${s}`);
    });
    if (!allowed) {
      throw new Error(`Connector endpoint host "${host}" is not in allowed domains (${allowedHostSuffixes.join(', ')})`);
    }
  }
  return parsed;
}

export function isSandboxMode(credential: string | undefined | null, explicitSandbox?: boolean): boolean {
  if (explicitSandbox === true) return true;
  const trimmed = String(credential ?? '').trim();
  if (!trimmed) return true;
  return trimmed.toLowerCase().startsWith('sandbox:') || trimmed.toUpperCase() === 'SANDBOX';
}

export function verifyHmacSha256(
  rawBody: string | Buffer,
  signature: string,
  secret: string,
  encoding: 'hex' | 'base64' = 'hex',
): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest(encoding);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function deterministicToken(seed: string, length = 10): string {
  return createHash('sha256').update(seed).digest('hex').slice(0, length).toUpperCase();
}

export async function assertSafeDnsResolution(hostname: string): Promise<void> {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(host) !== 0) return;
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(host, { all: true });
  } catch {
    throw new Error(`Connector endpoint DNS lookup failed: ${host}`);
  }
  if (!records || records.length === 0) {
    throw new Error(`Connector endpoint DNS returned no records: ${host}`);
  }
  for (const rec of records) {
    const ver = net.isIP(rec.address);
    if ((ver === 4 && isPrivateIpv4(rec.address)) || (ver === 6 && isPrivateIpv6(rec.address))) {
      throw new Error(`Connector endpoint DNS resolved to private IP: ${host} -> ${rec.address}`);
    }
  }
}

export async function fetchJsonWithTimeout<T = any>(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  allowedHostSuffixes?: string[],
): Promise<{ status: number; data: T }> {
  const safe = assertSafeExternalUrl(url, allowedHostSuffixes);
  if (process.env.CONNECTOR_SDK_SKIP_DNS !== 'true') {
    await assertSafeDnsResolution(safe.hostname);
  }
  const res = await fetch(safe.toString(), {
    ...init,
    // Disallow automatic redirect following so a malicious 302 Location cannot bypass SSRF checks.
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`HTTP ${res.status} redirect blocked by connector SSRF policy (${safe.hostname})`);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${safe.hostname}: ${text.slice(0, 240)}`);
  }
  return { status: res.status, data };
}

/**
 * Produces a standards-compliant minimal single-page PDF (%PDF-1.4) as base64
 * for sandbox shipping labels (readable by pdf-lib / Chrome / Acrobat).
 */
export function buildMinimalPdfBase64(lines: string[]): string {
  const esc = (s: string) => s.replace(/[\\()]/g, (m) => `\\${m}`).replace(/[^\x20-\x7E]/g, ' ');
  const commands = [
    'BT',
    '/F1 12 Tf',
    '36 250 Td',
    '16 TL',
    ...lines.map((l, idx) => `${idx === 0 ? '' : 'T* '}(${esc(l)}) Tj`),
    'ET',
  ].join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 288 432] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(commands, 'utf8')} >> stream\n${commands}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8').toString('base64');
}

export function totalParcelWeightKg(parcels: Array<{ weightKg: number }>): number {
  const sum = parcels.reduce((s, p) => s + Math.max(0.05, Number(p.weightKg) || 0), 0);
  return Math.max(0.1, Number(sum.toFixed(3)));
}

export function roundMoney(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}
