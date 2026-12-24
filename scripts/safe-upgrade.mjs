#!/usr/bin/env node
/**
 * Cherry WMS — Zero-Anxiety Self-Hosted Upgrade, Backup Verification & Rollback
 *
 * Designed for NAS (Synology / TrueNAS / Unraid) and single-VPS Docker deployments,
 * as well as direct PostgreSQL deployments (`--direct`).
 *
 * Commands:
 *   upgrade         1) Pre-upgrade custom-format pg_dump + TOC check + SHA-256 sidecar
 *                   2) Apply pending idempotent SQL migrations (scripts/migrate-sql.mjs up)
 *                   3) Rebuild & roll out backend + frontend containers
 *                   4) Probe /api/v1/health?mode=live; print exact rollback command on any failure
 *   rollback        1) Verify backup SHA-256 sidecar & core-table TOC BEFORE touching DB
 *                   2) Stop API container (in Compose mode)
 *                   3) Cleanly restore public schema from verified dump
 *                   4) Restart API and verify /api/v1/health?mode=live
 *   verify-backup   Verify any .dump file against its .dump.sha256 sidecar
 *
 * Usage:
 *   node scripts/safe-upgrade.mjs upgrade
 *   node scripts/safe-upgrade.mjs upgrade --dry-run
 *   node scripts/safe-upgrade.mjs upgrade --direct --env-file wms-backend/.env
 *   node scripts/safe-upgrade.mjs verify-backup --backup backups/upgrades/pre-upgrade-20261223-120000.dump
 *   node scripts/safe-upgrade.mjs rollback --backup backups/upgrades/pre-upgrade-20261223-120000.dump --yes
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

export const CORE_TOC_TABLES = ['User', 'Warehouse', 'OutboundOrder', 'Inventory'];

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

export function writeSha256Sidecar(dumpPath, digest = computeFileSha256(dumpPath)) {
  const sidecarPath = `${dumpPath}.sha256`;
  const line = `${digest}  ${path.basename(dumpPath)}\n`;
  fs.writeFileSync(sidecarPath, line, 'utf8');
  return { sidecarPath, digest };
}

export function verifySha256Sidecar(dumpPath) {
  if (!fs.existsSync(dumpPath)) {
    throw new Error(`Backup dump file not found: ${dumpPath}`);
  }
  const stat = fs.statSync(dumpPath);
  if (stat.size === 0) {
    throw new Error(`Backup dump file is empty (0 bytes): ${dumpPath}`);
  }
  const sidecarPath = `${dumpPath}.sha256`;
  if (!fs.existsSync(sidecarPath)) {
    throw new Error(`Missing SHA-256 checksum sidecar: ${sidecarPath}`);
  }
  const raw = fs.readFileSync(sidecarPath, 'utf8').trim();
  const match = raw.match(/^([a-fA-F0-9]{64})\b/);
  if (!match) {
    throw new Error(`Invalid SHA-256 sidecar format in ${sidecarPath}`);
  }
  const expected = match[1].toLowerCase();
  const actual = computeFileSha256(dumpPath).toLowerCase();
  const expectedBuf = Buffer.from(expected, 'hex');
  const actualBuf = Buffer.from(actual, 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error(
      `SHA-256 checksum mismatch for ${path.basename(dumpPath)}! expected=${expected} actual=${actual}`,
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
  return String(input ?? '').replace(/(postgres(?:ql)?:\/\/[^:\s/@]+:)([^@\s]+)(@)/gi, '$1***$3');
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
  if (argv[idx] && ['upgrade', 'rollback', 'verify-backup'].includes(argv[idx])) {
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
  const dumpPath = path.join(opts.backupDir, `pre-upgrade-${stamp}.dump`);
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
  const healthUrl = opts.healthUrl || `http://${probeHost}:${httpPort}/api/v1/health?mode=live`;

  const composeBase = ['compose', '--env-file', opts.envFile, '-f', opts.composeFile];

  return {
    mode: opts.direct ? 'direct' : 'compose',
    dumpPath,
    pgUser,
    pgDb,
    healthUrl,
    composeBase,
    steps: opts.direct
      ? [
          `pg_dump --format=custom --compress=6 --no-owner --no-privileges -> ${dumpPath}`,
          `verify TOC + write ${dumpPath}.sha256`,
          `node scripts/migrate-sql.mjs up --allow-prod`,
          ...(opts.dbOnly ? [] : [`probe ${healthUrl}`]),
        ]
      : [
          `docker ${composeBase.join(' ')} exec -T postgres pg_dump -U ${pgUser} -d ${pgDb} --format=custom --compress=6 --no-owner --no-privileges > ${dumpPath}`,
          `verify TOC + write ${dumpPath}.sha256`,
          ...(opts.buildFromSource
            ? [`docker ${composeBase.join(' ')} build init-db`]
            : opts.noPull
              ? []
              : [
                  `docker ${composeBase.join(' ')} pull ${opts.dbOnly ? 'init-db' : 'init-db backend frontend'}`,
                ]),
          `docker ${composeBase.join(' ')} run --rm init-db node /workspace-scripts/migrate-sql.mjs up --allow-prod`,
          ...(opts.dbOnly
            ? []
            : [
                `docker ${composeBase.join(' ')} up -d ${opts.buildFromSource ? '--build ' : ''}backend frontend`.trim(),
                `probe ${healthUrl} (timeout ${opts.healthTimeoutSec}s)`,
              ]),
        ],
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
    if (res.error) throw new Error(`docker exec pg_dump failed: ${res.error.message}`);
    if (res.status !== 0) {
      throw new Error(`pg_dump failed (exit ${res.status}): ${String(res.stderr ?? '').trim()}`);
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
  if (res.error) throw new Error(`pg_dump failed: ${res.error.message}`);
  if (res.status !== 0) {
    try {
      fs.unlinkSync(plan.dumpPath);
    } catch {
      // ignore
    }
    throw new Error(`pg_dump failed (exit ${res.status}): ${(res.stderr || '').trim()}`);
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
    if (res.error) throw new Error(`pg_restore --list failed: ${res.error.message}`);
    if (res.status !== 0) {
      throw new Error(`pg_restore --list failed (exit ${res.status}): ${(res.stderr || '').trim()}`);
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
  throw new Error(`Health check timed out after ${timeoutSec}s (${url}): ${lastErr}`);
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

  // Step 1: Verified pre-upgrade backup
  console.log('\n[1/4] Creating pre-upgrade PostgreSQL backup...');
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
      `Pre-upgrade backup failed TOC verification (missing core tables: ${tocCheck.missing.join(', ')}). Aborting upgrade before touching DB.`,
    );
  }
  const { sidecarPath, digest } = writeSha256Sidecar(plan.dumpPath);
  const verified = verifySha256Sidecar(plan.dumpPath);
  console.log(`  [OK] Backup verified (${verified.bytes} bytes, sha256=${digest.slice(0, 16)}...)`);
  console.log(`  [OK] Checksum written: ${sidecarPath}`);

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
        const pullServices = opts.dbOnly ? ['init-db'] : ['init-db', 'backend', 'frontend'];
        runChecked('docker', [...plan.composeBase, 'pull', ...pullServices]);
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
      console.log('\n[3/4] Rolling out updated backend & frontend containers...');
      const upArgs = [...plan.composeBase, 'up', '-d'];
      if (opts.buildFromSource) upArgs.push('--build');
      upArgs.push('backend', 'frontend');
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
    console.error('\nUPGRADE FAILED:', err instanceof Error ? err.message : err);
    console.error('\nTo restore the database to its exact pre-upgrade state, run:');
    console.error(`  ${rollbackCmd}`);
    throw err;
  }
}

async function runRollback(opts) {
  if (!opts.backupPath) {
    throw new Error('rollback requires --backup <path-to-dump>');
  }
  if (!opts.yes && !opts.dryRun) {
    throw new Error(
      'Refusing destructive rollback without --yes.\n' +
        `Re-run with --yes after confirming you want to restore ${opts.backupPath}.`,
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

  console.log('=== Cherry WMS Verified Database Rollback ===');
  console.log(`Mode:   ${plan.mode}`);
  console.log(`Backup: ${opts.backupPath}`);

  // Step 1: Mandatory SHA-256 verification BEFORE touching the database
  if (opts.skipChecksum) {
    console.warn('[WARN] --skip-checksum passed: bypassing SHA-256 sidecar verification.');
    if (!fs.existsSync(opts.backupPath)) throw new Error(`Backup not found: ${opts.backupPath}`);
  } else {
    const check = verifySha256Sidecar(opts.backupPath);
    console.log(`  [OK] SHA-256 verified (${check.bytes} bytes, sha256=${check.digest.slice(0, 16)}...)`);
  }

  if (opts.dryRun) {
    console.log('\n[DRY-RUN] Verified backup checksum; would stop backend, recreate public schema, restore dump, and restart backend.');
    return;
  }

  // Step 2: Verify dump TOC before wiping public schema
  const tocText = inspectDumpToc(opts, plan, opts.backupPath);
  const tocCheck = validateDumpToc(tocText);
  if (!tocCheck.ok) {
    throw new Error(
      `Refusing rollback: dump TOC is missing core tables (${tocCheck.missing.join(', ')})`,
    );
  }
  console.log('  [OK] Dump TOC verified (all core Cherry WMS tables present).');

  // Step 3: Stop backend so no writes race with restore
  if (!opts.direct) {
    console.log('\n[1/3] Stopping backend service...');
    runChecked('docker', [...plan.composeBase, 'stop', 'backend']);
  }

  // Step 4: Recreate public schema cleanly & stream pg_restore
  console.log('\n[2/3] Restoring verified dump into public schema...');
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
      if (res.error) throw new Error(`pg_restore failed: ${res.error.message}`);
      if (res.status !== 0) {
        throw new Error(`pg_restore failed (exit ${res.status}): ${(res.stderr || '').trim()}`);
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  // Step 5: Restart backend & verify health
  if (!opts.direct) {
    console.log('\n[3/3] Starting backend service & verifying health...');
    runChecked('docker', [...plan.composeBase, 'up', '-d', 'backend']);
    await waitForHealth(plan.healthUrl, opts.healthTimeoutSec);
  }
  console.log('\nROLLBACK COMPLETE: database restored cleanly from verified backup.');
}

function runVerifyBackup(opts) {
  if (!opts.backupPath) {
    throw new Error('verify-backup requires --backup <path-to-dump>');
  }
  const res = verifySha256Sidecar(opts.backupPath);
  console.log(`BACKUP OK: ${opts.backupPath}`);
  console.log(`  Size:   ${res.bytes} bytes`);
  console.log(`  SHA256: ${res.digest}`);
}

function printHelp() {
  console.log(`Cherry WMS Safe Upgrade & Rollback Tool

Usage:
  node scripts/safe-upgrade.mjs upgrade [options]
  node scripts/safe-upgrade.mjs rollback --backup <dump> --yes [options]
  node scripts/safe-upgrade.mjs verify-backup --backup <dump>

Options:
  -f, --compose <file>     Docker Compose file (default: docker-compose.selfhost.yml)
  --env-file <file>        Env file (default: ./.env for compose, wms-backend/.env for --direct)
  --direct                 Operate directly against DATABASE_URL using local pg_dump/pg_restore
  --url <pg_url>           Explicit PostgreSQL URL (for --direct mode)
  --backup-dir <dir>       Backup output folder (default: ./backups/upgrades)
  --backup <dump>          Backup .dump file path (for rollback / verify-backup)
  --db-only                Backup and migrate SQL only (skip container rollout & health probe)
  --build                  Build images locally from source instead of pulling prebuilt GHCR images
  --no-pull, --no-build    Skip pulling or building images during upgrade (reuse local images)
  --dry-run                Print planned commands without mutating DB or containers
  --yes                    Confirm destructive database restore during rollback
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
  if (opts.command === 'verify-backup') {
    runVerifyBackup(opts);
  } else if (opts.command === 'rollback') {
    await runRollback(opts);
  } else {
    await runUpgrade(opts);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('\nSAFE-UPGRADE FAILED:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
