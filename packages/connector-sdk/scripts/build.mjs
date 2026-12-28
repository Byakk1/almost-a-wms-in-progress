#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(pkgRoot, '..', '..');

const candidates = [
  path.join(pkgRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
  path.join(repoRoot, 'wms-backend', 'node_modules', 'typescript', 'bin', 'tsc'),
  path.join(repoRoot, 'wms-frontend', 'node_modules', 'typescript', 'bin', 'tsc'),
  path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
];

const tscScript = candidates.find((p) => fs.existsSync(p));
const res = tscScript
  ? spawnSync(process.execPath, [tscScript, '-p', path.join(pkgRoot, 'tsconfig.json')], {
      stdio: 'inherit',
    })
  : spawnSync(process.platform === 'win32' ? 'tsc.cmd' : 'tsc', ['-p', path.join(pkgRoot, 'tsconfig.json')], {
      stdio: 'inherit',
    });

process.exit(res.status ?? 1);
