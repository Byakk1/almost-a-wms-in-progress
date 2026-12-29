#!/usr/bin/env node
/**
 * Cherry WMS — Zero-Anxiety Self-Hosting Environment & Strong Secret Generator
 *
 * Generates a production-ready `.env` file with cryptographically random 256-bit
 * secrets (JWT_SECRET, JWT_REFRESH_SECRET, CREDENTIALS_ENCRYPTION_KEY), a strong
 * PostgreSQL password, and a one-time initial SUPER_ADMIN password, defaulting to
 * clean production mode (`SKIP_SEED=true`).
 *
 * Safety guarantees:
 * - Refuses to overwrite an existing file unless `--force` is explicitly passed
 *   (prevents accidental rotation of CREDENTIALS_ENCRYPTION_KEY / JWT secrets).
 * - Sets POSIX mode 0600 (owner read/write only) on the written file.
 * - Never prints raw JWT/AES/DB secrets to stdout.
 *
 * Usage:
 *   node scripts/init-env.mjs
 *   node scripts/init-env.mjs --admin-email ops@mywarehouse.com --timezone America/Toronto --port 8080
 *   node scripts/init-env.mjs --out wms-backend/.env --db-host 127.0.0.1
 *   node scripts/init-env.mjs --with-demo       # include sample customers/warehouses
 *   node scripts/init-env.mjs --force           # overwrite existing file
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

export function generateHexSecret(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Generates a strong human-typeable password (>= 16 chars) containing upper,
 * lower, digit, and safe punctuation characters (avoiding shell/YAML quoting chars).
 */
export function generateAdminPassword(length = 20) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#%^&*_-+=';
  const all = upper + lower + digits + symbols;
  const pick = (alphabet) => alphabet[crypto.randomInt(0, alphabet.length)];

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  const targetLen = Math.max(16, length);
  while (chars.length < targetLen) {
    chars.push(pick(all));
  }
  // Fisher-Yates unbiased shuffle with crypto.randomInt
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function parseInitEnvArgs(argv = process.argv) {
  const opts = {
    outPath: path.join(ROOT, '.env'),
    dbUser: 'cherry',
    dbName: 'cherry_wms',
    dbHost: 'postgres',
    dbPort: 5432,
    httpPort: 8080,
    bindHost: '127.0.0.1',
    adminEmail: 'admin@cherry-wms.local',
    adminName: 'Warehouse Admin',
    adminPassword: '',
    timezone: 'UTC',
    corsOrigins: '',
    imageTag: 'latest',
    skipSeed: true,
    force: false,
    help: false,
  };

  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      i += 1;
      return argv[i];
    };
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--with-demo') opts.skipSeed = false;
    else if (a === '--skip-seed') opts.skipSeed = true;
    else if (a === '--out') opts.outPath = path.resolve(next());
    else if (a.startsWith('--out=')) opts.outPath = path.resolve(a.slice('--out='.length));
    else if (a === '--db-user') opts.dbUser = next();
    else if (a === '--db-name') opts.dbName = next();
    else if (a === '--db-host') opts.dbHost = next();
    else if (a === '--db-port') opts.dbPort = Number(next());
    else if (a === '--port' || a === '--http-port') opts.httpPort = Number(next());
    else if (a === '--bind-host') opts.bindHost = next();
    else if (a === '--admin-email') opts.adminEmail = next();
    else if (a === '--admin-name') opts.adminName = next();
    else if (a === '--admin-password') opts.adminPassword = next();
    else if (a === '--timezone') opts.timezone = next();
    else if (a === '--cors-origin' || a === '--cors-origins') opts.corsOrigins = next();
    else if (a === '--image-tag') opts.imageTag = next();
    else throw new Error(`Unknown option: ${a}`);
  }

  for (const [label, val] of [
    ['--db-user', opts.dbUser],
    ['--db-name', opts.dbName],
    ['--db-host', opts.dbHost],
    ['--bind-host', opts.bindHost],
    ['--admin-email', opts.adminEmail],
    ['--admin-name', opts.adminName],
    ['--admin-password', opts.adminPassword],
    ['--timezone', opts.timezone],
    ['--cors-origin', opts.corsOrigins],
    ['--image-tag', opts.imageTag],
  ]) {
    if (/[\r\n]/.test(String(val ?? ''))) {
      throw new Error(`Invalid newline character in ${label}`);
    }
  }
  if (!Number.isInteger(opts.dbPort) || opts.dbPort < 1 || opts.dbPort > 65535) {
    throw new Error(`Invalid --db-port: ${opts.dbPort}`);
  }
  if (!Number.isInteger(opts.httpPort) || opts.httpPort < 1 || opts.httpPort > 65535) {
    throw new Error(`Invalid --port: ${opts.httpPort}`);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(opts.adminEmail)) {
    throw new Error(`Invalid --admin-email: ${opts.adminEmail}`);
  }
  if (opts.adminPassword && opts.adminPassword.length < 8) {
    throw new Error('--admin-password must be at least 8 characters long');
  }
  return opts;
}

