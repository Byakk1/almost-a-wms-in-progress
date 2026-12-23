#!/usr/bin/env node
/**
 * Syncs packages/connector-sdk/src -> wms-backend/src/connector-sdk so Docker builds
 * using context `./wms-backend` remain 100% self-contained without breaking dist/main.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');
const DEST_DIR = path.resolve(__dirname, '../../../wms-backend/src/connector-sdk');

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

fs.rmSync(DEST_DIR, { recursive: true, force: true });
copyRecursive(SRC_DIR, DEST_DIR);
console.log(`Synced connector-sdk sources -> ${DEST_DIR}`);
