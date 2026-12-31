import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as yaml from 'js-yaml';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

describe('Release Pipeline: Multi-Arch GHCR Workflow & Prebuilt Self-Host Stack', () => {
  it('.github/workflows/release.yml parses cleanly and enforces fail-closed gates, native amd64+arm64 builds (no QEMU), manifest merge, and GitHub Release assets', () => {
    const wfPath = path.join(REPO_ROOT, '.github', 'workflows', 'release.yml');
    const raw = fs.readFileSync(wfPath, 'utf8');
    const doc = yaml.load(raw) as Record<string, any>;

    expect(doc.on?.push?.tags).toContain('v*.*.*');
    expect(doc.permissions).toMatchObject({ contents: 'write', packages: 'write' });

    const jobs = doc.jobs ?? {};
    expect(jobs['verify-release-gates']).toBeDefined();
    expect(jobs['build-by-arch']?.needs).toContain('verify-release-gates');
    expect(jobs['merge-manifests']?.needs).toContain('build-by-arch');
    expect(jobs['create-github-release']?.needs).toContain('merge-manifests');

    const archMatrix: Array<{ name: string; arch: string; runner: string; platform: string }> =
      jobs['build-by-arch']?.strategy?.matrix?.include ?? [];
    expect(archMatrix).toHaveLength(6);
    const combos = archMatrix.map((m) => `${m.name}:${m.arch}:${m.runner}`).sort();
    expect(combos).toEqual([
      'backend:amd64:ubuntu-latest',
      'backend:arm64:ubuntu-24.04-arm',
      'bootstrap:amd64:ubuntu-latest',
      'bootstrap:arm64:ubuntu-24.04-arm',
      'frontend:amd64:ubuntu-latest',
      'frontend:arm64:ubuntu-24.04-arm',
    ]);

    // Zero QEMU emulation; native digest push + imagetools merge + safe semver latest=auto
    expect(raw).not.toContain('setup-qemu-action');
    expect(raw).toContain('docker buildx imagetools create');
    expect(raw).toContain('OWNER_LOWER="${GITHUB_REPOSITORY_OWNER,,}"');
    expect(raw).toContain('latest=auto');
    expect(raw).toContain('docs/api/openapi.json');
    expect(raw).toContain('docs/api/openapi.yaml');
    expect(raw).toContain('docker-compose.selfhost.yml');
  });

  it('docker-compose.selfhost.yml pairs all 3 GHCR prebuilt images with local build fallbacks', () => {
    const composePath = path.join(REPO_ROOT, 'docker-compose.selfhost.yml');
    const doc = yaml.load(fs.readFileSync(composePath, 'utf8')) as Record<string, any>;
    const services = doc.services ?? {};

    expect(services['init-db']?.image).toContain('cherry-wms-bootstrap:${CHERRY_WMS_TAG:-latest}');
    expect(services['init-db']?.build?.context).toBe('.');
    expect(services['init-db']?.build?.dockerfile).toBe('./wms-backend/Dockerfile.bootstrap');
    expect(services['init-db']?.build?.target).toBeUndefined();
    expect(services['init-db']?.volumes).toBeUndefined();

    expect(services.backend?.image).toContain('cherry-wms-backend:${CHERRY_WMS_TAG:-latest}');
    expect(services.backend?.build?.target).toBe('runner');

    expect(services.frontend?.image).toContain('cherry-wms-frontend:${CHERRY_WMS_TAG:-latest}');
    expect(services.frontend?.build?.target).toBe('runner');
  });

  it('safe-upgrade.mjs defaults to prebuilt GHCR pull and supports --build for source compilation', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-release-test-'));
    try {
      const envFile = path.join(tmpDir, '.env');
      const initRes = spawnSync(
        process.execPath,
        [path.join(REPO_ROOT, 'scripts', 'init-env.mjs'), '--out', envFile, '--image-tag', '1.0.0'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(initRes.status).toBe(0);
      expect(fs.readFileSync(envFile, 'utf8')).toContain('CHERRY_WMS_TAG=1.0.0');

      const pullDry = spawnSync(
        process.execPath,
        [
          path.join(REPO_ROOT, 'scripts', 'safe-upgrade.mjs'),
          'upgrade',
          '--dry-run',
          '--env-file',
          envFile,
          '--backup-dir',
          path.join(tmpDir, 'bk'),
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(pullDry.status).toBe(0);
      expect(pullDry.stdout).toContain('pull init-db backend frontend');
      expect(pullDry.stdout).not.toContain('up -d --build');

      const buildDry = spawnSync(
        process.execPath,
        [
          path.join(REPO_ROOT, 'scripts', 'safe-upgrade.mjs'),
          'upgrade',
          '--dry-run',
          '--build',
          '--env-file',
          envFile,
          '--backup-dir',
          path.join(tmpDir, 'bk'),
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(buildDry.status).toBe(0);
      expect(buildDry.stdout).toContain('build init-db');
      expect(buildDry.stdout).toContain('up -d --build backend frontend');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
