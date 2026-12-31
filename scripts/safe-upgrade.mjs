#!/usr/bin/env node
/**
 * Cherry WMS — Zero-Anxiety Self-Hosted Backup, Upgrade, Verification & Rollback 2.0 (PRD-408)
 *
 * Designed for NAS (Synology / TrueNAS / Unraid) and single-VPS Docker deployments,
 * as well as direct PostgreSQL deployments (`--direct`).
 *
 * Safety Guarantees:
 * - Zero hardcoded credentials; strictly redacts DB URLs, tokens, and secrets from stderr/logs.
 * - Supports `--dry-run` on backup, upgrade, and rollback for non-destructive operational drills.
 * - Requires explicit `--yes` (or `--confirm-destructive`) before any destructive rollback.
 * - Never destroys persistent Docker volumes (`pg_data`, `export_data`, `evidence_data`).
 * - Records pre-upgrade Docker image IDs/digests in `<dump>.manifest.json` so rollback can
 *   restore BOTH the verified PostgreSQL dump AND previous container images.
 *
 * Commands:
 *   backup          Create a verified custom-format pg_dump + 12-table TOC + SHA-256 + manifest
 *                   (optional `--include-evidence` archives `/app/data/evidence` with SHA-256)
 *   upgrade         1) Pre-upgrade verified backup + image digest manifest
 *                   2) Apply pending idempotent SQL migrations (scripts/migrate-sql.mjs up)
 *                   3) Rebuild & roll out backend + frontend (+ worker if running)
 *                   4) Probe health endpoint; print exact rollback command on any failure
 *   rollback        1) Verify backup SHA-256 sidecar, 12-table TOC & evidence archive (if in manifest) BEFORE touching DB
 *                   2) Stop backend/worker containers (Compose mode; volumes untouched)
 *                   3) Cleanly restore public schema from verified dump (`--exit-on-error`)
 *                   4) If manifest records `evidenceArchive`: snapshot current `/app/data/evidence` first (zero-data-loss safety tar + SHA-256), then restore verified evidence archive cleanly
 *                   5) Restore recorded pre-upgrade container image tags from manifest (if present)
 *                   6) Restart services & verify health endpoint
 *   verify-backup   Verify any .dump file against its .dump.sha256 sidecar (and evidence tar if in manifest)
 *
 * Usage:
 *   node scripts/safe-upgrade.mjs backup --dry-run
 *   node scripts/safe-upgrade.mjs backup --include-evidence
 *   node scripts/safe-upgrade.mjs upgrade --dry-run
 *   node scripts/safe-upgrade.mjs upgrade
 *   node scripts/safe-upgrade.mjs verify-backup --backup backups/upgrades/pre-upgrade-20261228-120000.dump
 *   node scripts/safe-upgrade.mjs rollback --backup backups/upgrades/pre-upgrade-20261228-120000.dump --dry-run
 *   node scripts/safe-upgrade.mjs rollback --backup backups/upgrades/pre-upgrade-20261228-120000.dump --yes
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

/** PRD-408: Expanded 12-table core TOC verification guard. */
export const CORE_TOC_TABLES = [
  'User',
  'Warehouse',
  'Customer',
  'Product',
  'Location',
  'Inventory',
  'ReceivingOrder',
  'OutboundOrder',
  'CustomerBill',
  'OperationLog',
  'InventoryTransaction',
  'JobLock',
];

export function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function writeSha256Sidecar(filePath, digest = computeFileSha256(filePath)) {
  const sidecarPath = `${filePath}.sha256`;
  const line = `${digest}  ${path.basename(filePath)}\n`;
  fs.writeFileSync(sidecarPath, line, 'utf8');
  return { sidecarPath, digest };
}

export function verifySha256Sidecar(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Backup file not found: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (stat.size === 0) {
    throw new Error(`Backup file is empty (0 bytes): ${filePath}`);
  }
  const sidecarPath = `${filePath}.sha256`;
  if (!fs.existsSync(sidecarPath)) {
    throw new Error(`Missing SHA-256 checksum sidecar: ${sidecarPath}`);
  }
  const raw = fs.readFileSync(sidecarPath, 'utf8').trim();
  const match = raw.match(/^([a-fA-F0-9]{64})\b/);
  if (!match) {
    throw new Error(`Invalid SHA-256 sidecar format in ${sidecarPath}`);
  }
  const expected = match[1].toLowerCase();
  const actual = computeFileSha256(filePath).toLowerCase();
  const expectedBuf = Buffer.from(expected, 'hex');
  const actualBuf = Buffer.from(actual, 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error(
      `SHA-256 checksum mismatch for ${path.basename(filePath)}! expected=${expected} actual=${actual}`,
    );
  }
  return { ok: true, digest: actual, bytes: stat.size, sidecarPath };
}

export function validateDumpToc(tocText, requiredTables = CORE_TOC_TABLES) {
  const text = String(tocText ?? '');
  const missing = [];
  for (const tbl of requiredTables) {
    const re = new RegExp(`TABLE\\s+(?:DATA\\s+)?public\\s+"?${tbl}"?(?:\\s|$)`, 'm');
    if (!re.test(text)) {
      missing.push(tbl);
    }
  }
  return { ok: missing.length === 0, missing };
}

