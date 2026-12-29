#!/usr/bin/env node
/**
 * Syncs packages/connector-sdk/src -> wms-backend/src/connector-sdk so Docker builds
 * using context `./wms-backend` remain 100% self-contained without breaking dist/main.js.
 *
 * Usage:
 *   node scripts/sync-to-backend.mjs          # syncs src -> wms-backend/src/connector-sdk
 *   node scripts/sync-to-backend.mjs --check  # read-only parity verification (exits non-zero on drift)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');
const DEST_DIR = path.resolve(__dirname, '../../../wms-backend/src/connector-sdk');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function collectFiles(rootDir, { tsOnly = false } = {}) {
  const result = new Map();
  if (!fs.existsSync(rootDir)) return result;

  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (!tsOnly || entry.name.endsWith('.ts')) {
        const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
        result.set(rel, sha256File(fullPath));
      }
    }
  }

  walk(rootDir);
  return result;
}

function checkParity() {
  if (!fs.existsSync(SRC_DIR)) {
    console.error(`[sync-to-backend --check] Source directory missing: ${SRC_DIR}`);
    process.exit(1);
  }
  if (!fs.existsSync(DEST_DIR)) {
    console.error(`[sync-to-backend --check] Mirror directory missing: ${DEST_DIR}`);
    process.exit(1);
  }

  const srcFiles = collectFiles(SRC_DIR, { tsOnly: true });
  const destFiles = collectFiles(DEST_DIR, { tsOnly: false });

  const missingInDest = [];
  const extraInDest = [];
  const hashMismatch = [];

  for (const [rel, srcHash] of srcFiles.entries()) {
    if (!destFiles.has(rel)) {
      missingInDest.push(rel);
    } else if (destFiles.get(rel) !== srcHash) {
      hashMismatch.push(rel);
    }
  }
  for (const rel of destFiles.keys()) {
    if (!srcFiles.has(rel)) {
      extraInDest.push(rel);
    }
  }

  if (missingInDest.length || extraInDest.length || hashMismatch.length) {
    console.error('[sync-to-backend --check] DRIFT DETECTED between packages/connector-sdk/src and wms-backend/src/connector-sdk:');
    if (missingInDest.length) console.error(`  Missing in backend mirror: ${missingInDest.join(', ')}`);
    if (extraInDest.length) console.error(`  Extra in backend mirror:   ${extraInDest.join(', ')}`);
    if (hashMismatch.length) console.error(`  SHA-256 mismatch:          ${hashMismatch.join(', ')}`);
    console.error('Run `node packages/connector-sdk/scripts/sync-to-backend.mjs` to resync.');
    process.exit(1);
  }

  console.log(`[sync-to-backend --check] OK: ${srcFiles.size} files in parity (SHA-256 verified).`);
  process.exit(0);
}

function copyRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(s, d);
    } else if (entry.name.endsWith('.ts')) {
      fs.copyFileSync(s, d);
    }
  }
}

if (process.argv.includes('--check')) {
  checkParity();
} else {
  fs.rmSync(DEST_DIR, { recursive: true, force: true });
  copyRecursive(SRC_DIR, DEST_DIR);
  console.log(`Synced connector-sdk sources -> ${DEST_DIR}`);
}
