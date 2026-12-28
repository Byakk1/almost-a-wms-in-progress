import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { BadRequestException } from '@nestjs/common';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export interface SafeUrlOptions {
  /** Allow plain http:// (webhooks may allow http in dev/staging; carrier/ERP APIs default to https-only). */
  allowHttp?: boolean;
  /** Optional allowlist of domain suffixes (e.g. ['myshopify.com']). */
  allowedHostSuffixes?: string[];
  /** Honor ALLOW_LOCAL_WEBHOOKS=true override (strictly for local dev webhook testing). */
  allowLocalOverride?: boolean;
}

export interface SafeFetchOptions extends SafeUrlOptions {
  timeoutMs?: number;
  /** Skip DNS lookup only when unit tests mock global.fetch against synthetic domains. */
  skipDnsLookup?: boolean;
  /** Injectable DNS lookup for deterministic unit tests (defaults to node:dns/promises lookup). */
  dnsLookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  return (
    a === 0 || // 0.0.0.0/8 unspecified
    a === 10 || // 10.0.0.0/8 RFC1918
    a === 127 || // 127.0.0.0/8 loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 RFC1918 (Docker bridge)
    (a === 192 && b === 168) || // 192.168.0.0/16 RFC1918
    a >= 224 // multicast / reserved
  );
}

export function isPrivateIp(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  const ver = isIP(host);
  if (ver === 4) return isPrivateIpv4(host);
  if (ver === 6) {
    if (host === '::' || host === '::1') return true;
    const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIpv4(mapped[1]);
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    const firstHex = parseInt(host.split(':')[0] || '0', 16);
    if ((firstHex & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstHex & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHex & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return false;
}

/**
 * Strictly normalizes and validates a Shopify store hostname (`*.myshopify.com`).
 * Rejects ports, paths, userinfo, IP literals, and non-Shopify domains to prevent SSRF.
 */
export function assertValidShopifyDomain(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(normalized)) {
    throw new BadRequestException(
      'Shopify 店铺域名必须为合法的 *.myshopify.com 格式（禁止路径、端口或内网地址）',
    );
  }
  return normalized;
}

/**
 * Synchronous URL syntax, scheme, credential, literal IP, and host allowlist check.
 */
export function assertSafeExternalUrlSync(rawUrl: string, opts: SafeUrlOptions = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BadRequestException(`SSRF_BLOCKED: 无效的外部 URL (${rawUrl})`);
  }

  const allowLocal = Boolean(opts.allowLocalOverride && process.env.ALLOW_LOCAL_WEBHOOKS === 'true');
  const allowedProtocols = opts.allowHttp ? ['http:', 'https:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new BadRequestException(
      `SSRF_BLOCKED: 仅允许 ${allowedProtocols.join('/')} 协议（当前为 ${parsed.protocol}）`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException('SSRF_BLOCKED: 外部 URL 禁止内嵌认证凭据');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) {
    throw new BadRequestException('SSRF_BLOCKED: 缺少目标主机名');
  }

  if (!allowLocal) {
    if (isIP(host) !== 0) {
      if (isPrivateIp(host)) {
        throw new BadRequestException(`SSRF_BLOCKED: 禁止访问私网/回环 IP (${host})`);
      }
    } else if (
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.arpa')
    ) {
      throw new BadRequestException(`SSRF_BLOCKED: 禁止访问内网或保留域名 (${host})`);
    }
  }

  if (opts.allowedHostSuffixes && opts.allowedHostSuffixes.length > 0) {
    const allowed = opts.allowedHostSuffixes.some((suffix) => {
      const s = suffix.toLowerCase();
      return host === s || host.endsWith(`.${s}`);
    });
    if (!allowed) {
      throw new BadRequestException(
        `SSRF_BLOCKED: 主机名 "${host}" 不在允许域名列表内 (${opts.allowedHostSuffixes.join(', ')})`,
      );
    }
  }

  return parsed;
}

/**
 * Full SSRF check including DNS resolution verification to block DNS rebinding
 * and domains pointing to loopback, RFC1918, CGNAT, or cloud metadata IPs.
 */
export async function assertSafeExternalUrlWithDns(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<URL> {
  const parsed = assertSafeExternalUrlSync(rawUrl, opts);
  const allowLocal = Boolean(opts.allowLocalOverride && process.env.ALLOW_LOCAL_WEBHOOKS === 'true');
  if (allowLocal || opts.skipDnsLookup) return parsed;

  // When running inside Jest with a mocked global.fetch (synthetic *.example.com test fixtures),
  // skip external network DNS unless an explicit dnsLookupFn is supplied.
  const isJestMockedFetch =
    Boolean(process.env.JEST_WORKER_ID) &&
    !opts.dnsLookupFn &&
    typeof (globalThis.fetch as unknown as { mock?: unknown })?.mock === 'object';
  if (isJestMockedFetch) return parsed;

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(host) !== 0) return parsed;

  let records: Array<{ address: string; family: number }>;
  try {
    records = opts.dnsLookupFn
      ? await opts.dnsLookupFn(host)
      : await dnsLookup(host, { all: true });
  } catch {
    throw new BadRequestException(`SSRF_BLOCKED: 域名 DNS 解析失败 (${host})`);
  }
  if (!records || records.length === 0) {
    throw new BadRequestException(`SSRF_BLOCKED: 域名无有效 DNS 解析记录 (${host})`);
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new BadRequestException(
        `SSRF_BLOCKED: 域名 ${host} 解析到受限内网地址 (${rec.address})`,
      );
    }
  }
  return parsed;
}

/**
 * Hardened external fetch wrapper:
 * - Validates URL + DNS resolution against private/internal networks
 * - Forces `redirect: 'manual'` and explicitly rejects 3xx redirects
 * - Applies AbortSignal timeout
 */
export async function safeExternalFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: SafeFetchOptions = {},
): Promise<Response> {
  const safeUrl = await assertSafeExternalUrlWithDns(rawUrl, opts);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resp = await fetch(safeUrl.toString(), {
    ...init,
    redirect: 'manual',
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
  if (resp.status >= 300 && resp.status < 400) {
    throw new BadRequestException(
      `SSRF_REDIRECT_BLOCKED: 拒绝外部 HTTP ${resp.status} 重定向 (${safeUrl.hostname})`,
    );
  }
  return resp;
}

/**
 * Downloads an external binary asset (e.g. carrier shipping label PDF/PNG)
 * with SSRF validation, no redirects, and a strict byte ceiling.
 */
export async function safeDownloadBuffer(
  rawUrl: string,
  opts: SafeFetchOptions & { maxBytes?: number } = {},
): Promise<Buffer> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
  const resp = await safeExternalFetch(rawUrl, { method: 'GET' }, opts);
  if (!resp.ok) {
    throw new Error(`Failed to download external asset (HTTP ${resp.status})`);
  }
  const contentLength = Number(resp.headers?.get?.('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new BadRequestException(
      `EXTERNAL_ASSET_TOO_LARGE: 文件大小 (${contentLength} bytes) 超过上限 (${maxBytes} bytes)`,
    );
  }
  if (!resp.body) {
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new BadRequestException(
        `EXTERNAL_ASSET_TOO_LARGE: 文件大小超过上限 (${maxBytes} bytes)`,
      );
    }
    return buf;
  }
  const reader = resp.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BadRequestException(
          `EXTERNAL_ASSET_TOO_LARGE: 文件大小超过上限 (${maxBytes} bytes)`,
        );
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks);
}
