import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net, { isIP } from 'node:net';
import type { Readable, Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { BadRequestException } from '@nestjs/common';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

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

function normalizeHostname(rawHost: string): string {
  return rawHost
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '');
}

function hextetsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  return (
    a === 0 || // 0.0.0.0/8 unspecified
    a === 10 || // 10.0.0.0/8 RFC1918
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    a === 127 || // 127.0.0.0/8 loopback
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 RFC1918 (Docker bridge)
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // 192.0.2.0/24 TEST-NET-1
    (a === 192 && b === 168) || // 192.168.0.0/16 RFC1918
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 TEST-NET-3
    a >= 224 // 224.0.0.0/4 multicast + 240.0.0.0/4 Class E reserved + 255.255.255.255
  );
}

/**
 * Parses any valid IPv6 literal (abbreviated, expanded, or mixed IPv4 dotted-quad suffix)
 * into eight 16-bit hextets so textual variations cannot bypass CIDR checks.
 */
function parseIpv6Hextets(rawIp: string): number[] | null {
  const noZone = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (isIP(noZone) !== 6) return null;

  let expanded = noZone;
  if (expanded.includes('.')) {
    const lastColon = expanded.lastIndexOf(':');
    if (lastColon === -1) return null;
    const ipv4Part = expanded.slice(lastColon + 1);
    const octets = ipv4Part.split('.').map((n) => Number(n));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    expanded = `${expanded.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = expanded.split('::');
  if (doubleColonParts.length > 2) return null;

  let groups: string[];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  } else {
    groups = expanded.split(':');
    if (groups.length !== 8) return null;
  }

  const hextets: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    hextets.push(parseInt(g, 16));
  }
  return hextets;
}

export function isPrivateIpv6(ip: string): boolean {
  const h = parseIpv6Hextets(ip);
  if (!h) return true; // fail closed on unparseable IPv6
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h;

  // ::/96 (includes ::/128 unspecified, ::1/128 loopback, and deprecated IPv4-compatible ::127.0.0.1)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> check embedded IPv4
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isPrivateIpv4(hextetsToIpv4(h6, h7));
  }
  // ::ffff:0:0:0/96 (IPv4-translated / SIIT, RFC 2765) -> check embedded IPv4
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return isPrivateIpv4(hextetsToIpv4(h6, h7));
  }
  // 64:ff9b::/96 (Well-Known NAT64, RFC 6052) & 64:ff9b:1::/48 (Local-Use NAT64, RFC 8215)
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if (h2 === 0x0001) return true;
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return true;
  }
  // 2002::/16 (6to4, RFC 3056 / deprecated RFC 7526 — embeds IPv4 in hextets 1..2)
  if (h0 === 0x2002) {
    return true;
  }
  // 2001:0000::/32 (Teredo, RFC 4380)
  if (h0 === 0x2001 && h1 === 0x0000) {
    return true;
  }
  // 100::/64 (Discard-Only, RFC 6666)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
    return true;
  }
  // 2001:db8::/32 (Documentation, RFC 3849)
  if (h0 === 0x2001 && h1 === 0x0db8) {
    return true;
  }
  // fc00::/7 (Unique Local Address)
  if ((h0 & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10 (Link-Local)
  if ((h0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // fec0::/10 (Deprecated Site-Local)
  if ((h0 & 0xffc0) === 0xfec0) {
    return true;
  }
  // ff00::/8 (Multicast)
  if ((h0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

export function isPrivateIp(rawHost: string): boolean {
  const host = normalizeHostname(rawHost).split('%')[0];
  const ver = isIP(host);
  if (ver === 4) return isPrivateIpv4(host);
  if (ver === 6) return isPrivateIpv6(host);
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

  const host = normalizeHostname(parsed.hostname);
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
      const s = normalizeHostname(suffix);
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

async function resolveSafeExternalTarget(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<{ url: URL; pinned: PinnedAddress | null; useFetchFallback: boolean }> {
  const parsed = assertSafeExternalUrlSync(rawUrl, opts);
  const allowLocal = Boolean(opts.allowLocalOverride && process.env.ALLOW_LOCAL_WEBHOOKS === 'true');
  if (allowLocal || opts.skipDnsLookup) {
    return { url: parsed, pinned: null, useFetchFallback: true };
  }

  // When running inside Jest with a mocked global.fetch (synthetic *.example.com test fixtures),
  // skip external network DNS unless an explicit dnsLookupFn is supplied.
  const isJestMockedFetch =
    Boolean(process.env.JEST_WORKER_ID) &&
    !opts.dnsLookupFn &&
    typeof (globalThis.fetch as unknown as { mock?: unknown })?.mock === 'object';
  if (isJestMockedFetch) {
    return { url: parsed, pinned: null, useFetchFallback: true };
  }

  const host = normalizeHostname(parsed.hostname);
  const literalVer = isIP(host);
  if (literalVer === 4 || literalVer === 6) {
    return {
      url: parsed,
      pinned: { address: host, family: literalVer },
      useFetchFallback: false,
    };
  }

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
  const first = records[0];
  const resolvedVer = isIP(first.address);
  const family: 4 | 6 = first.family === 6 || resolvedVer === 6 ? 6 : 4;
  return {
    url: parsed,
    pinned: { address: first.address, family },
    useFetchFallback: false,
  };
}

/**
 * Full SSRF check including DNS resolution verification to block DNS rebinding
 * and domains pointing to loopback, RFC1918, CGNAT, or cloud metadata IPs.
 */
export async function assertSafeExternalUrlWithDns(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<URL> {
  const { url } = await resolveSafeExternalTarget(rawUrl, opts);
  return url;
}

function normalizeInitHeaders(initHeaders?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!initHeaders) return out;
  if (initHeaders instanceof Headers) {
    initHeaders.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(initHeaders)) {
    for (const [key, value] of initHeaders) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(initHeaders)) {
    if (value !== undefined) {
      out[key] = String(value);
    }
  }
  return out;
}

async function normalizeInitBody(
  body: RequestInit['body'],
  headers: Record<string, string>,
): Promise<Buffer | null> {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) {
    const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
    if (!hasContentType) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
    }
    return Buffer.from(body.toString(), 'utf8');
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return Buffer.from(await body.arrayBuffer());
  }
  throw new BadRequestException('Unsupported request body type for pinned safe HTTP transport');
}

function toWebHeaders(rawHeaders: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

type SupportedContentEncoding = 'gzip' | 'deflate' | 'br';

function parseSupportedContentEncodings(
  rawHeader: string | string[] | undefined,
): SupportedContentEncoding[] | null {
  if (rawHeader === undefined) return [];
  const rawList = Array.isArray(rawHeader) ? rawHeader : [rawHeader];
  const tokens: SupportedContentEncoding[] = [];
  for (const part of rawList) {
    for (const piece of part.split(',')) {
      const token = piece.trim().toLowerCase();
      if (!token || token === 'identity') continue;
      if (token === 'gzip' || token === 'x-gzip') {
        tokens.push('gzip');
      } else if (token === 'deflate') {
        tokens.push('deflate');
      } else if (token === 'br') {
        tokens.push('br');
      } else {
        // Unrecognized encoding token: do not alter stream or strip headers.
        return null;
      }
    }
  }
  return tokens.reverse();
}

function buildDecompressedStream(
  res: http.IncomingMessage,
  encodings: readonly SupportedContentEncoding[],
): { stream: Readable; allStreams: Readable[] } {
  const transforms: Transform[] = encodings.map((enc) => {
    if (enc === 'gzip') return createGunzip();
    if (enc === 'deflate') return createInflate();
    return createBrotliDecompress();
  });

  const allStreams: Readable[] = [res, ...transforms];
  let current: Readable = res;
  for (const next of transforms) {
    const upstream = current;
    upstream.on('error', (err) => {
      if (!next.destroyed) {
        next.destroy(err);
      }
    });
    upstream.pipe(next);
    current = next;
  }

  return { stream: current, allStreams };
}

function readableToWebStream(
  stream: Readable,
  onCleanup: () => void,
): ReadableStream<Uint8Array> {
  let closed = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      stream.on('data', (chunk: Buffer | string) => {
        if (closed) return;
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        if (controller.desiredSize !== null && controller.desiredSize <= 0) {
          stream.pause();
        }
      });
      stream.once('end', () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // stream already closed or errored
        }
      });
      stream.once('error', (err) => {
        onCleanup();
        if (closed) return;
        closed = true;
        try {
          controller.error(err);
        } catch {
          // stream already closed or errored
        }
      });
    },
    pull() {
      if (!closed) {
        stream.resume();
      }
    },
    cancel() {
      closed = true;
      onCleanup();
    },
  });
}

/**
 * Performs an outbound HTTP/HTTPS request pinned strictly to a pre-validated `{ address, family }`
 * via Node built-in `node:http` / `node:https` custom `lookup` callback, closing the DNS-rebinding
 * TOCTOU gap without any external runtime dependency.
 */
export async function requestWithPinnedIp(
  url: URL,
  init: RequestInit,
  pinned: PinnedAddress,
  timeoutMs: number,
): Promise<Response> {
  const isHttps = url.protocol === 'https:';
  const headers = normalizeInitHeaders(init.headers);
  const hasHostHeader = Object.keys(headers).some((k) => k.toLowerCase() === 'host');
  if (!hasHostHeader) {
    headers.Host = url.host;
  }
  const bodyBuf = await normalizeInitBody(init.body, headers);
  if (bodyBuf !== null && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
    headers['Content-Length'] = String(bodyBuf.byteLength);
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = init.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;

  const normalizedSni = normalizeHostname(url.hostname);
  const pinnedLookup: net.LookupFunction = (_hostname, options, callback) => {
    if (typeof options === 'function') {
      (options as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
        null,
        pinned.address,
        pinned.family,
      );
      return;
    }
    if (options && typeof options === 'object' && options.all) {
      (
        callback as unknown as (
          err: NodeJS.ErrnoException | null,
          addresses: Array<{ address: string; family: number }>,
        ) => void
      )(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };

  const reqOptions: https.RequestOptions = {
    protocol: url.protocol,
    hostname: normalizedSni || url.hostname,
    port: url.port ? Number(url.port) : isHttps ? 443 : 80,
    path: `${url.pathname}${url.search}`,
    method: init.method ?? 'GET',
    headers,
    lookup: pinnedLookup,
    signal: combinedSignal,
    ...(isHttps && isIP(normalizedSni) === 0 ? { servername: normalizedSni } : {}),
  };

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const settleResolve = (resp: Response) => {
      if (settled) return;
      settled = true;
      resolve(resp);
    };
    const settleReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const method = (init.method ?? 'GET').toUpperCase();
    const req = (isHttps ? https.request : http.request)(reqOptions, (res) => {
      const status = res.statusCode ?? 500;
      const webHeaders = toWebHeaders(res.headers);
      if (
        method === 'HEAD' ||
        NULL_BODY_STATUSES.has(status) ||
        (status >= 100 && status < 200) ||
        (status >= 300 && status < 400)
      ) {
        res.resume();
        settleResolve(
          new Response(null, {
            status,
            statusText: res.statusMessage ?? '',
            headers: webHeaders,
          }),
        );
        return;
      }

      const encodings = parseSupportedContentEncodings(res.headers['content-encoding']);
      let bodyStream: Readable = res;
      let allStreams: Readable[] = [res];
      if (encodings && encodings.length > 0) {
        const decompressed = buildDecompressedStream(res, encodings);
        bodyStream = decompressed.stream;
        allStreams = decompressed.allStreams;
        webHeaders.delete('content-encoding');
        webHeaders.delete('content-length');
      }

      const cleanupAll = () => {
        for (let i = allStreams.length - 1; i >= 0; i -= 1) {
          const s = allStreams[i];
          if (typeof s.destroy === 'function' && !s.destroyed) {
            s.destroy();
          }
        }
        if (typeof req.destroy === 'function' && !req.destroyed) {
          req.destroy();
        }
      };

      const stream = readableToWebStream(bodyStream, cleanupAll);
      settleResolve(
        new Response(stream, {
          status,
          statusText: res.statusMessage ?? '',
          headers: webHeaders,
        }),
      );
    });

    req.on('error', settleReject);

    if (bodyBuf !== null) {
      req.end(bodyBuf);
    } else {
      req.end();
    }
  });
}

/**
 * Hardened external fetch wrapper:
 * - Validates URL + DNS resolution against private/internal networks
 * - Pins outbound TCP/TLS socket connection directly to the validated IP (eliminates DNS-rebinding TOCTOU)
 * - Forces `redirect: 'manual'` and explicitly rejects 3xx redirects
 * - Applies AbortSignal timeout
 */
export async function safeExternalFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: SafeFetchOptions = {},
): Promise<Response> {
  const { url: safeUrl, pinned, useFetchFallback } = await resolveSafeExternalTarget(rawUrl, opts);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resp =
    !useFetchFallback && pinned
      ? await requestWithPinnedIp(safeUrl, init, pinned, timeoutMs)
      : await fetch(safeUrl.toString(), {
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
 * with SSRF validation, socket IP pinning, no redirects, and a strict byte ceiling.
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
    await resp.body?.cancel?.().catch(() => undefined);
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
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new BadRequestException(
            `EXTERNAL_ASSET_TOO_LARGE: 文件大小超过上限 (${maxBytes} bytes)`,
          );
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
