#!/usr/bin/env node
/**
 * Idempotent SQL Migration Ledger Runner for Cherry WMS (PRD-305).
 *
 * Tracks every additive SQL script under `wms-backend/prisma/sql/` in Postgres
 * table `_cherry_sql_migrations (filename PRIMARY KEY, sha256, appliedAt)` so
 * self-hosted deployments can safely upgrade across versions without re-running
 * already-applied scripts or relying on stale manual lists in runbooks.
 *
 * Usage:
 *   node scripts/migrate-sql.mjs status                  # show applied vs pending (uses DATABASE_URL_TEST by default)
 *   node scripts/migrate-sql.mjs up                      # apply pending SQL files (safe default: DATABASE_URL_TEST)
 *   node scripts/migrate-sql.mjs up --allow-prod         # apply pending SQL files against DATABASE_URL
 *   node scripts/migrate-sql.mjs up --url <pg_url>       # explicit target database
 *   node scripts/migrate-sql.mjs baseline --allow-prod   # mark all existing SQL files as applied on a legacy DB without executing
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BACKEND_DIR = process.env.WMS_BACKEND_DIR
  ? path.resolve(process.env.WMS_BACKEND_DIR)
  : path.join(ROOT, 'wms-backend');
const SQL_DIR = path.join(BACKEND_DIR, 'prisma', 'sql');

const backendRequire = createRequire(path.join(BACKEND_DIR, 'package.json'));
const dotenv = backendRequire('dotenv');
const { Client } = backendRequire('pg');

dotenv.config({ path: path.join(BACKEND_DIR, '.env') });

const ENSURE_LEDGER_SQL = `
CREATE TABLE IF NOT EXISTS "_cherry_sql_migrations" (
  "filename" TEXT NOT NULL,
  "sha256" TEXT NOT NULL,
  "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "_cherry_sql_migrations_pkey" PRIMARY KEY ("filename")
);
`;

function parseArgs(argv) {
  let command = 'status';
  let explicitUrl = '';
  let allowProd = false;
  let forceChanged = false;
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === 'status' || a === 'up' || a === 'baseline') {
      command = a;
    } else if (a === '--allow-prod') {
      allowProd = true;
    } else if (a === '--force-changed') {
      forceChanged = true;
    } else if (a === '--url' && argv[i + 1]) {
      explicitUrl = argv[++i];
    } else if (a.startsWith('--url=')) {
      explicitUrl = a.slice('--url='.length);
    }
  }
  return { command, explicitUrl: explicitUrl.trim(), allowProd, forceChanged };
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
    return (
      ua.hostname === ub.hostname &&
      (ua.port || '5432') === (ub.port || '5432') &&
      ua.pathname === ub.pathname
    );
  } catch {
    return false;
  }
}

export function normalizeSqlEol(content) {
  return String(content ?? '').replace(/\r\n/g, '\n');
}

export function computeSqlChecksum(content) {
  return crypto.createHash('sha256').update(normalizeSqlEol(content), 'utf8').digest('hex');
}

export function computeSqlChecksumVariants(content) {
  const lf = normalizeSqlEol(content);
  const crlf = lf.replace(/\n/g, '\r\n');
  return {
    lf: crypto.createHash('sha256').update(lf, 'utf8').digest('hex'),
    crlf: crypto.createHash('sha256').update(crlf, 'utf8').digest('hex'),
  };
}

export function isMatchingSqlChecksum(recordedSha256, content) {
  if (!recordedSha256 || typeof recordedSha256 !== 'string') return false;
  const normalized = recordedSha256.trim().toLowerCase();
  const variants = computeSqlChecksumVariants(content);
  return normalized === variants.lf || normalized === variants.crlf;
}

export function listSqlMigrations(sqlDir = SQL_DIR) {
  return fs
    .readdirSync(sqlDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((filename) => {
      const fullPath = path.join(sqlDir, filename);
      const content = fs.readFileSync(fullPath, 'utf8');
      const sha256 = computeSqlChecksum(content);
      return { filename, fullPath, content, sha256 };
    });
}

async function main() {
  const { command, explicitUrl, allowProd, forceChanged } = parseArgs(process.argv);
  const prodUrl = process.env.DATABASE_URL?.trim() || '';
  const testUrl = process.env.DATABASE_URL_TEST?.trim() || '';
  const targetUrl = explicitUrl || (allowProd ? prodUrl : testUrl);

  if (!targetUrl) {
    throw new Error(
      'Target database URL is empty. Set DATABASE_URL_TEST, pass --url <pg_url>, or pass --allow-prod for DATABASE_URL.',
    );
  }
  if (command !== 'status' && !allowProd && prodUrl && sameDb(targetUrl, prodUrl)) {
    throw new Error(
      'Refusing to mutate DATABASE_URL without --allow-prod. Use DATABASE_URL_TEST or pass --allow-prod explicitly.',
    );
  }

  const migrations = listSqlMigrations();
  console.log(`=== Cherry WMS SQL Migration Ledger (${command}) ===`);
  console.log(`Target: ${redactUrl(targetUrl)}`);
  console.log(`Discovered SQL scripts: ${migrations.length}`);

  const client = new Client({ connectionString: targetUrl });
  await client.connect();

  try {
    await client.query(ENSURE_LEDGER_SQL);
    const appliedRes = await client.query(
      `SELECT "filename", "sha256", "appliedAt" FROM "_cherry_sql_migrations" ORDER BY "filename" ASC`,
    );
    const appliedMap = new Map(appliedRes.rows.map((r) => [r.filename, r]));

    const pending = [];
    const drifted = [];
    for (const m of migrations) {
      const prev = appliedMap.get(m.filename);
      if (!prev) {
        pending.push(m);
      } else if (!isMatchingSqlChecksum(prev.sha256, m.content)) {
        drifted.push({ ...m, recordedSha256: prev.sha256 });
      }
    }

    if (command === 'status') {
      console.log(`Applied:  ${appliedMap.size}`);
      console.log(`Pending:  ${pending.length}`);
      console.log(`Checksum Drift: ${drifted.length}`);
      if (pending.length > 0) {
        console.log('\nPending scripts:');
        for (const m of pending) console.log(`  - ${m.filename}`);
      }
      if (drifted.length > 0) {
        console.log('\nChecksum-changed scripts (already applied with different hash):');
        for (const m of drifted) console.log(`  ! ${m.filename}`);
      }
      return;
    }

    if (command === 'baseline') {
      for (const m of migrations) {
        await client.query(
          `INSERT INTO "_cherry_sql_migrations" ("filename", "sha256")
           VALUES ($1, $2)
           ON CONFLICT ("filename") DO UPDATE SET "sha256" = EXCLUDED."sha256"`,
          [m.filename, m.sha256],
        );
      }
      console.log(`Baselined ${migrations.length} SQL script(s) in _cherry_sql_migrations.`);
      return;
    }

    // command === 'up'
    const queue = forceChanged ? [...pending, ...drifted].sort((a, b) => a.filename.localeCompare(b.filename)) : pending;
    if (drifted.length > 0 && !forceChanged) {
      console.warn(
        `[WARN] ${drifted.length} already-applied script(s) have modified checksums (skipped; pass --force-changed to replay idempotent SQL): ${drifted.map((d) => d.filename).join(', ')}`,
      );
    }
    if (queue.length === 0) {
      console.log('Database is already up to date (0 pending SQL scripts).');
      return;
    }

    for (const m of queue) {
      try {
        await client.query(m.content);
        await client.query(
          `INSERT INTO "_cherry_sql_migrations" ("filename", "sha256", "appliedAt")
           VALUES ($1, $2, NOW())
           ON CONFLICT ("filename") DO UPDATE SET "sha256" = EXCLUDED."sha256", "appliedAt" = NOW()`,
          [m.filename, m.sha256],
        );
        console.log(`  [APPLIED] ${m.filename}`);
      } catch (err) {
        console.error(`  [FAILED]  ${m.filename}: ${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
    }
    console.log(`\nMIGRATION COMPLETE: applied ${queue.length} SQL script(s).`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('\nMIGRATION FAILED:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