export function generateSelfHostEnv(opts) {
  const jwtSecret = generateHexSecret(32);
  let jwtRefreshSecret = generateHexSecret(32);
  while (jwtRefreshSecret === jwtSecret) {
    jwtRefreshSecret = generateHexSecret(32);
  }
  const credentialsEncryptionKey = generateHexSecret(32);
  const auditHmacKey = generateHexSecret(32);
  const postgresPassword = generateHexSecret(16); // 32 URL-safe hex chars (128-bit)
  const adminPassword = opts.adminPassword || generateAdminPassword(20);
  const databaseUrl = `postgresql://${encodeURIComponent(opts.dbUser)}:${postgresPassword}@${opts.dbHost}:${opts.dbPort}/${encodeURIComponent(opts.dbName)}`;

  return {
    POSTGRES_USER: opts.dbUser,
    POSTGRES_PASSWORD: postgresPassword,
    POSTGRES_DB: opts.dbName,
    DATABASE_URL: databaseUrl,
    JWT_SECRET: jwtSecret,
    JWT_REFRESH_SECRET: jwtRefreshSecret,
    CREDENTIALS_ENCRYPTION_KEY: credentialsEncryptionKey,
    AUDIT_HMAC_KEY: auditHmacKey,
    BOOTSTRAP_ADMIN_EMAIL: opts.adminEmail,
    BOOTSTRAP_ADMIN_PASSWORD: adminPassword,
    BOOTSTRAP_ADMIN_NAME: opts.adminName,
    BOOTSTRAP_ADMIN_MUST_CHANGE_PASSWORD: 'true',
    SKIP_SEED: opts.skipSeed ? 'true' : 'false',
    SNAPSHOT_JOB: 'on',
    BILLING_TIMEZONE: opts.timezone,
    SNAPSHOT_TIMEZONE: opts.timezone,
    WMS_BIND_HOST: opts.bindHost,
    WMS_HTTP_PORT: String(opts.httpPort),
    EXTRA_CORS_ORIGINS: opts.corsOrigins || '',
    CHERRY_WMS_TAG: opts.imageTag || 'latest',
    WORKER_MODE: 'all',
    SLOW_REQUEST_MS: '500',
    METRICS_TOKEN: generateHexSecret(24),
    BACKUP_RETENTION_DAYS: '30',
  };
}

