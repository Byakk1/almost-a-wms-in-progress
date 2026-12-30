import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Readable, Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

const DEFAULT_TIMEOUT_MS = 12_000;
export const MAX_JSON_BYTES = 5 * 1024 * 1024;
export const MAX_BINARY_BYTES = 8 * 1024 * 1024;
const MAX_ERROR_SNIPPET_BYTES = 4 * 1024;

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export type DnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface ConnectorTransportOptions {
  /** Optional custom fetch implementation (for unit tests or custom runtimes). */
  fetchImpl?: typeof fetch;
  /** Injectable DNS resolver for deterministic unit tests (defaults to node:dns/promises lookup). */
  dnsLookupFn?: DnsLookupFn;
  /** Skip DNS resolution & socket IP pinning (unit tests with synthetic domains only). */
  skipDnsLookup?: boolean;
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
  if (net.isIP(noZone) !== 6) return null;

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
  const ver = net.isIP(host);
  if (ver === 4) return isPrivateIpv4(host);
  if (ver === 6) return isPrivateIpv6(host);
  return false;
}

/**
 * Validates that an outbound connector endpoint is HTTPS and not targeting
 * localhost, link-local metadata services, or RFC1918/reserved private networks.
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
  const host = normalizeHostname(parsed.hostname);
  if (!host) {
    throw new Error('Connector endpoint host is blocked: empty host');
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    if (isPrivateIpv4(host)) {
      throw new Error(`Connector endpoint targets private IPv4 address: ${host}`);
    }
  } else if (ipVer === 6) {
    if (isPrivateIpv6(host)) {
      throw new Error(`Connector endpoint targets private IPv6 address: ${host}`);
    }
  } else if (
    !host.includes('.') ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa')
  ) {
    throw new Error(`Connector endpoint host is blocked: ${host}`);
  }
  if (allowedHostSuffixes && allowedHostSuffixes.length > 0) {
    const allowed = allowedHostSuffixes.some((suffix) => {
      const s = normalizeHostname(suffix);
      return host === s || host.endsWith(`.${s}`);
    });
    if (!allowed) {
      throw new Error(
        `Connector endpoint host "${host}" is not in allowed domains (${allowedHostSuffixes.join(', ')})`,
      );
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

/**
 * PRD-405: TikTok Shop Open API v202309 canonical HMAC-SHA256 request signing.
 * Spec:
 *   1. Sort all query parameters alphabetically by key, excluding `sign` and `access_token`.
 *   2. Concatenate `key + value` for each parameter.
 *   3. Build `input = appSecret + path + sortedParamsStr + rawBody + appSecret`.
 *   4. Return lowercase hex `HMAC_SHA256(key=appSecret, data=input)`.
 */
export function signTikTokShopRequest(params: {
  appSecret: string;
  path: string;
  queryParams: Record<string, string | number | boolean | undefined | null>;
  body?: string;
}): string {
  const keys = Object.keys(params.queryParams)
    .filter((k) => k !== 'sign' && k !== 'access_token' && params.queryParams[k] !== undefined && params.queryParams[k] !== null)
    .sort();
  const kvStr = keys.map((k) => `${k}${String(params.queryParams[k])}`).join('');
  const rawBody = params.body ?? '';
  const canonical = `${params.appSecret}${params.path}${kvStr}${rawBody}${params.appSecret}`;
  return createHmac('sha256', params.appSecret).update(canonical, 'utf8').digest('hex');
}

/**
 * PRD-405: Temu Semi-Managed Open API canonical MD5 upper-hex request signing.
 * Spec:
 *   1. Sort all top-level request parameters alphabetically by key, excluding `sign` and null/undefined.
 *   2. Serialize objects/arrays with `JSON.stringify(val)`; primitives with `String(val)`.
 *   3. Build `input = appSecret + sortedKvStr + appSecret`.
 *   4. Return uppercase hex `MD5(input)`.
 */
export function signTemuRequest(params: {
  appSecret: string;
  payload: Record<string, unknown>;
}): string {
  const keys = Object.keys(params.payload)
    .filter((k) => k !== 'sign' && params.payload[k] !== undefined && params.payload[k] !== null)
    .sort();
  const kvStr = keys
    .map((k) => {
      const v = params.payload[k];
      const serialized = typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `${k}${serialized}`;
    })
    .join('');
  const canonical = `${params.appSecret}${kvStr}${params.appSecret}`;
  return createHash('md5').update(canonical, 'utf8').digest('hex').toUpperCase();
}

export function tryParseJsonRecord(raw: string | undefined | null): Record<string, unknown> | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function deterministicToken(seed: string, length = 10): string {
  return createHash('sha256').update(seed).digest('hex').slice(0, length).toUpperCase();
}

