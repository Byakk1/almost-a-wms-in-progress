export const MAX_LABEL_BYTES = 2 * 1024 * 1024;

const DATA_URL_BASE64_PREFIX_RE = /^data:[^;]+;base64,/i;

/**
 * Strip optional `data:<mime>;base64,` URI prefix and whitespace from a base64 string.
 */
export function sanitizeBase64Payload(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(DATA_URL_BASE64_PREFIX_RE, '')
    .replace(/\s+/g, '');
}

/**
 * Estimate decoded byte length of a cleaned base64 string without allocating a full Buffer.
 */
export function approxBase64Bytes(cleanBase64: string): number {
  if (!cleanBase64) return 0;
  const padding = cleanBase64.endsWith('==') ? 2 : cleanBase64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((cleanBase64.length * 3) / 4) - padding);
}

/**
 * Strictly decode base64 into a Buffer, returning null if malformed or empty.
 */
export function decodeBase64Strict(raw: string): Buffer | null {
  const clean = sanitizeBase64Payload(raw);
  if (!clean || clean.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    return null;
  }
  const buf = Buffer.from(clean, 'base64');
  return buf.length > 0 ? buf : null;
}
