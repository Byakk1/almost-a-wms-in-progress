import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const MIN_KEY_LENGTH = 32;
const PREFIX = 'v1';

/**
 * Lazy fail-fast accessor for the symmetric master key used to encrypt
 * third-party carrier/aggregator credentials (e.g. Shippo/EasyPost API tokens).
 *
 * Only invoked when encrypting or decrypting a live token, so sandbox-only
 * environments and unit tests that never touch live tokens are unaffected.
 */
function resolveMasterKey(overrideRawKey?: string): Buffer {
  const raw = (overrideRawKey ?? process.env.CREDENTIALS_ENCRYPTION_KEY ?? '').trim();
  if (raw.length < MIN_KEY_LENGTH) {
    throw new Error(
      `CREDENTIALS_ENCRYPTION_KEY is missing or shorter than ${MIN_KEY_LENGTH} chars. ` +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" ` +
        `and set it in the environment before storing or reading live carrier credentials.`,
    );
  }
  return createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptSecret(plaintext: string, overrideRawKey?: string): string {
  const clean = plaintext.trim();
  if (!clean) {
    throw new Error('Cannot encrypt an empty secret');
  }
  const key = resolveMasterKey(overrideRawKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(payload: string, overrideRawKey?: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== PREFIX) {
    throw new Error('Unsupported or malformed encrypted secret format');
  }
  const [, ivHex, tagHex, dataHex] = parts;
  const key = resolveMasterKey(overrideRawKey);
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const encrypted = Buffer.from(dataHex, 'hex');
  if (iv.length !== IV_BYTES || authTag.length !== 16 || encrypted.length === 0) {
    throw new Error('Malformed encrypted secret payload');
  }
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function maskSecretHint(plaintext: string): string {
  const s = plaintext.trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}...${s.slice(-2)}`;
  return `${s.slice(0, 8)}...${s.slice(-4)}`;
}
