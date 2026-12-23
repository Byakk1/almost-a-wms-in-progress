#!/usr/bin/env node
/**
 * Cross-platform, idempotent from-zero database bootstrapper for Cherry WMS.
 *
 * Strictly complies with scripts/check-repo-policy.mjs Rule 12 (never calls
 * `prisma db push` or `prisma migrate dev`): uses `prisma migrate diff --from-empty`
 * to materialize baseline schema on an empty DB, then replays all baseline seeds
 * and additive SQL files in deterministic order, and finishes with schema parity check.
 *
 * Usage:
 *   node scripts/bootstrap-clean-db.mjs                     # uses DATABASE_URL_TEST (safe default)
 *   node scripts/bootstrap-clean-db.mjs --url <pg_url>      # explicit target DB (must differ from DATABASE_URL unless --allow-prod)
 *   node scripts/bootstrap-clean-db.mjs --allow-prod        # explicitly permit bootstrapping DATABASE_URL
 *   node scripts/bootstrap-clean-db.mjs --allow-prod --skip-seed
 *                                                           # clean production DB (schema + SQL ledger + dictionaries only; NO sample customers/warehouses/demo rows)
 *                                                           # also controlled by env SKIP_SEED=true|1 (takes precedence over --with-demo)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BACKEND_DIR = process.env.WMS_BACKEND_DIR
  ? path.resolve(process.env.WMS_BACKEND_DIR)
  : path.join(ROOT, 'wms-backend');

const backendRequire = createRequire(path.join(BACKEND_DIR, 'package.json'));
const dotenv = backendRequire('dotenv');
const { Client } = backendRequire('pg');

// Load .env without overwriting explicitly provided process.env variables.
dotenv.config({ path: path.join(BACKEND_DIR, '.env') });

function isTruthyEnv(val) {
  const s = String(val ?? '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

export function parseBootstrapArgs(argv = process.argv, env = process.env) {
  let explicitUrl = '';
  let allowProd = false;
  let withDemo = false;
  let skipSeed = isTruthyEnv(env.SKIP_SEED);
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--allow-prod') {
      allowProd = true;
    } else if (a === '--with-demo') {
      withDemo = true;
    } else if (a === '--skip-seed') {
      skipSeed = true;
    } else if (a === '--no-skip-seed') {
      skipSeed = false;
    } else if (a === '--url' && argv[i + 1]) {
      explicitUrl = argv[++i];
    } else if (a.startsWith('--url=')) {
      explicitUrl = a.slice('--url='.length);
    }
  }
  // Safety invariant: SKIP_SEED always suppresses demo fixtures so production
  // deployments can never accidentally ingest fake customers/warehouses/rate cards.
  if (skipSeed) {
    withDemo = false;
  }
  return { explicitUrl: explicitUrl.trim(), allowProd, withDemo, skipSeed };
}

function redactUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '<invalid-url>';
  }
}

function sameDb(a, b) {
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.hostname === ub.hostname && (ua.port || '5432') === (ub.port || '5432') && ua.pathname === ub.pathname;
  } catch {
    return false;
  }
}

async function runSqlFile(client, filePath, label) {
  const sql = fs.readFileSync(filePath, 'utf8');
  try {
    await client.query(sql);
    console.log(`  [OK] ${label}`);
  } catch (err) {
    console.error(`  [FAIL] ${label}: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
}

async function main() {
  const { explicitUrl, allowProd, withDemo, skipSeed } = parseBootstrapArgs(process.argv, process.env);
  const prodUrl = process.env.DATABASE_URL?.trim() || '';
  const testUrl = process.env.DATABASE_URL_TEST?.trim() || '';
  const targetUrl = explicitUrl || (allowProd ? prodUrl : testUrl);

  if (!targetUrl) {
    throw new Error('Target database URL is empty. Set DATABASE_URL_TEST or pass --url <postgres-url>.');
  }
  if (!allowProd && prodUrl && sameDb(targetUrl, prodUrl)) {
    throw new Error(
      'Refusing to bootstrap DATABASE_URL without --allow-prod. Use DATABASE_URL_TEST or pass --url <isolated-db>.',
    );
  }

  console.log(`=== Cherry WMS Clean-DB Bootstrap ===`);
  console.log(`Target:    ${redactUrl(targetUrl)}`);
  console.log(`Seed mode: ${skipSeed ? 'SKIP_SEED (clean production — zero sample customers/warehouses)' : withDemo ? 'SAMPLE + DEMO' : 'SAMPLE BASELINE'}`);

  const prismaCli = backendRequire.resolve('prisma/build/index.js');
  const tsNodeBin = backendRequire.resolve('ts-node/dist/bin.js');

  const client = new Client({ connectionString: targetUrl });
  await client.connect();

  try {
    // Step 1: Materialize baseline schema on empty DB via prisma migrate diff --from-empty
    const tblRes = await client.query(
      `SELECT count(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    const existingTables = tblRes.rows[0]?.cnt ?? 0;
    if (existingTables === 0) {
      console.log('\n[1/6] Empty public schema detected -> generating baseline DDL from prisma/schema.prisma...');
      const ddl = execFileSync(
        process.execPath,
        [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', 'prisma/schema.prisma', '--script'],
        {
          cwd: BACKEND_DIR,
          encoding: 'utf8',
          env: { ...process.env, DATABASE_URL: targetUrl },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      await client.query(ddl);
      const afterRes = await client.query(
        `SELECT count(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      );
      console.log(`  [OK] Created ${afterRes.rows[0]?.cnt ?? 0} base tables.`);
    } else {
      console.log(`\n[1/6] Schema already initialized (${existingTables} base tables) -> skipping empty-DB DDL.`);
    }

    // Step 2 & 3: Baseline sample customers/products/warehouses (skipped in SKIP_SEED clean production mode)
    if (skipSeed) {
      console.log('\n[2/6] SKIP_SEED=true -> skipping sample customers & products (prisma/seed.sql).');
      console.log('[3/6] SKIP_SEED=true -> skipping sample warehouses & demo fixtures (seed-warehouses.sql / seed-demo.sql).');
    } else {
      console.log('\n[2/6] Applying core seed.sql...');
      await runSqlFile(client, path.join(BACKEND_DIR, 'prisma', 'seed.sql'), 'prisma/seed.sql');

      console.log('\n[3/6] Applying baseline sample warehouses (seed-warehouses.sql)...');
      await runSqlFile(client, path.join(BACKEND_DIR, 'prisma', 'seed-warehouses.sql'), 'prisma/seed-warehouses.sql');
      if (withDemo) {
        console.log('  [+] Applying local demo dataset (seed-demo.sql)...');
        await runSqlFile(client, path.join(BACKEND_DIR, 'prisma', 'seed-demo.sql'), 'prisma/seed-demo.sql');
      }
    }

    // Step 4: Replay all additive SQL files in deterministic alphabetical order & record in _cherry_sql_migrations
    console.log('\n[4/6] Replaying all additive SQL files in prisma/sql/...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS "_cherry_sql_migrations" (
        "filename" TEXT NOT NULL,
        "sha256" TEXT NOT NULL,
        "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "_cherry_sql_migrations_pkey" PRIMARY KEY ("filename")
      );
    `);
    const sqlDir = path.join(BACKEND_DIR, 'prisma', 'sql');
    const sqlFiles = fs
      .readdirSync(sqlDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of sqlFiles) {
      const full = path.join(sqlDir, f);
      await runSqlFile(client, full, `prisma/sql/${f}`);
      const sha256 = crypto.createHash('sha256').update(fs.readFileSync(full, 'utf8'), 'utf8').digest('hex');
      await client.query(
        `INSERT INTO "_cherry_sql_migrations" ("filename", "sha256", "appliedAt")
         VALUES ($1, $2, NOW())
         ON CONFLICT ("filename") DO UPDATE SET "sha256" = EXCLUDED."sha256", "appliedAt" = NOW()`,
        [f, sha256],
      );
    }
    console.log(`  [OK] Replayed & recorded ${sqlFiles.length}/${sqlFiles.length} SQL files with zero errors.`);
  } finally {
    await client.end();
  }

  // Step 5: Authoritative unified dictionary seed
  console.log('\n[5/6] Seeding authoritative dictionaries (prisma/seed-dictionary.ts)...');
  execFileSync(process.execPath, [tsNodeBin, 'prisma/seed-dictionary.ts'], {
    cwd: BACKEND_DIR,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: targetUrl },
  });

  // Step 6: Schema parity verification (zero drift)
  console.log('\n[6/6] Running check-schema-parity.ts...');
  const parityArgs = allowProd && !explicitUrl ? ['scripts/check-schema-parity.ts', '--prod'] : ['scripts/check-schema-parity.ts'];
  const parityEnv = {
    ...process.env,
    DATABASE_URL_TEST: targetUrl,
    ...(allowProd && !explicitUrl ? { DATABASE_URL: targetUrl } : {}),
  };
  execFileSync(process.execPath, [tsNodeBin, ...parityArgs], {
    cwd: BACKEND_DIR,
    stdio: 'inherit',
    env: parityEnv,
  });

  console.log('\nBOOTSTRAP COMPLETE: clean DB initialized, seeded, and verified with zero drift.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('\nBOOTSTRAP FAILED:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