export async function assertSafeDnsResolution(
  hostname: string,
  dnsLookupFn?: DnsLookupFn,
): Promise<PinnedAddress> {
  const host = normalizeHostname(hostname);
  const literalVer = net.isIP(host);
  if (literalVer === 4 || literalVer === 6) {
    if (isPrivateIp(host)) {
      throw new Error(`Connector endpoint targets private IP: ${host}`);
    }
    return { address: host, family: literalVer };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = dnsLookupFn ? await dnsLookupFn(host) : await dnsLookup(host, { all: true });
  } catch {
    throw new Error(`Connector endpoint DNS lookup failed: ${host}`);
  }
  if (!records || records.length === 0) {
    throw new Error(`Connector endpoint DNS returned no records: ${host}`);
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error(`Connector endpoint DNS resolved to private IP: ${host} -> ${rec.address}`);
    }
  }
  const first = records[0];
  const resolvedVer = net.isIP(first.address);
  const family: 4 | 6 =
    first.family === 6 || resolvedVer === 6 ? 6 : 4;
  return { address: first.address, family };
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
  throw new Error('Unsupported request body type for pinned connector HTTP transport');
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

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * Executes an outbound HTTP/HTTPS request via Node built-in `node:http` / `node:https`
 * pinned strictly to a pre-validated `{ address, family }` via a custom `lookup` callback.
 * Eliminates DNS-rebinding TOCTOU while keeping `@cherry-wms/connector-sdk` zero-dependency.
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
    ...(isHttps && net.isIP(normalizedSni) === 0 ? { servername: normalizedSni } : {}),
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

async function performSafeConnectorFetch(
  safe: URL,
  init: RequestInit,
  timeoutMs: number,
  transportOpts?: ConnectorTransportOptions,
): Promise<Response> {
  const isJestMockedFetch =
    Boolean(process.env.JEST_WORKER_ID) &&
    !transportOpts?.dnsLookupFn &&
    typeof (globalThis.fetch as unknown as { mock?: unknown })?.mock === 'object';

  if (
    transportOpts?.fetchImpl ||
    transportOpts?.skipDnsLookup ||
    process.env.CONNECTOR_SDK_SKIP_DNS === 'true' ||
    isJestMockedFetch
  ) {
    const fetchFn = transportOpts?.fetchImpl ?? globalThis.fetch;
    return fetchFn(safe.toString(), {
      ...init,
      redirect: 'manual',
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
  }

  const pinned = await assertSafeDnsResolution(safe.hostname, transportOpts?.dnsLookupFn);
  return requestWithPinnedIp(safe, init, pinned, timeoutMs);
}

export async function readResponseBufferWithLimit(
  res: Response,
  maxBytes: number,
  label = 'response',
): Promise<Buffer> {
  const contentLengthHeader = res.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel?.('Response Content-Length exceeds byte limit').catch(() => undefined);
      throw new Error(`Connector ${label} payload exceeds ${maxBytes} bytes limit (Content-Length: ${declared})`);
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel('Response stream exceeds byte limit').catch(() => undefined);
          throw new Error(`Connector ${label} payload exceeds ${maxBytes} bytes limit`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, totalBytes);
  }

  if (typeof res.arrayBuffer === 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`Connector ${label} payload exceeds ${maxBytes} bytes limit`);
    }
    return buf;
  }

  if (typeof res.text === 'function') {
    const buf = Buffer.from(await res.text(), 'utf8');
    if (buf.byteLength > maxBytes) {
      throw new Error(`Connector ${label} payload exceeds ${maxBytes} bytes limit`);
    }
    return buf;
  }

  return Buffer.alloc(0);
}

async function readBoundedErrorSnippet(res: Response, maxChars: number): Promise<string> {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (totalBytes < MAX_ERROR_SNIPPET_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const remaining = MAX_ERROR_SNIPPET_BYTES - totalBytes;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        totalBytes += slice.byteLength;
        if (totalBytes >= MAX_ERROR_SNIPPET_BYTES) {
          await reader.cancel('Error snippet limit reached').catch(() => undefined);
          break;
        }
      }
    } catch {
      // ignore stream read errors on error response
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, totalBytes).toString('utf8').slice(0, maxChars);
  }
  try {
    return (await res.text()).slice(0, maxChars);
  } catch {
    return '';
  }
}

export async function fetchJsonWithTimeout<T = any>(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  allowedHostSuffixes?: string[],
  maxBytes = MAX_JSON_BYTES,
  transportOpts?: ConnectorTransportOptions,
): Promise<{ status: number; data: T; headers: Headers }> {
  const safe = assertSafeExternalUrl(url, allowedHostSuffixes);
  const res = await performSafeConnectorFetch(safe, init, timeoutMs, transportOpts);
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`HTTP ${res.status} redirect blocked by connector SSRF policy (${safe.hostname})`);
  }
  if (!res.ok) {
    const errText = await readBoundedErrorSnippet(res, 240);
    throw new Error(`HTTP ${res.status} from ${safe.hostname}: ${errText}`);
  }
  const buf = await readResponseBufferWithLimit(res, maxBytes, 'JSON');
  const text = buf.toString('utf8');
  let data: unknown = null;
  try {
    data = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data: data as T, headers: res.headers };
}

export async function fetchBinaryWithTimeout(
  url: string,
  init: RequestInit = { method: 'GET' },
  timeoutMs = DEFAULT_TIMEOUT_MS,
  allowedHostSuffixes?: string[],
  maxBytes = MAX_BINARY_BYTES,
  transportOpts?: ConnectorTransportOptions,
): Promise<Buffer> {
  const safe = assertSafeExternalUrl(url, allowedHostSuffixes);
  const res = await performSafeConnectorFetch(safe, init, timeoutMs, transportOpts);
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`HTTP ${res.status} redirect blocked by connector SSRF policy (${safe.hostname})`);
  }
  if (!res.ok) {
    const errText = await readBoundedErrorSnippet(res, 200);
    throw new Error(`HTTP ${res.status} binary download failed from ${safe.hostname}: ${errText}`);
  }
  return readResponseBufferWithLimit(res, maxBytes, 'binary');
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
