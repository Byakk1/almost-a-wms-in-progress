import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SCRIPTS_DIR = path.join(REPO_ROOT, 'scripts');

function runNodeEsm<T = unknown>(code: string, envOverrides?: Record<string, string>): T {
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
  });
  if (res.status !== 0) {
    throw new Error(`ESM eval failed (exit ${res.status}):\n${res.stderr}\n${res.stdout}`);
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return JSON.parse(lines[lines.length - 1] ?? '') as T;
}

describe('Milestone B · Commit 2: NAS / VPS Self-Hosting Toolkit (SKIP_SEED, init-env, safe-upgrade)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-wms-selfhost-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('scripts/bootstrap-clean-db.mjs SKIP_SEED mode', () => {
    const bootstrapUrl = pathToFileURL(path.join(SCRIPTS_DIR, 'bootstrap-clean-db.mjs')).href;

    it('honors SKIP_SEED=true env var and suppresses --with-demo so production DB stays clean', () => {
      const parsed = runNodeEsm<{ skipSeed: boolean; withDemo: boolean; allowProd: boolean }>(`
        import { parseBootstrapArgs } from ${JSON.stringify(bootstrapUrl)};
        const out = parseBootstrapArgs(['node', 'bootstrap-clean-db.mjs', '--allow-prod', '--with-demo'], { SKIP_SEED: 'true' });
        console.log(JSON.stringify(out));
      `);
      expect(parsed.allowProd).toBe(true);
      expect(parsed.skipSeed).toBe(true);
      expect(parsed.withDemo).toBe(false);
    });

    it('honors --skip-seed CLI flag and defaults to false when unset', () => {
      const withFlag = runNodeEsm<{ skipSeed: boolean; withDemo: boolean }>(`
        import { parseBootstrapArgs } from ${JSON.stringify(bootstrapUrl)};
        const out = parseBootstrapArgs(['node', 'bootstrap-clean-db.mjs', '--skip-seed', '--with-demo'], {});
        console.log(JSON.stringify(out));
      `);
      expect(withFlag.skipSeed).toBe(true);
      expect(withFlag.withDemo).toBe(false);

      const defaultOff = runNodeEsm<{ skipSeed: boolean; withDemo: boolean }>(`
        import { parseBootstrapArgs } from ${JSON.stringify(bootstrapUrl)};
        const out = parseBootstrapArgs(['node', 'bootstrap-clean-db.mjs', '--with-demo'], {});
        console.log(JSON.stringify(out));
      `);
      expect(defaultOff.skipSeed).toBe(false);
      expect(defaultOff.withDemo).toBe(true);
    });
  });

  describe('scripts/init-env.mjs strong secret generator', () => {
    const initEnvScript = path.join(SCRIPTS_DIR, 'init-env.mjs');

    it('generates distinct 64-hex secrets, strong admin password, SKIP_SEED=true, and never prints secrets to stdout', () => {
      const envOut = path.join(tmpDir, '.env');
      const res = spawnSync(
        process.execPath,
        [
          initEnvScript,
          '--out',
          envOut,
          '--admin-email',
          'ops@warehouse.example',
          '--timezone',
          'America/Toronto',
          '--port',
          '9080',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );

      expect(res.status).toBe(0);
      expect(fs.existsSync(envOut)).toBe(true);

      const raw = fs.readFileSync(envOut, 'utf8');
      const map = Object.fromEntries(
        raw
          .split(/\r?\n/)
          .filter((l) => l && !l.startsWith('#') && l.includes('='))
          .map((l) => {
            const idx = l.indexOf('=');
            return [l.slice(0, idx), l.slice(idx + 1).replace(/^"|"$/g, '')];
          }),
      );

      expect(map.JWT_SECRET).toMatch(/^[a-f0-9]{64}$/);
      expect(map.JWT_REFRESH_SECRET).toMatch(/^[a-f0-9]{64}$/);
      expect(map.CREDENTIALS_ENCRYPTION_KEY).toMatch(/^[a-f0-9]{64}$/);
      expect(map.POSTGRES_PASSWORD).toMatch(/^[a-f0-9]{32}$/);
      expect(map.JWT_SECRET).not.toBe(map.JWT_REFRESH_SECRET);
      expect(map.JWT_SECRET).not.toBe(map.CREDENTIALS_ENCRYPTION_KEY);
      expect(map.BOOTSTRAP_ADMIN_EMAIL).toBe('ops@warehouse.example');
      expect(map.BOOTSTRAP_ADMIN_PASSWORD.length).toBeGreaterThanOrEqual(16);
      expect(map.BOOTSTRAP_ADMIN_MUST_CHANGE_PASSWORD).toBe('true');
      expect(map.SKIP_SEED).toBe('true');
      expect(map.BILLING_TIMEZONE).toBe('America/Toronto');
      expect(map.WMS_HTTP_PORT).toBe('9080');
      expect(map.DATABASE_URL).toContain(`:${map.POSTGRES_PASSWORD}@postgres:5432/cherry_wms`);

      // Security invariant: raw secrets must never leak to stdout
      expect(res.stdout).not.toContain(map.JWT_SECRET);
      expect(res.stdout).not.toContain(map.JWT_REFRESH_SECRET);
      expect(res.stdout).not.toContain(map.CREDENTIALS_ENCRYPTION_KEY);
      expect(res.stdout).not.toContain(map.POSTGRES_PASSWORD);

      // Refuses to overwrite existing .env without --force
      const second = spawnSync(process.execPath, [initEnvScript, '--out', envOut], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      expect(second.status).not.toBe(0);
      expect(second.stderr).toContain('Refusing to overwrite existing file');

      // Allows overwrite when --force is explicitly passed
      const forced = spawnSync(process.execPath, [initEnvScript, '--out', envOut, '--force', '--with-demo'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      expect(forced.status).toBe(0);
      expect(fs.readFileSync(envOut, 'utf8')).toContain('SKIP_SEED=false');
    });
  });

  describe('scripts/safe-upgrade.mjs SHA-256 verification, TOC guard & dry-run plan', () => {
    const safeUpgradeScript = path.join(SCRIPTS_DIR, 'safe-upgrade.mjs');
    const safeUpgradeUrl = pathToFileURL(safeUpgradeScript).href;

    it('writes & verifies .sha256 sidecars, rejects tampered dumps and missing sidecars', () => {
      const dumpFile = path.join(tmpDir, 'pre-upgrade-test.dump');
      fs.writeFileSync(dumpFile, Buffer.from('PGDMP-synthetic-backup-payload-v1'));

      const written = runNodeEsm<{ sidecarPath: string; digest: string }>(`
        import { writeSha256Sidecar, verifySha256Sidecar } from ${JSON.stringify(safeUpgradeUrl)};
        const w = writeSha256Sidecar(${JSON.stringify(dumpFile)});
        const v = verifySha256Sidecar(${JSON.stringify(dumpFile)});
        if (!v.ok || v.digest !== w.digest) throw new Error('verify failed');
        console.log(JSON.stringify(w));
      `);
      expect(written.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(fs.existsSync(written.sidecarPath)).toBe(true);

      // CLI verify-backup succeeds
      const okCli = spawnSync(
        process.execPath,
        [safeUpgradeScript, 'verify-backup', '--backup', dumpFile],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(okCli.status).toBe(0);
      expect(okCli.stdout).toContain('BACKUP OK');

      // Tampering a single byte causes CLI verify-backup AND rollback to fail-closed
      fs.appendFileSync(dumpFile, 'X');
      const badCli = spawnSync(
        process.execPath,
        [safeUpgradeScript, 'verify-backup', '--backup', dumpFile],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(badCli.status).not.toBe(0);
      expect(badCli.stderr).toContain('SHA-256 checksum mismatch');

      // Rollback without --yes is blocked immediately
      const noYes = spawnSync(
        process.execPath,
        [safeUpgradeScript, '--rollback', dumpFile],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(noYes.status).not.toBe(0);
      expect(noYes.stderr).toContain('Refusing destructive rollback without --yes');

      // Rollback with --yes STILL fails-closed on checksum mismatch before touching DB
      const badRollback = spawnSync(
        process.execPath,
        [safeUpgradeScript, '--rollback', dumpFile, '--yes', '--direct', '--url', 'postgresql://u:p@127.0.0.1:5432/db'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(badRollback.status).not.toBe(0);
      expect(badRollback.stderr).toContain('SHA-256 checksum mismatch');
    });

    it('validates pg_restore TOC for core Cherry WMS tables and prints dry-run upgrade plan', () => {
      const tocRes = runNodeEsm<{ good: { ok: boolean }; bad: { ok: boolean; missing: string[] } }>(`
        import { CORE_TOC_TABLES, validateDumpToc } from ${JSON.stringify(safeUpgradeUrl)};
        const fullToc = CORE_TOC_TABLES.map((t, i) => (3001 + i) + '; 0 1234 TABLE DATA public "' + t + '" cherry').join('\\n');
        const good = validateDumpToc(fullToc);
        const bad = validateDumpToc('3001; 0 1234 TABLE DATA public "User" cherry');
        console.log(JSON.stringify({ good, bad }));
      `);
      expect(tocRes.good.ok).toBe(true);
      expect(tocRes.bad.ok).toBe(false);
      expect(tocRes.bad.missing).toContain('Warehouse');
      expect(tocRes.bad.missing).toContain('OutboundOrder');
      expect(tocRes.bad.missing).toContain('Inventory');
      expect(tocRes.bad.missing.length).toBe(11);

      // Dry-run prints all planned upgrade steps without mutating anything
      const envFile = path.join(tmpDir, '.env');
      fs.writeFileSync(envFile, 'POSTGRES_USER=cherry\nPOSTGRES_DB=cherry_wms\nWMS_HTTP_PORT=8080\n', 'utf8');
      const dryRes = spawnSync(
        process.execPath,
        [safeUpgradeScript, 'upgrade', '--dry-run', '--env-file', envFile, '--backup-dir', path.join(tmpDir, 'bk')],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(dryRes.status).toBe(0);
      expect(dryRes.stdout).toContain('[DRY-RUN]');
      expect(dryRes.stdout).toContain('pg_dump');
      expect(dryRes.stdout).toContain('migrate-sql.mjs up --allow-prod');
      expect(dryRes.stdout).toContain('/api/v1/health/ready');
    });

    it('[P1-1, P1-2, P2-1, P2-2] redacts DB URL passwords, uses --exit-on-error, respects LAN WMS_BIND_HOST, and round-trips escaped env values', () => {
      const initEnvUrl = pathToFileURL(path.join(SCRIPTS_DIR, 'init-env.mjs')).href;
      const envOut = path.join(tmpDir, 'escaped.env');
      const res = runNodeEsm<{
        redacted: string;
        lanHealth: string;
        wildcardHealth: string;
        roundTrippedName: string;
        roundTrippedPass: string;
      }>(`
        import fs from 'node:fs';
        import { renderEnvFile } from ${JSON.stringify(initEnvUrl)};
        import {
          redactSensitiveText,
          buildUpgradePlan,
          parseUpgradeArgs,
          parseSimpleEnvFile,
        } from ${JSON.stringify(safeUpgradeUrl)};

        const redacted = redactSensitiveText(
          'migrate-sql.mjs up --url postgresql://cherry:SuperSecretPass99!@db.internal:5432/cherry_wms',
        );

        const baseOpts = parseUpgradeArgs(['node', 'safe-upgrade.mjs', 'upgrade']);
        const lanPlan = buildUpgradePlan(baseOpts, { WMS_BIND_HOST: '192.168.1.50', WMS_HTTP_PORT: '9080' });
        const wildPlan = buildUpgradePlan(baseOpts, { WMS_BIND_HOST: '0.0.0.0', WMS_HTTP_PORT: '9080' });

        const rendered = renderEnvFile({
          POSTGRES_USER: 'cherry',
          POSTGRES_PASSWORD: 'abc',
          POSTGRES_DB: 'cherry_wms',
          DATABASE_URL: 'postgresql://cherry:abc@postgres:5432/cherry_wms',
          JWT_SECRET: 'a'.repeat(64),
          JWT_REFRESH_SECRET: 'b'.repeat(64),
          CREDENTIALS_ENCRYPTION_KEY: 'c'.repeat(64),
          BOOTSTRAP_ADMIN_EMAIL: 'ops@example.com',
          BOOTSTRAP_ADMIN_PASSWORD: 'P@ss\\\\"word#1',
          BOOTSTRAP_ADMIN_NAME: 'Ops "Lead" \\\\ Toronto',
          BOOTSTRAP_ADMIN_MUST_CHANGE_PASSWORD: 'true',
          SKIP_SEED: 'true',
          SNAPSHOT_JOB: 'on',
          BILLING_TIMEZONE: 'UTC',
          SNAPSHOT_TIMEZONE: 'UTC',
          WMS_BIND_HOST: '127.0.0.1',
          WMS_HTTP_PORT: '8080',
          EXTRA_CORS_ORIGINS: '',
          BACKUP_RETENTION_DAYS: '30',
        });
        fs.writeFileSync(${JSON.stringify(envOut)}, rendered, 'utf8');
        const parsed = parseSimpleEnvFile(${JSON.stringify(envOut)});

        console.log(JSON.stringify({
          redacted,
          lanHealth: lanPlan.healthUrl,
          wildcardHealth: wildPlan.healthUrl,
          roundTrippedName: parsed.BOOTSTRAP_ADMIN_NAME,
          roundTrippedPass: parsed.BOOTSTRAP_ADMIN_PASSWORD,
        }));
      `);

      // [P1-1] Password stripped from PostgreSQL URL in error logs
      expect(res.redacted).not.toContain('SuperSecretPass99!');
      expect(res.redacted).toContain('postgresql://cherry:***@db.internal:5432/cherry_wms');

      // [P1-2] LAN bind host preserved for health probe, while 0.0.0.0 maps to 127.0.0.1
      expect(res.lanHealth).toBe('http://192.168.1.50:9080/api/v1/health/ready');
      expect(res.wildcardHealth).toBe('http://127.0.0.1:9080/api/v1/health/ready');

      // [P1-2] Both direct and compose pg_restore invocations enforce --exit-on-error
      const safeUpgradeSrc = fs.readFileSync(safeUpgradeScript, 'utf8');
      const exitOnErrorMatches = safeUpgradeSrc.match(/--exit-on-error/g) ?? [];
      expect(exitOnErrorMatches.length).toBeGreaterThanOrEqual(2);

      // [P2-2] Double-quoted escaped quotes & backslashes round-trip losslessly
      expect(res.roundTrippedName).toBe('Ops "Lead" \\ Toronto');
      expect(res.roundTrippedPass).toBe('P@ss\\"word#1');
    });

    it('[PRD-408 P1] passes --profile worker during upgrade, manifest capture, stop & rollback when WORKER_MODE=api or worker is in manifest', () => {
      const res = runNodeEsm<{
        apiPlan: {
          workerProfileEnabled: boolean;
          rolloutComposeBase: string[];
          rolloutServices: string[];
          steps: string[];
        };
        rollbackApiNoManifest: {
          servicesToStart: string[];
          needsWorkerProfile: boolean;
          startComposeBase: string[];
          steps: string[];
        };
        rollbackDefaultNoManifest: {
          servicesToStart: string[];
          needsWorkerProfile: boolean;
          startComposeBase: string[];
        };
        rollbackManifestWorker: {
          servicesToStart: string[];
          needsWorkerProfile: boolean;
          startComposeBase: string[];
        };
        defaultPlan: {
          workerProfileEnabled: boolean;
          rolloutServices: string[];
        };
      }>(`
        import {
          buildUpgradePlan,
          buildRollbackPlan,
          parseUpgradeArgs,
        } from ${JSON.stringify(safeUpgradeUrl)};

        const upgradeOpts = parseUpgradeArgs(['node', 'safe-upgrade.mjs', 'upgrade']);
        const apiPlan = buildUpgradePlan(upgradeOpts, { WORKER_MODE: 'api', WMS_HTTP_PORT: '8080' });
        const defaultPlan = buildUpgradePlan(upgradeOpts, { WORKER_MODE: 'all', WMS_HTTP_PORT: '8080' });

        const rbOpts = parseUpgradeArgs(['node', 'safe-upgrade.mjs', 'rollback', '--backup', '/tmp/test.dump', '--dry-run']);
        const rollbackApiNoManifest = buildRollbackPlan(rbOpts, apiPlan, null);
        const rollbackDefaultNoManifest = buildRollbackPlan(rbOpts, defaultPlan, null);
        const rollbackManifestWorker = buildRollbackPlan(rbOpts, defaultPlan, {
          images: {
            backend: { imageRef: 'ghcr.io/byakk1/cherry-wms-backend:2.0.0', imageId: 'sha256:111' },
            worker: { imageRef: 'ghcr.io/byakk1/cherry-wms-backend:2.0.0', imageId: 'sha256:111' },
          },
        });

        console.log(JSON.stringify({
          apiPlan: {
            workerProfileEnabled: apiPlan.workerProfileEnabled,
            rolloutComposeBase: apiPlan.rolloutComposeBase,
            rolloutServices: apiPlan.rolloutServices,
            steps: apiPlan.steps,
          },
          rollbackApiNoManifest,
          rollbackDefaultNoManifest,
          rollbackManifestWorker,
          defaultPlan: {
            workerProfileEnabled: defaultPlan.workerProfileEnabled,
            rolloutServices: defaultPlan.rolloutServices,
          },
        }));
      `);

      // Single-container default keeps worker profile off
      expect(res.defaultPlan.workerProfileEnabled).toBe(false);
      expect(res.defaultPlan.rolloutServices).toEqual(['backend', 'frontend']);

      // WORKER_MODE=api automatically activates --profile worker and includes worker in pull & up
      expect(res.apiPlan.workerProfileEnabled).toBe(true);
      expect(res.apiPlan.rolloutComposeBase).toContain('--profile');
      expect(res.apiPlan.rolloutComposeBase).toContain('worker');
      expect(res.apiPlan.rolloutServices).toEqual(['backend', 'frontend', 'worker']);
      expect(res.apiPlan.steps.some((s) => s.includes('--profile worker pull') && s.includes('worker'))).toBe(true);
      expect(res.apiPlan.steps.some((s) => s.includes('--profile worker up -d') && s.includes('worker'))).toBe(true);

      // Rollback under WORKER_MODE=api includes frontend + worker + --profile worker even without manifest
      expect(res.rollbackApiNoManifest.needsWorkerProfile).toBe(true);
      expect(res.rollbackApiNoManifest.servicesToStart).toEqual(['backend', 'frontend', 'worker']);
      expect(res.rollbackApiNoManifest.startComposeBase).toContain('--profile');
      expect(res.rollbackApiNoManifest.steps.some((s) => s.includes('--profile worker'))).toBe(true);

      // Default single-container rollback without manifest still restarts both backend and frontend
      expect(res.rollbackDefaultNoManifest.needsWorkerProfile).toBe(false);
      expect(res.rollbackDefaultNoManifest.servicesToStart).toEqual(['backend', 'frontend']);

      // Rollback with worker in manifest activates --profile worker even if env WORKER_MODE=all
      expect(res.rollbackManifestWorker.needsWorkerProfile).toBe(true);
      expect(res.rollbackManifestWorker.servicesToStart).toEqual(['backend', 'worker']);
      expect(res.rollbackManifestWorker.startComposeBase).toContain('--profile');

      // Source guard: captureComposeImageDigests & runRollback stop both pass --profile worker
      const safeUpgradeSrc = fs.readFileSync(safeUpgradeScript, 'utf8');
      expect(safeUpgradeSrc).toContain("svc === 'worker' ? [...plan.composeBase, '--profile', 'worker']");
      expect(safeUpgradeSrc).toContain("[...plan.composeBase, '--profile', 'worker', 'stop', 'worker']");
    });
  });

  describe('scripts/migrate-sql.mjs bidirectional EOL-safe SQL checksums', () => {
    const migrateSqlUrl = pathToFileURL(path.join(SCRIPTS_DIR, 'migrate-sql.mjs')).href;

    it('normalizes CRLF -> LF on write and accepts both canonical LF and legacy CRLF hashes while rejecting tampering', () => {
      const res = runNodeEsm<{
        lfHash: string;
        crlfHash: string;
        variants: { lf: string; crlf: string };
        lfMatchesLf: boolean;
        crlfMatchesLf: boolean;
        lfMatchesLegacyCrlf: boolean;
        crlfMatchesLegacyCrlf: boolean;
        tamperedMatchesLf: boolean;
        tamperedMatchesCrlf: boolean;
        dirLfEqualsDirCrlf: boolean;
      }>(`
        import fs from 'node:fs';
        import path from 'node:path';
        import {
          computeSqlChecksum,
          computeSqlChecksumVariants,
          isMatchingSqlChecksum,
          listSqlMigrations,
        } from ${JSON.stringify(migrateSqlUrl)};

        const lfSql = 'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "testCol" TEXT;\\nCREATE INDEX IF NOT EXISTS "idx_test" ON "User" ("id");\\n';
        const crlfSql = lfSql.replace(/\\n/g, '\\r\\n');
        const tamperedSql = lfSql.replace('idx_test', 'idx_tampered');

        const lfHash = computeSqlChecksum(lfSql);
        const crlfHash = computeSqlChecksum(crlfSql);
        const variants = computeSqlChecksumVariants(lfSql);

        const dirA = path.join(${JSON.stringify(tmpDir)}, 'sql-lf');
        const dirB = path.join(${JSON.stringify(tmpDir)}, 'sql-crlf');
        fs.mkdirSync(dirA, { recursive: true });
        fs.mkdirSync(dirB, { recursive: true });
        fs.writeFileSync(path.join(dirA, '001_test.sql'), lfSql, 'utf8');
        fs.writeFileSync(path.join(dirB, '001_test.sql'), crlfSql, 'utf8');
        const listA = listSqlMigrations(dirA);
        const listB = listSqlMigrations(dirB);

        console.log(JSON.stringify({
          lfHash,
          crlfHash,
          variants,
          lfMatchesLf: isMatchingSqlChecksum(variants.lf, lfSql),
          crlfMatchesLf: isMatchingSqlChecksum(variants.lf, crlfSql),
          lfMatchesLegacyCrlf: isMatchingSqlChecksum(variants.crlf, lfSql),
          crlfMatchesLegacyCrlf: isMatchingSqlChecksum(variants.crlf, crlfSql),
          tamperedMatchesLf: isMatchingSqlChecksum(variants.lf, tamperedSql),
          tamperedMatchesCrlf: isMatchingSqlChecksum(variants.crlf, tamperedSql),
          dirLfEqualsDirCrlf: listA[0]?.sha256 === listB[0]?.sha256 && listA[0]?.sha256 === variants.lf,
        }));
      `);

      expect(res.lfHash).toMatch(/^[a-f0-9]{64}$/);
      expect(res.lfHash).toBe(res.crlfHash);
      expect(res.lfHash).toBe(res.variants.lf);
      expect(res.variants.lf).not.toBe(res.variants.crlf);
      expect(res.lfMatchesLf).toBe(true);
      expect(res.crlfMatchesLf).toBe(true);
      expect(res.lfMatchesLegacyCrlf).toBe(true);
      expect(res.crlfMatchesLegacyCrlf).toBe(true);
      expect(res.tamperedMatchesLf).toBe(false);
      expect(res.tamperedMatchesCrlf).toBe(false);
      expect(res.dirLfEqualsDirCrlf).toBe(true);
    });
  });

  describe('docker-compose.selfhost.yml production hardening', () => {
    it('enforces SKIP_SEED=true default, fail-fast required secrets, and mounts evidence + export volumes', () => {
      const compose = fs.readFileSync(path.join(REPO_ROOT, 'docker-compose.selfhost.yml'), 'utf8');
      expect(compose).toContain('SKIP_SEED: ${SKIP_SEED:-true}');
      expect(compose).toContain('${POSTGRES_PASSWORD:?');
      expect(compose).toContain('${JWT_SECRET:?');
      expect(compose).toContain('${JWT_REFRESH_SECRET:?');
      expect(compose).toContain('${CREDENTIALS_ENCRYPTION_KEY:?');
      expect(compose).toContain('export_data:/app/data/exports');
      expect(compose).toContain('evidence_data:/app/data/evidence');
      expect(compose).not.toContain('cherry_local_dev');
      expect(compose).not.toContain('minioadmin');
      expect(compose).not.toContain('./scripts:/workspace-scripts:ro');
      expect(compose).toContain('context: .');
      expect(compose).toContain('dockerfile: ./wms-backend/Dockerfile.bootstrap');
      expect(compose).toContain('/api/v1/health/ready');
      expect(compose).not.toContain('/api/v1/health/live');
    });

    it('bundles repo-root scripts in Dockerfile.bootstrap, guards root .dockerignore, wires release.yml bootstrap context, and unifies /api/v1/health/ready probes', () => {
      const bootstrapDockerfile = fs.readFileSync(
        path.join(REPO_ROOT, 'wms-backend', 'Dockerfile.bootstrap'),
        'utf8',
      );
      expect(bootstrapDockerfile).toContain('COPY scripts /workspace-scripts');
      expect(bootstrapDockerfile).toContain('ENV WMS_BACKEND_DIR=/app');
      expect(bootstrapDockerfile).toContain('RUN npx prisma generate');

      const dockerignoreLines = fs
        .readFileSync(path.join(REPO_ROOT, '.dockerignore'), 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
      for (const required of ['.git', '**/node_modules', '**/dist', '**/coverage', '.stitch', '.env', '.env.*']) {
        expect(dockerignoreLines).toContain(required);
      }
      expect(dockerignoreLines).not.toContain('wms-backend');
      expect(dockerignoreLines).not.toContain('scripts');

      const releaseYml = fs.readFileSync(
        path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'),
        'utf8',
      );
      const bootstrapMatches = releaseYml.match(/name:\s*bootstrap[\s\S]*?file:\s*\.\/wms-backend\/Dockerfile\.bootstrap/g) ?? [];
      expect(bootstrapMatches).toHaveLength(2);
      for (const block of bootstrapMatches) {
        expect(block).toContain('context: .');
      }

      for (const relPath of [
        'wms-backend/Dockerfile',
        'docker-compose.selfhost.yml',
        'docker-compose.prod.yml',
        'docker-compose.yml',
        'deploy/docker-compose.cloud.yml',
      ]) {
        const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
        expect(content).toContain('/api/v1/health/ready');
        expect(content).not.toContain('/api/v1/health?mode=live');
        expect(content).not.toContain('/api/v1/health/live');
      }
    });
  });
});
