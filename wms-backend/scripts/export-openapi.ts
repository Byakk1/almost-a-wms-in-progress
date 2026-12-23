/**
 * Static OpenAPI 3.0 JSON & YAML Exporter for Cherry WMS.
 *
 * Compiles the full NestJS AppModule metadata graph offline (with PrismaService
 * stubbed so zero database connection is required), builds the OpenAPI 3.0 document
 * via `@nestjs/swagger`, canonicalizes keys for deterministic output across OSes,
 * and writes (or `--check` verifies) `docs/api/openapi.json` and `docs/api/openapi.yaml`.
 *
 * Usage:
 *   cd wms-backend && npx ts-node scripts/export-openapi.ts
 *   cd wms-backend && npx ts-node scripts/export-openapi.ts --check
 */
import fs from 'node:fs';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

// Ensure deterministic, policy-compliant offline env before importing AppModule
function ensureOfflineEnv() {
  const defaults: Record<string, string> = {
    NODE_ENV: 'test',
    SNAPSHOT_JOB: 'off',
    DATABASE_URL: 'postgresql://openapi:offline@127.0.0.1:5432/openapi_offline',
    JWT_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    JWT_REFRESH_SECRET: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    CREDENTIALS_ENCRYPTION_KEY: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  };
  for (const [k, v] of Object.entries(defaults)) {
    if (!process.env[k]) {
      process.env[k] = v;
    }
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        sorted[key] = canonicalize(v);
      }
    }
    return sorted;
  }
  return value;
}

const TOP_LEVEL_OPENAPI_ORDER = [
  'openapi',
  'info',
  'servers',
  'tags',
  'security',
  'paths',
  'components',
];

function canonicalizeRoot(rawDoc: Record<string, unknown>): Record<string, unknown> {
  const sorted = canonicalize(rawDoc) as Record<string, unknown>;
  const ordered: Record<string, unknown> = {};
  for (const key of TOP_LEVEL_OPENAPI_ORDER) {
    if (key in sorted) ordered[key] = sorted[key];
  }
  for (const key of Object.keys(sorted)) {
    if (!(key in ordered)) ordered[key] = sorted[key];
  }
  return ordered;
}
function normalizeLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

async function main() {
  ensureOfflineEnv();

  // Synchronous CommonJS require after offline env is initialized (compatible with ts-node)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { AppModule } = require('../src/app.module') as typeof import('../src/app.module');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaService } = require('../src/prisma/prisma.service') as typeof import('../src/prisma/prisma.service');

  const checkOnly = process.argv.includes('--check');
  const repoRoot = path.resolve(__dirname, '..', '..');
  const outDir = path.join(repoRoot, 'docs', 'api');
  const jsonPath = path.join(outDir, 'openapi.json');
  const yamlPath = path.join(outDir, 'openapi.yaml');

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(PrismaService)
    .useValue({
      $connect: async () => undefined,
      $disconnect: async () => undefined,
    })
    .compile();

  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Cherry WMS API')
    .setDescription(
      'Open-source Cross-Border 3PL & 1PL Warehouse Management System REST API. ' +
        'Supports staff JWT authentication, shipper Customer Portal JWT, and machine/ERP `X-API-Key` integration endpoints.',
    )
    .setVersion('1.0.0')
    .setLicense('AGPL-3.0-only', 'https://www.gnu.org/licenses/agpl-3.0.html')
    .addServer('http://127.0.0.1:3001', 'Local / Self-Hosted Loopback')
    .addBearerAuth()
    .addApiKey(
      {
        type: 'apiKey',
        name: 'X-API-Key',
        in: 'header',
        description: 'Shipper / machine API key (ck_cust_* or ck_staff_*)',
      },
      'api-key',
    )
    .build();

  const rawDoc = SwaggerModule.createDocument(app, swaggerConfig);
  const doc = canonicalizeRoot(rawDoc as unknown as Record<string, unknown>);
  const pathCount = Object.keys((doc.paths as Record<string, unknown>) ?? {}).length;

  const jsonOutput = `${JSON.stringify(doc, null, 2)}\n`;
  const yamlHeader =
    '# AUTO-GENERATED FILE: DO NOT EDIT MANUALLY.\n' +
    '# Regenerate via: cd wms-backend && npm run docs:openapi\n';
  const yamlOutput =
    yamlHeader +
    yaml.dump(doc, {
      indent: 2,
      lineWidth: 120,
      noRefs: true,
      sortKeys: false,
    });

  // Close Nest app context cleanly (without invoking DB disconnect errors)
  await app.close().catch(() => undefined);

  if (checkOnly) {
    const errors: string[] = [];
    for (const [label, filePath, expected] of [
      ['docs/api/openapi.json', jsonPath, normalizeLf(jsonOutput)],
      ['docs/api/openapi.yaml', yamlPath, normalizeLf(yamlOutput)],
    ] as const) {
      if (!fs.existsSync(filePath)) {
        errors.push(`Missing ${label}`);
        continue;
      }
      const existing = normalizeLf(fs.readFileSync(filePath, 'utf8'));
      if (existing !== expected) {
        errors.push(`${label} is out of sync with NestJS controllers/DTOs`);
      }
    }
    if (errors.length > 0) {
      console.error('OPENAPI DRIFT DETECTED:\n  - ' + errors.join('\n  - '));
      console.error('Run: cd wms-backend && npm run docs:openapi');
      process.exit(1);
    }
    console.log(`OPENAPI SPEC OK (${pathCount} API paths verified in sync across JSON & YAML).`);
    process.exit(0);
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(jsonPath, jsonOutput, 'utf8');
  fs.writeFileSync(yamlPath, yamlOutput, 'utf8');
  console.log(`Exported OpenAPI 3.0 spec (${pathCount} paths):`);
  console.log(`  - ${path.relative(repoRoot, jsonPath)}`);
  console.log(`  - ${path.relative(repoRoot, yamlPath)}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('EXPORT-OPENAPI FAILED:', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