export function redactSensitiveText(input) {
  return String(input ?? '')
    .replace(/(postgres(?:ql)?:\/\/[^:\s/@]+:)([^@\s]+)(@)/gi, '$1***$3')
    .replace(/\b(Bearer|ApiKey|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 ***')
    .replace(
      /\b(PGPASSWORD|POSTGRES_PASSWORD|JWT_SECRET|JWT_REFRESH_SECRET|CREDENTIALS_ENCRYPTION_KEY|AUDIT_HMAC_KEY|METRICS_TOKEN|password|secret|token)\s*=\s*([^\s,;'"&]+)/gi,
      '$1=***',
    );
}

export function manifestPathForDump(dumpPath) {
  return `${dumpPath}.manifest.json`;
}

export function writeUpgradeManifest(dumpPath, payload) {
  const manifestPath = manifestPathForDump(dumpPath);
  const safePayload = {
    version: 2,
    createdAt: payload.createdAt || new Date().toISOString(),
    mode: payload.mode || 'compose',
    composeFile: payload.composeFile ? path.basename(payload.composeFile) : null,
    dumpFile: path.basename(dumpPath),
    dumpSha256: payload.dumpSha256 || null,
    images: payload.images || {},
    evidenceArchive: payload.evidenceArchive || null,
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(safePayload, null, 2)}\n`, 'utf8');
  return { manifestPath, manifest: safePayload };
}

export function readUpgradeManifest(dumpPath) {
  const manifestPath = manifestPathForDump(dumpPath);
  if (!fs.existsSync(manifestPath)) return null;
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid upgrade manifest JSON: ${manifestPath}`);
  }
  return { manifestPath, manifest: parsed };
}

export function parseSimpleEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const content = fs.readFileSync(filePath, 'utf8');
  const out = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\(["\\])/g, '$1');
    } else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function parseUpgradeArgs(argv = process.argv) {
  const opts = {
    command: 'upgrade',
    composeFile: path.join(ROOT, 'docker-compose.selfhost.yml'),
    envFile: '',
    direct: false,
    explicitUrl: '',
    backupDir: path.join(ROOT, 'backups', 'upgrades'),
    backupPath: '',
    dbOnly: false,
    includeEvidence: false,
    buildFromSource: false,
    noPull: false,
    noBuild: false,
    dryRun: false,
    yes: false,
    skipChecksum: false,
    healthUrl: '',
    healthTimeoutSec: 90,
    help: false,
  };

  let idx = 2;
  if (argv[idx] && ['backup', 'upgrade', 'rollback', 'verify-backup'].includes(argv[idx])) {
    opts.command = argv[idx];
    idx += 1;
  }

  for (let i = idx; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      i += 1;
      return argv[i];
    };
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--direct') opts.direct = true;
    else if (a === '--db-only') opts.dbOnly = true;
    else if (a === '--include-evidence') opts.includeEvidence = true;
    else if (a === '--build') opts.buildFromSource = true;
    else if (a === '--no-pull') opts.noPull = true;
    else if (a === '--no-build') {
      opts.noBuild = true;
      opts.noPull = true;
    } else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--yes' || a === '--confirm-destructive') opts.yes = true;
    else if (a === '--skip-checksum') opts.skipChecksum = true;
    else if (a === '--compose' || a === '-f') opts.composeFile = path.resolve(next());
    else if (a === '--env-file') opts.envFile = path.resolve(next());
    else if (a === '--url') opts.explicitUrl = next().trim();
    else if (a === '--backup-dir') opts.backupDir = path.resolve(next());
    else if (a === '--backup') opts.backupPath = path.resolve(next());
    else if (a === '--rollback') {
      opts.command = 'rollback';
      opts.backupPath = path.resolve(next());
    } else if (a === '--health-url') opts.healthUrl = next().trim();
    else if (a === '--health-timeout') opts.healthTimeoutSec = Number(next());
    else throw new Error(`Unknown option: ${a}`);
  }

  if (!opts.envFile) {
    opts.envFile = opts.direct ? path.join(ROOT, 'wms-backend', '.env') : path.join(ROOT, '.env');
  }
  if (!Number.isFinite(opts.healthTimeoutSec) || opts.healthTimeoutSec < 5) {
    throw new Error(`Invalid --health-timeout: ${opts.healthTimeoutSec}`);
  }
  return opts;
}

function makeTimestamp(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`
  );
}

export function buildUpgradePlan(opts, envVars = {}) {
  const stamp = makeTimestamp();
  const prefix = opts.command === 'backup' ? 'manual-backup' : 'pre-upgrade';
  const dumpPath = path.join(opts.backupDir, `${prefix}-${stamp}.dump`);
  const evidencePath = `${dumpPath}.evidence.tar.gz`;
  const manifestPath = manifestPathForDump(dumpPath);
  const pgUser = envVars.POSTGRES_USER || 'cherry';
  const pgDb = envVars.POSTGRES_DB || 'cherry_wms';
  const httpPort = envVars.WMS_HTTP_PORT || '8080';
  const rawBindHost = String(envVars.WMS_BIND_HOST || '').trim();
  const probeHost =
    !rawBindHost || rawBindHost === '0.0.0.0' || rawBindHost === '::' || rawBindHost === '[::]'
      ? '127.0.0.1'
      : rawBindHost.includes(':') && !rawBindHost.startsWith('[')
        ? `[${rawBindHost}]`
        : rawBindHost;
  const healthUrl = opts.healthUrl || `http://${probeHost}:${httpPort}/api/v1/health/ready`;

  const composeBase = ['compose', '--env-file', opts.envFile, '-f', opts.composeFile];
  const workerProfileEnabled = String(envVars.WORKER_MODE || '').trim().toLowerCase() === 'api';
  const composeWithWorkerProfile = [...composeBase, '--profile', 'worker'];
  const rolloutComposeBase = workerProfileEnabled ? composeWithWorkerProfile : composeBase;
  const rolloutServices = workerProfileEnabled
    ? ['backend', 'frontend', 'worker']
    : ['backend', 'frontend'];

  const backupSteps = opts.direct
    ? [
        `pg_dump --format=custom --compress=6 --no-owner --no-privileges -> ${dumpPath}`,
        `verify 12-table TOC + write ${dumpPath}.sha256 + ${manifestPath}`,
      ]
    : [
        `record pre-upgrade image digests (backend, frontend, worker) -> ${manifestPath}`,
        `docker ${composeBase.join(' ')} exec -T postgres pg_dump -U ${pgUser} -d ${pgDb} --format=custom --compress=6 --no-owner --no-privileges > ${dumpPath}`,
        `verify 12-table TOC + write ${dumpPath}.sha256`,
        ...(opts.includeEvidence
          ? [`archive /app/data/evidence -> ${evidencePath} + .sha256`]
          : []),
      ];

  const upgradeSteps = opts.direct
    ? [
        ...backupSteps,
        `node scripts/migrate-sql.mjs up --allow-prod`,
        ...(opts.dbOnly ? [] : [`probe ${healthUrl}`]),
      ]
    : [
        ...backupSteps,
        ...(opts.buildFromSource
          ? [`docker ${composeBase.join(' ')} build init-db`]
          : opts.noPull
            ? []
            : [
                `docker ${rolloutComposeBase.join(' ')} pull ${opts.dbOnly ? 'init-db' : ['init-db', ...rolloutServices].join(' ')}`,
              ]),
        `docker ${composeBase.join(' ')} run --rm init-db node /workspace-scripts/migrate-sql.mjs up --allow-prod`,
        ...(opts.dbOnly
          ? []
          : [
              `docker ${rolloutComposeBase.join(' ')} up -d ${opts.buildFromSource ? '--build ' : ''}${rolloutServices.join(' ')}`.trim(),
              `probe ${healthUrl} (timeout ${opts.healthTimeoutSec}s)`,
            ]),
      ];

  return {
    mode: opts.direct ? 'direct' : 'compose',
    dumpPath,
    evidencePath,
    manifestPath,
    pgUser,
    pgDb,
    healthUrl,
    composeBase,
    composeWithWorkerProfile,
    workerProfileEnabled,
    rolloutComposeBase,
    rolloutServices,
    steps: opts.command === 'backup' ? backupSteps : upgradeSteps,
  };
}

function runChecked(bin, args, options = {}) {
  const res = spawnSync(bin, args, {
    cwd: ROOT,
    stdio: options.stdio ?? 'inherit',
    encoding: options.encoding ?? 'utf8',
    env: options.env ?? process.env,
  });
  if (res.error) {
    throw new Error(`Failed to execute ${bin}: ${redactSensitiveText(res.error.message)}`);
  }
  if (res.status !== 0) {
    const safeArgs = args.map((a) => redactSensitiveText(a)).join(' ');
    const stderr =
      typeof res.stderr === 'string' && res.stderr.trim()
        ? `\n${redactSensitiveText(res.stderr.trim())}`
        : '';
    throw new Error(`Command exited with code ${res.status}: ${bin} ${safeArgs}${stderr}`);
  }
  return res;
}

function captureComposeImageDigests(plan) {
  const services = ['backend', 'frontend', 'worker'];
  const images = {};
  for (const svc of services) {
    const queryBase = svc === 'worker' ? [...plan.composeBase, '--profile', 'worker'] : plan.composeBase;
    const ps = spawnSync('docker', [...queryBase, 'ps', '-q', svc], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    const containerId = (ps.stdout || '').trim().split(/\r?\n/)[0]?.trim();
    if (!containerId) continue;

    const inspect = spawnSync(
      'docker',
      ['inspect', '--format', '{{.Config.Image}}||{{.Image}}', containerId],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' },
    );
    if (inspect.status !== 0) continue;
    const [imageRef, imageId] = (inspect.stdout || '').trim().split('||');
    if (!imageRef && !imageId) continue;

    let repoDigest = null;
    if (imageId) {
      const digestRes = spawnSync(
        'docker',
        ['image', 'inspect', '--format', '{{index .RepoDigests 0}}', imageId],
        { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' },
      );
      const rawDigest = (digestRes.stdout || '').trim();
      if (digestRes.status === 0 && rawDigest && rawDigest !== '<no value>') {
        repoDigest = rawDigest;
      }
    }
    images[svc] = {
      imageRef: imageRef || null,
      imageId: imageId || null,
      repoDigest,
    };
  }
  return images;
}

function streamEvidenceBackupCompose(plan) {
  fs.mkdirSync(path.dirname(plan.evidencePath), { recursive: true });
  const fd = fs.openSync(plan.evidencePath, 'w', 0o600);
  let failed = false;
  try {
    const res = spawnSync(
      'docker',
      [...plan.composeBase, 'exec', '-T', 'backend', 'tar', '-czf', '-', '-C', '/app/data/evidence', '.'],
      { cwd: ROOT, stdio: ['ignore', fd, 'pipe'] },
    );
    if (res.error) throw new Error(`evidence tar failed: ${redactSensitiveText(res.error.message)}`);
    if (res.status !== 0) {
      throw new Error(
        `evidence tar failed (exit ${res.status}): ${redactSensitiveText(String(res.stderr ?? '').trim())}`,
      );
    }
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    fs.closeSync(fd);
    if (failed) {
      try {
        fs.unlinkSync(plan.evidencePath);
      } catch {
        // ignore cleanup error
      }
    }
  }
  const { digest } = writeSha256Sidecar(plan.evidencePath);
  return { file: path.basename(plan.evidencePath), sha256: digest };
}

function capturePreRollbackEvidenceCompose(plan, outputPath) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const fd = fs.openSync(outputPath, 'w', 0o600);
  let failed = false;
  try {
    const res = spawnSync(
      'docker',
      [
        ...plan.composeBase,
        'run',
        '--rm',
        '--no-deps',
        '-T',
        '--entrypoint',
        'sh',
        'backend',
        '-c',
        'mkdir -p /app/data/evidence && tar -czf - -C /app/data/evidence .',
      ],
      { cwd: ROOT, stdio: ['ignore', fd, 'pipe'] },
    );
    if (res.error) {
      throw new Error(`pre-rollback evidence snapshot failed: ${redactSensitiveText(res.error.message)}`);
    }
    if (res.status !== 0) {
      throw new Error(
        `pre-rollback evidence snapshot failed (exit ${res.status}): ${redactSensitiveText(String(res.stderr ?? '').trim())}`,
      );
    }
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    fs.closeSync(fd);
    if (failed) {
      try {
        fs.unlinkSync(outputPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
  const { sidecarPath, digest } = writeSha256Sidecar(outputPath);
  return { path: outputPath, sidecarPath, sha256: digest };
}

function restoreEvidenceCompose(plan, archivePath) {
  const fd = fs.openSync(archivePath, 'r');
  try {
    const res = spawnSync(
      'docker',
      [
        ...plan.composeBase,
        'run',
        '--rm',
        '--no-deps',
        '-T',
        '--entrypoint',
        'sh',
        'backend',
        '-c',
        'mkdir -p /app/data/evidence && find /app/data/evidence -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + && tar -xzf - -C /app/data/evidence',
      ],
      { cwd: ROOT, stdio: [fd, 'inherit', 'pipe'], encoding: 'utf8' },
    );
    if (res.error) {
      throw new Error(`evidence restore failed: ${redactSensitiveText(res.error.message)}`);
    }
    if (res.status !== 0) {
      throw new Error(
        `evidence restore failed (exit ${res.status}): ${redactSensitiveText((res.stderr || '').trim())}`,
      );
    }
  } finally {
    fs.closeSync(fd);
  }
}

function streamBackupCompose(plan) {
  fs.mkdirSync(path.dirname(plan.dumpPath), { recursive: true });
  const fd = fs.openSync(plan.dumpPath, 'w', 0o600);
  let failed = false;
  try {
    const res = spawnSync(
      'docker',
      [
        ...plan.composeBase,
        'exec',
        '-T',
        'postgres',
        'pg_dump',
        '-U',
        plan.pgUser,
        '-d',
        plan.pgDb,
        '--format=custom',
        '--compress=6',
        '--no-owner',
        '--no-privileges',
      ],
      { cwd: ROOT, stdio: ['ignore', fd, 'pipe'] },
    );
    if (res.error) throw new Error(`docker exec pg_dump failed: ${redactSensitiveText(res.error.message)}`);
    if (res.status !== 0) {
      throw new Error(
        `pg_dump failed (exit ${res.status}): ${redactSensitiveText(String(res.stderr ?? '').trim())}`,
      );
    }
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    fs.closeSync(fd);
    if (failed) {
      try {
        fs.unlinkSync(plan.dumpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function streamBackupDirect(plan, dbUrl) {
  fs.mkdirSync(path.dirname(plan.dumpPath), { recursive: true });
  const pgDumpBin = process.env.PG_DUMP || 'pg_dump';
  const res = spawnSync(
    pgDumpBin,
    [
      '--format=custom',
      '--compress=6',
      '--no-owner',
      '--no-privileges',
      '--file',
      plan.dumpPath,
      dbUrl,
    ],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' },
  );
  if (res.error) throw new Error(`pg_dump failed: ${redactSensitiveText(res.error.message)}`);
  if (res.status !== 0) {
    try {
      fs.unlinkSync(plan.dumpPath);
    } catch {
      // ignore
    }
    throw new Error(
      `pg_dump failed (exit ${res.status}): ${redactSensitiveText((res.stderr || '').trim())}`,
    );
  }
}

function inspectDumpToc(opts, plan, dumpPath) {
  const fd = fs.openSync(dumpPath, 'r');
  try {
    const res = opts.direct
      ? spawnSync(process.env.PG_RESTORE || 'pg_restore', ['--list', dumpPath], {
          cwd: ROOT,
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
        })
      : spawnSync('docker', [...plan.composeBase, 'exec', '-T', 'postgres', 'pg_restore', '--list'], {
          cwd: ROOT,
          stdio: [fd, 'pipe', 'pipe'],
          encoding: 'utf8',
        });
    if (res.error) throw new Error(`pg_restore --list failed: ${redactSensitiveText(res.error.message)}`);
    if (res.status !== 0) {
      throw new Error(
        `pg_restore --list failed (exit ${res.status}): ${redactSensitiveText((res.stderr || '').trim())}`,
      );
    }
    return res.stdout || '';
  } finally {
    fs.closeSync(fd);
  }
}

async function waitForHealth(url, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000;
  let lastErr = 'no response';
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (resp.ok) {
        return { ok: true, status: resp.status };
      }
      lastErr = `HTTP ${resp.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Health check timed out after ${timeoutSec}s (${url}): ${redactSensitiveText(lastErr)}`);
}

function executeVerifiedBackup(opts, plan, dbUrl) {
  const images = opts.direct ? {} : captureComposeImageDigests(plan);
  if (opts.direct) {
    streamBackupDirect(plan, dbUrl);
  } else {
    streamBackupCompose(plan);
  }

  let tocText;
  try {
    tocText = inspectDumpToc(opts, plan, plan.dumpPath);
  } catch (err) {
    try {
      fs.unlinkSync(plan.dumpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  const tocCheck = validateDumpToc(tocText);
  if (!tocCheck.ok) {
    try {
      fs.unlinkSync(plan.dumpPath);
    } catch {
      // ignore cleanup error
    }
    throw new Error(
      `Backup failed 12-table TOC verification (missing core tables: ${tocCheck.missing.join(', ')}). Aborting before touching DB.`,
    );
  }

  const { sidecarPath, digest } = writeSha256Sidecar(plan.dumpPath);
  const verified = verifySha256Sidecar(plan.dumpPath);

  let evidenceArchive = null;
  if (opts.includeEvidence && !opts.direct) {
    evidenceArchive = streamEvidenceBackupCompose(plan);
  }

  const { manifestPath } = writeUpgradeManifest(plan.dumpPath, {
    mode: plan.mode,
    composeFile: opts.direct ? null : opts.composeFile,
    dumpSha256: digest,
    images,
    evidenceArchive,
  });

  console.log(`  [OK] Backup verified (${verified.bytes} bytes, sha256=${digest.slice(0, 16)}...)`);
  console.log(`  [OK] Checksum written: ${sidecarPath}`);
  console.log(`  [OK] Manifest written: ${manifestPath}`);
  if (evidenceArchive) {
    console.log(`  [OK] Evidence archive: ${evidenceArchive.file} (sha256=${evidenceArchive.sha256.slice(0, 16)}...)`);
  }
  return { verified, digest, sidecarPath, manifestPath, images, evidenceArchive };
}

async function runBackup(opts) {
  if (!opts.direct && !fs.existsSync(opts.composeFile)) {
    throw new Error(`Compose file not found: ${opts.composeFile}`);
  }
  const envVars = { ...parseSimpleEnvFile(opts.envFile), ...process.env };
  const dbUrl = opts.explicitUrl || envVars.DATABASE_URL || '';
  if (opts.direct && !dbUrl) {
    throw new Error(`DATABASE_URL missing (checked --url, process.env, and ${opts.envFile})`);
  }
  if (!opts.direct && !opts.dryRun && !fs.existsSync(opts.envFile)) {
    throw new Error(`Environment file not found: ${opts.envFile}. Run: node scripts/init-env.mjs`);
  }

  const plan = buildUpgradePlan(opts, envVars);
  console.log('=== Cherry WMS Verified Backup ===');
  console.log(`Mode:       ${plan.mode}`);
  console.log(`Env file:   ${opts.envFile}`);
  console.log(`Backup out: ${plan.dumpPath}`);
  if (opts.dryRun) {
    console.log('\n[DRY-RUN] Planned backup steps (nothing executed):');
    plan.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
    return;
  }

  executeVerifiedBackup(opts, plan, dbUrl);
  console.log('\nBACKUP COMPLETE.');
}

async function runUpgrade(opts) {
  if (!opts.direct && !fs.existsSync(opts.composeFile)) {
    throw new Error(`Compose file not found: ${opts.composeFile}`);
  }
  const envVars = { ...parseSimpleEnvFile(opts.envFile), ...process.env };
  const dbUrl = opts.explicitUrl || envVars.DATABASE_URL || '';
  if (opts.direct && !dbUrl) {
    throw new Error(`DATABASE_URL missing (checked --url, process.env, and ${opts.envFile})`);
  }
  if (!opts.direct && !fs.existsSync(opts.envFile)) {
    throw new Error(`Environment file not found: ${opts.envFile}. Run: node scripts/init-env.mjs`);
  }

  const plan = buildUpgradePlan(opts, envVars);

  console.log('=== Cherry WMS Safe Upgrade ===');
  console.log(`Mode:       ${plan.mode}`);
  console.log(`Env file:   ${opts.envFile}`);
  console.log(`Backup out: ${plan.dumpPath}`);
  if (opts.dryRun) {
    console.log('\n[DRY-RUN] Planned steps (nothing executed):');
    plan.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
    return;
  }

  // Step 1: Verified pre-upgrade backup + image digest manifest
  console.log('\n[1/4] Creating pre-upgrade PostgreSQL backup & image manifest...');
  executeVerifiedBackup(opts, plan, dbUrl);

  const rollbackCmd =
    `node scripts/safe-upgrade.mjs rollback --backup "${plan.dumpPath}" --yes` +
    (opts.direct ? ` --direct --env-file "${opts.envFile}"` : ` -f "${opts.composeFile}" --env-file "${opts.envFile}"`);

  try {
    // Step 2: Apply pending additive SQL migrations
    console.log('\n[2/4] Applying pending additive SQL migrations...');
    if (opts.direct) {
      runChecked(process.execPath, [
        path.join(ROOT, 'scripts', 'migrate-sql.mjs'),
        'up',
        '--allow-prod',
        '--url',
        dbUrl,
      ]);
    } else {
      if (opts.buildFromSource) {
        runChecked('docker', [...plan.composeBase, 'build', 'init-db']);
      } else if (!opts.noPull) {
        const pullServices = opts.dbOnly ? ['init-db'] : ['init-db', ...plan.rolloutServices];
        runChecked('docker', [...plan.rolloutComposeBase, 'pull', ...pullServices]);
      }
      runChecked('docker', [
        ...plan.composeBase,
        'run',
        '--rm',
        'init-db',
        'node',
        '/workspace-scripts/migrate-sql.mjs',
        'up',
        '--allow-prod',
      ]);
    }

    // Step 3: Roll out containers (compose mode unless --db-only)
    if (!opts.direct && !opts.dbOnly) {
      console.log(`\n[3/4] Rolling out updated ${plan.rolloutServices.join(' & ')} containers...`);
      const upArgs = [...plan.rolloutComposeBase, 'up', '-d'];
      if (opts.buildFromSource) upArgs.push('--build');
      upArgs.push(...plan.rolloutServices);
      runChecked('docker', upArgs);
    } else {
      console.log('\n[3/4] Skipping container rollout (--direct or --db-only).');
    }

    // Step 4: Live health probe
    if (!opts.dbOnly) {
      console.log(`\n[4/4] Waiting for live health endpoint (${plan.healthUrl})...`);
      await waitForHealth(plan.healthUrl, opts.healthTimeoutSec);
      console.log('  [OK] Health endpoint returned HTTP 200.');
    } else {
      console.log('\n[4/4] Skipping HTTP health check (--db-only).');
    }

    console.log('\nUPGRADE COMPLETE.');
    console.log(`Pre-upgrade verified backup retained at: ${plan.dumpPath}`);
  } catch (err) {
    console.error('\nUPGRADE FAILED:', redactSensitiveText(err instanceof Error ? err.message : String(err)));
    console.error('\nTo restore both DB and pre-upgrade container images cleanly, run:');
    console.error(`  ${rollbackCmd}`);
    throw err;
  }
}

export function buildRollbackPlan(opts, plan, manifest = null) {
  const imageTargets = [];
  if (!opts.direct && !opts.dbOnly && manifest?.images && typeof manifest.images === 'object') {
    for (const [svc, info] of Object.entries(manifest.images)) {
      if (info && info.imageRef && (info.imageId || info.repoDigest)) {
        imageTargets.push({
          service: svc,
          imageRef: info.imageRef,
          source: info.imageId || info.repoDigest,
        });
      }
    }
  }
  const servicesToStart = imageTargets.length
    ? imageTargets.map((t) => t.service)
    : plan.workerProfileEnabled
      ? ['backend', 'frontend', 'worker']
      : ['backend', 'frontend'];
  if (plan.workerProfileEnabled && !servicesToStart.includes('worker')) {
    servicesToStart.push('worker');
  }
  const needsWorkerProfile = Boolean(plan.workerProfileEnabled || servicesToStart.includes('worker'));
  const startComposeBase = needsWorkerProfile
    ? [...plan.composeBase, '--profile', 'worker']
    : [...plan.composeBase];

  let evidenceRollback = null;
  const evMeta = manifest?.evidenceArchive;
  const evFile = typeof evMeta === 'string' ? evMeta : evMeta?.file;
  if (!opts.direct && !opts.dbOnly && evFile) {
    const archivePath = path.resolve(path.dirname(opts.backupPath), evFile);
    const exists = fs.existsSync(archivePath);
    const preRollbackPath = path.join(
      path.dirname(opts.backupPath),
      `pre-rollback-evidence-${makeTimestamp()}.tar.gz`,
    );
    evidenceRollback = {
      file: evFile,
      sha256: typeof evMeta === 'object' && evMeta?.sha256 ? String(evMeta.sha256) : null,
      archivePath,
      exists,
      preRollbackPath,
    };
  }

  const evidenceSteps = evidenceRollback
    ? evidenceRollback.exists
      ? [
          `verify evidence archive SHA-256 sidecar (${evidenceRollback.file})`,
          `create pre-rollback evidence safety snapshot of /app/data/evidence -> ${evidenceRollback.preRollbackPath} (+ .sha256)`,
          `restore /app/data/evidence cleanly from verified archive ${evidenceRollback.archivePath}`,
        ]
      : [
          `[WARN] manifest records evidenceArchive (${evidenceRollback.file}), but file is missing at ${evidenceRollback.archivePath} — rollback will refuse before touching live data unless restored or --db-only is passed`,
        ]
    : [];

  const steps = [
    `verify SHA-256 sidecar & 12-table TOC for ${opts.backupPath}`,
    ...(opts.direct
      ? [
          `recreate public schema on target PostgreSQL & run pg_restore --exit-on-error ${opts.backupPath}`,
        ]
      : [
          `stop backend (and --profile worker if running) without deleting any Docker volumes`,
          `recreate public schema in postgres container & stream pg_restore --exit-on-error`,
          ...evidenceSteps,
          ...imageTargets.map(
            (t) => `restore pre-upgrade ${t.service} image tag (${t.source} -> ${t.imageRef})`,
          ),
          `restart ${servicesToStart.join(' ')} (${needsWorkerProfile ? '--profile worker ' : ''}--no-build) & probe ${plan.healthUrl}`,
        ]),
  ];
  return {
    imageTargets,
    servicesToStart,
    needsWorkerProfile,
    startComposeBase,
    evidenceRollback,
    steps,
  };
}

async function runRollback(opts) {
  if (!opts.backupPath) {
    throw new Error('rollback requires --backup <path-to-dump>');
  }
  if (!opts.yes && !opts.dryRun) {
    throw new Error(
      'Refusing destructive rollback without --yes.\n' +
        `Re-run with --yes after confirming you want to restore ${opts.backupPath}, or pass --dry-run to drill safely.`,
    );
  }

  const envVars = { ...parseSimpleEnvFile(opts.envFile), ...process.env };
  const dbUrl = opts.explicitUrl || envVars.DATABASE_URL || '';
  if (opts.direct && !dbUrl) {
    throw new Error(`DATABASE_URL missing (checked --url, process.env, and ${opts.envFile})`);
  }
  if (!opts.direct && !opts.dryRun && !fs.existsSync(opts.envFile)) {
    throw new Error(`Environment file not found: ${opts.envFile}`);
  }
  if (!opts.direct && !opts.dryRun && !fs.existsSync(opts.composeFile)) {
    throw new Error(`Compose file not found: ${opts.composeFile}`);
  }
  const plan = buildUpgradePlan(opts, envVars);
  const manifestBundle = readUpgradeManifest(opts.backupPath);
  const rollbackPlan = buildRollbackPlan(opts, plan, manifestBundle?.manifest ?? null);

  console.log('=== Cherry WMS Verified Database & Image Rollback ===');
  console.log(`Mode:     ${plan.mode}`);
  console.log(`Backup:   ${opts.backupPath}`);
  console.log(`Manifest: ${manifestBundle ? manifestBundle.manifestPath : '(none — DB-only rollback)'}`);

  // Step 1: Mandatory SHA-256 verification BEFORE touching the database or live evidence
  if (opts.skipChecksum) {
    console.warn('[WARN] --skip-checksum passed: bypassing SHA-256 sidecar verification.');
    if (!fs.existsSync(opts.backupPath)) throw new Error(`Backup not found: ${opts.backupPath}`);
  } else {
    const check = verifySha256Sidecar(opts.backupPath);
    console.log(`  [OK] SHA-256 verified (${check.bytes} bytes, sha256=${check.digest.slice(0, 16)}...)`);
  }

  // Verify evidence archive recorded in manifest BEFORE touching live data
  if (rollbackPlan.evidenceRollback) {
    const ev = rollbackPlan.evidenceRollback;
    if (!ev.exists) {
      if (opts.dryRun) {
        console.warn(
          `  [WARN] Manifest records evidenceArchive (${ev.file}), but archive file is missing on disk: ${ev.archivePath}`,
        );
      } else {
        throw new Error(
          `Refusing rollback before touching live data: manifest records evidenceArchive (${ev.file}), ` +
            `but archive file is missing at ${ev.archivePath}. Restore the archive (and its .sha256 sidecar) or pass --db-only.`,
        );
      }
    } else if (!opts.skipChecksum) {
      const evCheck = verifySha256Sidecar(ev.archivePath);
      if (ev.sha256) {
        const expectedBuf = Buffer.from(ev.sha256.toLowerCase(), 'hex');
        const actualBuf = Buffer.from(evCheck.digest.toLowerCase(), 'hex');
        if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
          throw new Error(
            `Manifest SHA-256 mismatch for evidence archive ${ev.file}! expected=${ev.sha256} actual=${evCheck.digest}`,
          );
        }
      }
      console.log(
        `  [OK] Evidence archive SHA-256 verified (${evCheck.bytes} bytes, sha256=${evCheck.digest.slice(0, 16)}...)`,
      );
    }
  }

  if (opts.dryRun) {
    console.log('\n[DRY-RUN] Verified backup checksum; planned rollback steps (nothing mutated, volumes untouched):');
    rollbackPlan.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
    return;
  }

  // Step 2: Verify 12-table dump TOC before wiping public schema
  const tocText = inspectDumpToc(opts, plan, opts.backupPath);
  const tocCheck = validateDumpToc(tocText);
  if (!tocCheck.ok) {
    throw new Error(
      `Refusing rollback: dump TOC is missing core tables (${tocCheck.missing.join(', ')})`,
    );
  }
  console.log('  [OK] Dump TOC verified (all 12 core Cherry WMS tables present).');

  const hasEvidenceRestore = Boolean(!opts.direct && rollbackPlan.evidenceRollback?.exists);
  const totalSteps = hasEvidenceRestore ? 5 : 4;
  let stepNum = 0;

  // Step 3: Stop backend (and optional --profile worker) so no writes race with restore — NEVER remove volumes
  if (!opts.direct) {
    stepNum += 1;
    console.log(`\n[${stepNum}/${totalSteps}] Stopping backend/worker services (persistent volumes untouched)...`);
    runChecked('docker', [...plan.composeBase, 'stop', 'backend']);
    spawnSync('docker', [...plan.composeBase, '--profile', 'worker', 'stop', 'worker'], {
      cwd: ROOT,
      stdio: 'ignore',
    });
  }

  // Step 4: Recreate public schema cleanly & stream pg_restore
  stepNum += 1;
  console.log(`\n[${stepNum}/${totalSteps}] Restoring verified dump into public schema...`);
  if (opts.direct) {
    const psqlBin = process.env.PSQL || 'psql';
    const pgRestoreBin = process.env.PG_RESTORE || 'pg_restore';
    runChecked(psqlBin, [
      '-v',
      'ON_ERROR_STOP=1',
      dbUrl,
      '-c',
      'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;',
    ]);
    runChecked(pgRestoreBin, [
      '--exit-on-error',
      '--schema=public',
      '--no-owner',
      '--no-privileges',
      '--dbname',
      dbUrl,
      opts.backupPath,
    ]);
  } else {
    runChecked('docker', [
      ...plan.composeBase,
      'exec',
      '-T',
      'postgres',
      'psql',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      plan.pgUser,
      '-d',
      plan.pgDb,
      '-c',
      'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;',
    ]);
    const fd = fs.openSync(opts.backupPath, 'r');
    try {
      const res = spawnSync(
        'docker',
        [
          ...plan.composeBase,
          'exec',
          '-T',
          'postgres',
          'pg_restore',
          '--exit-on-error',
          '--schema=public',
          '--no-owner',
          '--no-privileges',
          '-U',
          plan.pgUser,
          '-d',
          plan.pgDb,
        ],
        { cwd: ROOT, stdio: [fd, 'inherit', 'pipe'], encoding: 'utf8' },
      );
      if (res.error) throw new Error(`pg_restore failed: ${redactSensitiveText(res.error.message)}`);
      if (res.status !== 0) {
        throw new Error(
          `pg_restore failed (exit ${res.status}): ${redactSensitiveText((res.stderr || '').trim())}`,
        );
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  // Step 4b (when evidenceArchive is recorded): pre-rollback safety tar + clean restore
  if (hasEvidenceRestore) {
    stepNum += 1;
    const ev = rollbackPlan.evidenceRollback;
    console.log(`\n[${stepNum}/${totalSteps}] Snapshotting current /app/data/evidence & restoring verified evidence archive...`);
    const safetySnap = capturePreRollbackEvidenceCompose(plan, ev.preRollbackPath);
    console.log(
      `  [OK] Pre-rollback evidence safety snapshot saved: ${safetySnap.path} (sha256=${safetySnap.sha256.slice(0, 16)}...)`,
    );
    restoreEvidenceCompose(plan, ev.archivePath);
    console.log(`  [OK] Evidence directory restored cleanly from ${ev.archivePath}`);
  }

  // Step 5: Restore recorded pre-upgrade container image tags (when manifest is present)
  if (!opts.direct && rollbackPlan.imageTargets.length > 0) {
    stepNum += 1;
    console.log(`\n[${stepNum}/${totalSteps}] Restoring pre-upgrade container images from manifest...`);
    for (const target of rollbackPlan.imageTargets) {
      const tagRes = spawnSync('docker', ['image', 'tag', target.source, target.imageRef], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      });
      if (tagRes.status === 0) {
        console.log(`  [OK] Tagged ${target.service}: ${target.imageRef} <- ${target.source}`);
      } else {
        console.warn(
          `  [WARN] Could not re-tag ${target.service} (${target.source}): ${redactSensitiveText((tagRes.stderr || '').trim())}`,
        );
      }
    }
  } else if (!opts.direct) {
    stepNum += 1;
    console.log(`\n[${stepNum}/${totalSteps}] No pre-upgrade image manifest found; keeping current container images.`);
  }

  // Step 6: Restart services & verify health
  if (!opts.direct) {
    stepNum += 1;
    const servicesToStart = rollbackPlan.servicesToStart;
    console.log(
      `\n[${stepNum}/${totalSteps}] Starting ${servicesToStart.join(', ')}${rollbackPlan.needsWorkerProfile ? ' (--profile worker)' : ''} & verifying health...`,
    );
    runChecked('docker', [...rollbackPlan.startComposeBase, 'up', '-d', '--no-build', ...servicesToStart]);
    await waitForHealth(plan.healthUrl, opts.healthTimeoutSec);
  }
  console.log('\nROLLBACK COMPLETE: database and recorded artifacts/images restored cleanly from verified backup.');
}

function runVerifyBackup(opts) {
  if (!opts.backupPath) {
    throw new Error('verify-backup requires --backup <path-to-dump>');
  }
  const res = verifySha256Sidecar(opts.backupPath);
  console.log(`BACKUP OK: ${opts.backupPath}`);
  console.log(`  Size:   ${res.bytes} bytes`);
  console.log(`  SHA256: ${res.digest}`);

  const manifestBundle = readUpgradeManifest(opts.backupPath);
  if (manifestBundle) {
    console.log(`  Manifest: ${manifestBundle.manifestPath}`);
    const ev = manifestBundle.manifest.evidenceArchive;
    if (ev?.file) {
      const evPath = path.join(path.dirname(opts.backupPath), ev.file);
      const evCheck = verifySha256Sidecar(evPath);
      console.log(`  Evidence OK: ${ev.file} (${evCheck.bytes} bytes, sha256=${evCheck.digest.slice(0, 16)}...)`);
    }
  }
}

function printHelp() {
  console.log(`Cherry WMS Safe Backup, Upgrade & Rollback Tool (v2.0)

Usage:
  node scripts/safe-upgrade.mjs backup [options]
  node scripts/safe-upgrade.mjs upgrade [options]
  node scripts/safe-upgrade.mjs rollback --backup <dump> --dry-run [options]
  node scripts/safe-upgrade.mjs rollback --backup <dump> --yes [options]
  node scripts/safe-upgrade.mjs verify-backup --backup <dump>

Options:
  -f, --compose <file>     Docker Compose file (default: docker-compose.selfhost.yml)
  --env-file <file>        Env file (default: ./.env for compose, wms-backend/.env for --direct)
  --direct                 Operate directly against DATABASE_URL using local pg_dump/pg_restore
  --url <pg_url>           Explicit PostgreSQL URL (for --direct mode)
  --backup-dir <dir>       Backup output folder (default: ./backups/upgrades)
  --backup <dump>          Backup .dump file path (for rollback / verify-backup)
  --include-evidence       Archive /app/data/evidence alongside DB dump (+ SHA-256 sidecar)
  --db-only                Backup/migrate/restore DB only (skip container rollout & image rollback)
  --build                  Build images locally from source instead of pulling prebuilt GHCR images
  --no-pull, --no-build    Skip pulling or building images during upgrade (reuse local images)
  --dry-run                Print planned commands without mutating DB, containers, or volumes
  --yes                    Explicitly confirm destructive database restore during rollback
  --skip-checksum          Bypass .sha256 check during rollback (not recommended)
  --health-url <url>       Override health probe URL
  --health-timeout <sec>   Health probe timeout in seconds (default: 90)
  -h, --help               Show help`);
}

async function main() {
  const opts = parseUpgradeArgs(process.argv);
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.command === 'backup') {
    await runBackup(opts);
  } else if (opts.command === 'verify-backup') {
    runVerifyBackup(opts);
  } else if (opts.command === 'rollback') {
    await runRollback(opts);
  } else {
    await runUpgrade(opts);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('\nSAFE-UPGRADE FAILED:', redactSensitiveText(err instanceof Error ? err.message : String(err)));
    process.exit(1);
  });
}
