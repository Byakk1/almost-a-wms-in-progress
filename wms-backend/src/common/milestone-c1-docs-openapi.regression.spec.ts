import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as yaml from 'js-yaml';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

describe('Milestone C · Commit 1: Code-Generated State Machines & Static OpenAPI 3.0 Spec', () => {
  it('docs/architecture/state-machines.md stays in sync with state-machine.ts and covers all 33 machines', () => {
    const res = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'gen-state-machines-doc.mjs'), '--check'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('33 machines verified in sync');

    const md = fs.readFileSync(
      path.join(REPO_ROOT, 'docs', 'architecture', 'state-machines.md'),
      'utf8',
    );
    // Verify Mermaid diagrams & GitHub-compatible underscore anchors exist
    expect(md).toContain('```mermaid');
    expect(md).toContain('stateDiagram-v2');
    expect(md).toContain('#receiving_transitions');
    expect(md).toContain('#outbound_transitions');
    expect(md).toContain('#credit_note_transitions');
    expect(md).toContain('#bill_dispute_transitions');
    expect(md).toContain('ON_HOLD_PRICING');
    expect(md).not.toContain('<br/>');
  });

  it('docs/api/openapi.json and openapi.yaml are valid, synced OpenAPI 3.0 specs with core endpoints', () => {
    const jsonPath = path.join(REPO_ROOT, 'docs', 'api', 'openapi.json');
    const yamlPath = path.join(REPO_ROOT, 'docs', 'api', 'openapi.yaml');
    expect(fs.existsSync(jsonPath)).toBe(true);
    expect(fs.existsSync(yamlPath)).toBe(true);

    const jsonDoc = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Record<string, any>;
    const yamlDoc = yaml.load(fs.readFileSync(yamlPath, 'utf8')) as Record<string, any>;

    expect(jsonDoc.openapi).toMatch(/^3\.0\./);
    expect(jsonDoc.info?.title).toBe('Cherry WMS API');
    expect(jsonDoc.info?.version).toBe('1.0.0');
    expect(yamlDoc).toEqual(jsonDoc);

    const paths = Object.keys(jsonDoc.paths ?? {});
    expect(paths.length).toBeGreaterThanOrEqual(400);
    expect(paths).toContain('/api/v1/health');
    expect(paths).toContain('/api/v1/outbound-orders');
    expect(paths).toContain('/api/v1/open/erp/orders');
    expect(paths).toContain('/api/v1/connectors/woocommerce/webhooks/orders');
    expect(paths).toContain('/api/v1/connectors/easypost/webhooks/tracking');
    expect(paths).toContain('/api/v1/system-modules');
  });
});
