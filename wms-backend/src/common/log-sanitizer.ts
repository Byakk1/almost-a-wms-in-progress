import { randomUUID } from 'node:crypto';

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

const SENSITIVE_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-metrics-token',
  'x-shopify-hmac-sha256',
  'password',
  'passwordhash',
  'passwd',
  'secret',
  'clientsecret',
  'accesssecret',
  'jwtsecret',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'apikey',
  'privatekey',
  'encryptionkey',
  'email',
  'phone',
  'mobile',
  'telephone',
  'contactphone',
  'contactemail',
  'recipientname',
  'recipientphone',
  'recipientemail',
  'address',
  'street',
  'street1',
  'street2',
  'taxregno',
  'bankdetails',
  'bankdetailsjson',
  'ssn',
  'creditcard',
  'cardnumber',
]);

/**
 * PRD-408: Validate/sanitize inbound X-Request-Id to prevent CRLF / JSON log injection.
 * Invalid or missing IDs are replaced with a fresh UUID v4.
 */
export function sanitizeRequestId(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (SAFE_REQUEST_ID_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

/**
 * Redact credentials, bearer/API tokens, PostgreSQL URLs, JWTs, and emails from free-form strings.
 */
export function redactString(input: string): string {
  return input
    .replace(/(postgres(?:ql)?:\/\/[^:\s/@]+:)([^@\s]+)(@)/gi, '$1[REDACTED]$3')
    .replace(/\b(Bearer|ApiKey|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(
      /\b(password|passwd|secret|token|apikey|api_key|authorization|cookie)\s*[:=]\s*([^\s,;'"&]+)/gi,
      '$1=[REDACTED]',
    );
}

/**
 * Strip query string (may contain tokens/emails/search PII) and redact any embedded secrets.
 */
export function sanitizePathForLog(rawUrl: unknown): string {
  const s = typeof rawUrl === 'string' ? rawUrl : '/';
  const withoutQuery = s.split('?')[0] || '/';
  let cleaned = '';
  for (let i = 0; i < withoutQuery.length; i += 1) {
    const code = withoutQuery.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += withoutQuery[i];
    }
  }
  return redactString(cleaned).slice(0, 200);
}

/**
 * Normalize dynamic path segments (UUIDs, CUIDs, numeric IDs, document numbers) to `:id`
 * so Prometheus label cardinality stays bounded and zero entity IDs/PII leak into metrics.
 */
export function normalizeRouteLabel(rawPath: string): string {
  const clean = sanitizePathForLog(rawPath);
  return clean
    .split('/')
    .map((seg) => {
      if (!seg) return '';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':id';
      if (/^c[a-z0-9]{20,32}$/i.test(seg)) return ':id';
      if (/^\d{3,}$/.test(seg)) return ':id';
      if (/^(?:OB|OBM|RCV|WAV|BIL|CN|DSP|EXP|LPN|TR|FBA|VAS|SC|RET|SHP)-[A-Z0-9-]+$/i.test(seg)) return ':docNo';
      if (seg.includes('@') || seg.length > 48) return ':param';
      return seg;
    })
    .join('/') || '/';
}

/**
 * Deep-redact arbitrary structured log payloads, stripping headers, secrets, tokens, and customer PII.
 */
export function redactLogPayload<T>(value: T, depth = 0): T {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactString(value) as unknown as T;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactLogPayload(item, depth + 1)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = k.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (SENSITIVE_KEYS.has(normalizedKey)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactLogPayload(v, depth + 1);
    }
  }
  return out as T;
}