function formatEnvValue(val) {
  const s = String(val ?? '');
  if (s === '') return '';
  if (/[\s#"'`$]/.test(s)) {
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return s;
}

export function renderEnvFile(values) {
  const timestamp = new Date().toISOString();
  const lines = [
    '# ── Cherry WMS Self-Hosting Environment (auto-generated by scripts/init-env.mjs) ──',
    `# Generated at: ${timestamp}`,
    '# KEEP THIS FILE PRIVATE (chmod 600). NEVER commit it to Git.',
    '# IMPORTANT: Back up CREDENTIALS_ENCRYPTION_KEY in a password manager — losing it',
    '# prevents decrypting saved carrier/Shopify/WooCommerce credentials in PostgreSQL.',
    '',
    '# PostgreSQL (bundled in docker-compose.selfhost.yml)',
    `POSTGRES_USER=${formatEnvValue(values.POSTGRES_USER)}`,
    `POSTGRES_PASSWORD=${formatEnvValue(values.POSTGRES_PASSWORD)}`,
    `POSTGRES_DB=${formatEnvValue(values.POSTGRES_DB)}`,
    `DATABASE_URL=${formatEnvValue(values.DATABASE_URL)}`,
    '',
    '# Cryptographic signing & AES-256-GCM encryption keys (256-bit random)',
    `JWT_SECRET=${formatEnvValue(values.JWT_SECRET)}`,
    `JWT_REFRESH_SECRET=${formatEnvValue(values.JWT_REFRESH_SECRET)}`,
    `CREDENTIALS_ENCRYPTION_KEY=${formatEnvValue(values.CREDENTIALS_ENCRYPTION_KEY)}`,
    `AUDIT_HMAC_KEY=${formatEnvValue(values.AUDIT_HMAC_KEY || '')}`,
    '',
    '# First-boot SUPER_ADMIN account (applied only when zero SUPER_ADMIN rows exist)',
    `BOOTSTRAP_ADMIN_EMAIL=${formatEnvValue(values.BOOTSTRAP_ADMIN_EMAIL)}`,
    `BOOTSTRAP_ADMIN_PASSWORD=${formatEnvValue(values.BOOTSTRAP_ADMIN_PASSWORD)}`,
    `BOOTSTRAP_ADMIN_NAME=${formatEnvValue(values.BOOTSTRAP_ADMIN_NAME)}`,
    `BOOTSTRAP_ADMIN_MUST_CHANGE_PASSWORD=${formatEnvValue(values.BOOTSTRAP_ADMIN_MUST_CHANGE_PASSWORD)}`,
    '',
    '# Production mode, image version, worker isolation & scheduling',
    `CHERRY_WMS_TAG=${formatEnvValue(values.CHERRY_WMS_TAG || 'latest')}`,
    `WORKER_MODE=${formatEnvValue(values.WORKER_MODE || 'all')}`,
    `SKIP_SEED=${formatEnvValue(values.SKIP_SEED)}`,
    `SNAPSHOT_JOB=${formatEnvValue(values.SNAPSHOT_JOB)}`,
    `BILLING_TIMEZONE=${formatEnvValue(values.BILLING_TIMEZONE)}`,
    `SNAPSHOT_TIMEZONE=${formatEnvValue(values.SNAPSHOT_TIMEZONE)}`,
    `BACKUP_RETENTION_DAYS=${formatEnvValue(values.BACKUP_RETENTION_DAYS)}`,
    '',
    '# Observability & protected Prometheus /api/v1/metrics token (min 16 chars)',
    `SLOW_REQUEST_MS=${formatEnvValue(values.SLOW_REQUEST_MS || '500')}`,
    `METRICS_TOKEN=${formatEnvValue(values.METRICS_TOKEN || '')}`,
    '',
    '# Network binding (keep 127.0.0.1 behind Caddy/Nginx/Cloudflare Tunnel; use 0.0.0.0 only on trusted LAN)',
    `WMS_BIND_HOST=${formatEnvValue(values.WMS_BIND_HOST)}`,
    `WMS_HTTP_PORT=${formatEnvValue(values.WMS_HTTP_PORT)}`,
    `EXTRA_CORS_ORIGINS=${formatEnvValue(values.EXTRA_CORS_ORIGINS)}`,
    '',
    '# Optional integrations & alerts',
    '#OPS_ALERT_WEBHOOK_URL=',
    '#EASYPOST_WEBHOOK_SECRET=',
    '#BILLING_TAX_REG_NO=',
    '',
  ];
  return lines.join('\n');
}

export function writeInitEnvFile(opts) {
  if (fs.existsSync(opts.outPath) && !opts.force) {
    throw new Error(
      `Refusing to overwrite existing file: ${opts.outPath}\n` +
        `Rotating JWT_SECRET or CREDENTIALS_ENCRYPTION_KEY on an existing deployment will invalidate sessions and encrypted carrier/store tokens.\n` +
        `Pass --force ONLY if you intentionally want to replace this file.`,
    );
  }
  const values = generateSelfHostEnv(opts);
  const content = renderEnvFile(values);
  fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
  fs.writeFileSync(opts.outPath, content, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(opts.outPath, 0o600);
  } catch {
    // Windows NTFS ignores POSIX chmod bits; safe to continue.
  }
  return { outPath: opts.outPath, values };
}

function printHelp() {
  console.log(`Cherry WMS Self-Hosting Environment Generator

Usage:
  node scripts/init-env.mjs [options]

Options:
  --out <path>            Output env file path (default: ./.env)
  --admin-email <email>   Initial SUPER_ADMIN email (default: admin@cherry-wms.local)
  --admin-name <name>     Initial SUPER_ADMIN display name (default: Warehouse Admin)
  --admin-password <pwd>  Optional custom initial password (>= 8 chars; auto-generated if omitted)
  --timezone <iana>       Billing & snapshot timezone (default: UTC, e.g. America/Toronto)
  --port <port>           Host HTTP port for frontend (default: 8080)
  --bind-host <ip>        Host bind IP (default: 127.0.0.1; use 0.0.0.0 on trusted LAN NAS)
  --cors-origin <url>     Allowed external HTTPS origin (e.g. https://wms.example.com)
  --image-tag <tag>       GHCR image tag for selfhost compose (default: latest, e.g. 1.0.0)
  --db-host <host>        PostgreSQL host for DATABASE_URL (default: postgres)
  --db-port <port>        PostgreSQL port (default: 5432)
  --with-demo             Set SKIP_SEED=false to seed sample customers/warehouses
  --force                 Overwrite an existing env file (DANGER on live deployments)
  -h, --help              Show this help message`);
}

function main() {
  const opts = parseInitEnvArgs(process.argv);
  if (opts.help) {
    printHelp();
    return;
  }
  const { outPath, values } = writeInitEnvFile(opts);
  console.log('=== Cherry WMS Self-Host Environment Ready ===');
  console.log(`Written:      ${outPath} (mode 0600)`);
  console.log(`Seed mode:    SKIP_SEED=${values.SKIP_SEED} (${values.SKIP_SEED === 'true' ? 'clean production DB' : 'sample/demo data enabled'})`);
  console.log(`Admin Email:  ${values.BOOTSTRAP_ADMIN_EMAIL}`);
  console.log(`Admin Pass:   (saved in ${path.basename(outPath)} under BOOTSTRAP_ADMIN_PASSWORD; forced change on first login)`);
  console.log(`Secrets:      JWT_SECRET (64 hex), JWT_REFRESH_SECRET (64 hex), CREDENTIALS_ENCRYPTION_KEY (64 hex), AUDIT_HMAC_KEY (64 hex), POSTGRES_PASSWORD (32 hex)`);
  console.log('');
  console.log('Next steps:');
  console.log('  1. Back up CREDENTIALS_ENCRYPTION_KEY from the generated env file to your password manager.');
  console.log('  2. Launch stack (prebuilt GHCR images): docker compose -f docker-compose.selfhost.yml --profile backup up -d');
  console.log('     (Or add --build to compile locally from source)');
  console.log(`  3. Open browser:   http://${values.WMS_BIND_HOST === '0.0.0.0' ? '<your-server-ip>' : '127.0.0.1'}:${values.WMS_HTTP_PORT}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    main();
  } catch (err) {
    console.error('INIT-ENV FAILED:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
