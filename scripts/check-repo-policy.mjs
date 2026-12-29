#!/usr/bin/env node
/**
 * Executable architecture, security, and domain policy checker for Cherry WMS.
 * Replaces prose rules previously scattered across docs, PRDs, and skills.
 *
 * Run: node scripts/check-repo-policy.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const failures = [];
let checksRun = 0;

function check(name, fn) {
  checksRun += 1;
  try {
    fn();
  } catch (err) {
    failures.push(`[${name}] ${err instanceof Error ? err.message : String(err)}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function read(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) throw new Error(`Missing expected file: ${relPath}`);
  return fs.readFileSync(full, 'utf8');
}

function walkFiles(relDir, exts, excludeRe = /node_modules|dist|legacy-ui|\.git/) {
  const start = path.join(ROOT, relDir);
  if (!fs.existsSync(start)) return [];
  const out = [];
  const stack = [start];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(ROOT, full).replace(/\\/g, '/');
      if (excludeRe.test(rel)) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (exts.some((ext) => entry.name.endsWith(ext))) {
        out.push(rel);
      }
    }
  }
  return out.sort();
}

/** Strip line and block comments for JS/TS/CSS static pattern checks. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

// ── Rule 1: No hardcoded secrets, dev JWT fallbacks, or third-party auth keys ──
check('secret-hygiene', () => {
  const files = [
    ...walkFiles('wms-backend/src', ['.ts'], /node_modules|dist|\.spec\.ts$/),
    ...walkFiles('wms-backend/scripts', ['.ts', '.sh', '.cmd']),
    ...walkFiles('wms-frontend/src', ['.ts', '.tsx']),
  ];
  const banned = [
    { re: /wms-dev-secret/, label: 'hardcoded wms-dev-secret fallback' },
    { re: /\b(?:pk|sk)_(?:test|live)_[A-Za-z0-9]{12,}\b/, label: 'hardcoded Clerk/Stripe API key' },
    { re: /process\.env\.JWT_(?:REFRESH_)?SECRET\s*(?:\|\||\?\?)/, label: 'JWT secret fallback expression' },
  ];
  for (const rel of files) {
    const content = stripComments(read(rel));
    for (const rule of banned) {
      if (rule.re.test(content)) {
        throw new Error(`${rel}: forbidden ${rule.label}`);
      }
    }
  }
});

// ── Rule 2: No spoofable X-Warehouse-Id header in code ─────────────────────────
check('no-spoofable-warehouse-header', () => {
  const files = [
    ...walkFiles('wms-backend/src', ['.ts']),
    ...walkFiles('wms-frontend/src', ['.ts', '.tsx']),
  ];
  for (const rel of files) {
    const code = stripComments(read(rel));
    if (/['"`]X-Warehouse-Id['"`]/i.test(code)) {
      throw new Error(`${rel}: must not send or read client-supplied X-Warehouse-Id header (scope comes from JWT actor-context)`);
    }
  }
});

// ── Rule 3: No raw localStorage 'token' auth desync ────────────────────────────
check('single-auth-token-store', () => {
  const files = walkFiles('wms-frontend/src', ['.ts', '.tsx']);
  for (const rel of files) {
    const code = stripComments(read(rel));
    if (/localStorage\.(?:get|set|remove)Item\(\s*['"]token['"]/.test(code)) {
      throw new Error(`${rel}: do not read/write raw localStorage 'token'; use useAuthStore`);
    }
  }
});

// ── Rule 4: React 19 + antd 5 feedback safety (no static antd message/modal) ───
check('antd-react19-feedback-bridge', () => {
  const files = walkFiles('wms-frontend/src', ['.ts', '.tsx']).filter(
    (f) => f !== 'wms-frontend/src/utils/feedback.ts',
  );
  const directImportRe = /import\s*\{[^}]*\b(message|notification)\b[^}]*\}\s*from\s*['"]antd['"]/;
  const staticModalRe = /\bModal\.(confirm|info|success|error|warning)\s*\(/;
  for (const rel of files) {
    const code = stripComments(read(rel));
    if (directImportRe.test(code)) {
      throw new Error(`${rel}: import message/notification from utils/feedback instead of antd`);
    }
    if (staticModalRe.test(code)) {
      throw new Error(`${rel}: use modal.* from utils/feedback or declarative <Modal> instead of static Modal.*`);
    }
  }
});

// ── Rule 5: No fabricated/mock data or hardcoded ¥ in Billing screens ──────────
check('no-mock-finance-screens', () => {
  const files = [
    ...walkFiles('wms-frontend/src/pages/Billing', ['.ts', '.tsx']),
    ...walkFiles('wms-frontend/src/pages/Fee/BillingGen', ['.ts', '.tsx']),
  ];
  assert(files.length > 0, 'Expected Billing / BillingGen files to exist');
  for (const rel of files) {
    const code = stripComments(read(rel));
    if (/mockBills|Math\.random\(|BIL-2603|¥/.test(code)) {
      throw new Error(`${rel}: forbidden mock/random/hardcoded-¥ artifact found in finance screen`);
    }
  }
});

// ── Rule 6: Outbound ship() stamps shippedAt & Users never exposes passwordHash ─
check('billing-and-user-safety', () => {
  const outboundSvc = stripComments(read('wms-backend/src/outbound-orders/outbound-orders.service.ts'));
  assert(
    /status\s*:\s*'SHIPPED'\s*,\s*shippedAt\b/.test(outboundSvc),
    'outbound-orders.service.ts: ship() must stamp shippedAt so monthly billing can match shipped orders',
  );
  const usersSvc = stripComments(read('wms-backend/src/users/users.service.ts'));
  assert(
    !/select\s*:\s*\{[^}]*passwordHash\s*:\s*true/.test(usersSvc),
    'users.service.ts: must never select/serialize passwordHash in responses',
  );
});

// ── Rule 7: Static controller route ordering (carriers before :id) ─────────────
check('controller-route-ordering', () => {
  const ctrl = read('wms-backend/src/outbound-orders/outbound-orders.controller.ts');
  const carriersIdx = ctrl.indexOf("@Get('outbound-orders/carriers')");
  const detailIdx = ctrl.indexOf("@Get('outbound-orders/:id')");
  assert(carriersIdx !== -1 && detailIdx !== -1, 'Expected carriers and :id routes in outbound-orders.controller.ts');
  assert(
    carriersIdx < detailIdx,
    'outbound-orders.controller.ts: @Get(outbound-orders/carriers) must appear before @Get(outbound-orders/:id)',
  );
});

// ── Rule 8: All DB-touching e2e-verify-*.ts scripts import _test-db-guard ──────
check('e2e-scripts-test-db-guard', () => {
  const scripts = walkFiles('wms-backend/scripts', ['.ts']).filter((f) =>
    path.basename(f).startsWith('e2e-verify-'),
  );
  for (const rel of scripts) {
    const content = read(rel);
    const touchesDb = /PrismaClient|PrismaService/.test(content);
    if (touchesDb && !content.includes('_test-db-guard')) {
      throw new Error(`${rel}: touches Prisma/DB without importing ./_test-db-guard`);
    }
  }
});

// ── Rule 9: Frontend permissions.ts parity with Prisma Role enum & routes.tsx ──
check('rbac-and-route-parity', () => {
  const schema = read('wms-backend/prisma/schema.prisma');
  const enumMatch = schema.match(/enum\s+Role\s*\{([\s\S]*?)\}/);
  assert(enumMatch, 'Could not parse enum Role from prisma/schema.prisma');
  const prismaRoles = enumMatch[1]
    .split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter(Boolean)
    .sort();

  const permSrc = read('wms-frontend/src/router/permissions.ts');
  const allRolesMatch = permSrc.match(/export const ALL_ROLES[^=]*=\s*\[([\s\S]*?)\]/);
  assert(allRolesMatch, 'Could not parse ALL_ROLES from permissions.ts');
  const feRoles = [...allRolesMatch[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort();
  assert(
    JSON.stringify(prismaRoles) === JSON.stringify(feRoles),
    `Role enum drift: prisma=[${prismaRoles.join(',')}] vs frontend=[${feRoles.join(',')}]`,
  );

  const routesSrc = read('wms-frontend/src/router/routes.tsx');
  const routePaths = new Set([...routesSrc.matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]));
  const permPaths = [...permSrc.matchAll(/'(\/[^']+)'\s*:/g)].map((m) => m[1]);
  const orphaned = permPaths.filter((p) => !routePaths.has(p));
  assert(orphaned.length === 0, `permissions.ts references paths missing from routes.tsx: ${orphaned.join(', ')}`);
});

// ── Rule 10: .gitignore protects commercial rate cards and DB dumps ────────────
check('gitignore-commercial-data-protection', () => {
  const gi = read('.gitignore');
  for (const required of ['*.xlsx', '*.csv', '*.dump', '!wms-backend/src/rate-cards/']) {
    assert(gi.includes(required), `.gitignore must contain "${required}"`);
  }
});

// ── Rule 11: Design invariants (logo preserved, no #000000 in dark CSS, no chrome emojis) ──
check('ui-design-invariants', () => {
  const logoPath = path.join(ROOT, 'wms-frontend/src/assets/logo.svg');
  assert(fs.existsSync(logoPath), 'wms-frontend/src/assets/logo.svg must be preserved');

  const css = stripComments(read('wms-frontend/src/index.css'));
  assert(!/#000000|#000\b/.test(css), 'index.css must not use pure #000000');

  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const chromeFiles = [
    'wms-frontend/src/router/routes.tsx',
    ...walkFiles('wms-frontend/src/layouts/v4', ['.ts', '.tsx']),
  ];
  for (const rel of chromeFiles) {
    const code = stripComments(read(rel));
    if (emojiRe.test(code)) {
      throw new Error(`${rel}: emojis are forbidden in navigation/chrome UI`);
    }
  }
});

// ── Rule 12: Additive DDL only (no prisma migrate dev / db push in scripts) ────
check('additive-ddl-only', () => {
  const pkg = read('wms-backend/package.json');
  assert(!/prisma\s+(?:migrate\s+dev|db\s+push)/.test(pkg), 'wms-backend/package.json must not invoke prisma migrate dev or db push');
  for (const rel of walkFiles('wms-backend/scripts', ['.ts', '.sh', '.cmd'])) {
    const content = read(rel);
    if (/prisma\s+(?:migrate\s+dev|db\s+push)/.test(content)) {
      throw new Error(`${rel}: forbidden prisma migrate dev / db push (use additive SQL in prisma/sql/)`);
    }
  }
});

// ── Rule 13: CUSTOMER role locked out of ALL non-Portal staff controllers ────────
check('customer-role-isolation', () => {
  const controllers = walkFiles('wms-backend/src', ['.controller.ts']).filter(
    (rel) => rel !== 'wms-backend/src/portal/portal.controller.ts',
  );
  assert(controllers.length > 0, 'Expected backend staff controller files');
  for (const rel of controllers) {
    const code = stripComments(read(rel));
    if (/@Roles\([^)]*'CUSTOMER'[^)]*\)/.test(code)) {
      throw new Error(`${rel}: CUSTOMER role must remain isolated to /portal and not admitted to staff routes`);
    }
  }
});

// ── Rule 14 (Ablation Failure Mode): Zero explicit `any` in pure domain & DTOs ─
check('no-explicit-any-in-core-domain', () => {
  const strictFiles = [
    ...walkFiles('wms-backend/src/billing-charges', ['.ts'], /\.spec\.ts$/),
    ...walkFiles('wms-backend/src/fee/dto', ['.ts']),
    'wms-backend/src/common/destination.ts',
    'wms-backend/src/common/warehouse-scope.ts',
    'wms-backend/src/common/state-machine.ts',
    'wms-backend/src/common/secrets.ts',
  ];
  for (const rel of strictFiles) {
    const code = stripComments(read(rel));
    if (/(?::\s*any\b|\bas\s+any\b)/.test(code)) {
      throw new Error(`${rel}: explicit \`any\` is forbidden in pure domain and DTO modules`);
    }
  }
});

// ── Rule 15 (Ablation Failure Mode): Every controller declares auth/RBAC metadata ─
check('controller-rbac-coverage', () => {
  const controllers = walkFiles('wms-backend/src', ['.controller.ts']);
  assert(controllers.length > 0, 'Expected backend controller files');
  for (const rel of controllers) {
    const code = stripComments(read(rel));
    if (!/@(?:Roles|Public|UseGuards)\(/.test(code)) {
      throw new Error(`${rel}: controller must declare explicit @Roles(), @Public(), or @UseGuards()`);
    }
  }
});

// ── Rule 16 (Ablation Failure Mode): No bare rowKey="code" in billing/fee tables ─
check('no-colliding-charge-table-rowkey', () => {
  const files = [
    ...walkFiles('wms-frontend/src/pages/Billing', ['.tsx']),
    ...walkFiles('wms-frontend/src/pages/Fee', ['.tsx']),
  ];
  for (const rel of files) {
    const code = stripComments(read(rel));
    if (/\browKey\s*=\s*['"]code['"]/.test(code)) {
      throw new Error(`${rel}: avoid bare rowKey="code" on charge tables (use composite kind+code key to prevent collisions)`);
    }
  }
});

// ── Rule 17 (Historical Fix f38faee): No double /api/v1 prefix on @Controller ──
check('no-double-api-prefix-controllers', () => {
  const controllers = walkFiles('wms-backend/src', ['.controller.ts']);
  for (const rel of controllers) {
    const code = stripComments(read(rel));
    const matches = [...code.matchAll(/@Controller\(\s*['"`]([^'"`]*)['"`]\s*\)/g)];
    for (const m of matches) {
      const route = m[1].replace(/^\/+/, '');
      if (/^api(?:\/|$)/i.test(route)) {
        throw new Error(`${rel}: @Controller('${m[1]}') duplicates global prefix 'api/v1'`);
      }
    }
  }
});

// ── Rule 18 (Historical Fix 4899ecf): No window.prompt() in frontend ───────────
check('no-browser-window-prompt', () => {
  const files = walkFiles('wms-frontend/src', ['.ts', '.tsx']);
  for (const rel of files) {
    const code = stripComments(read(rel));
    if (/\bwindow\.prompt\s*\(/.test(code)) {
      throw new Error(`${rel}: forbidden window.prompt() call (use controlled Ant Design Modal)`);
    }
  }
});

// ── Rule 19 (Formal Audit I9): All 14 workflow services enforce assertTransition ─
check('all-workflow-services-use-state-machine', () => {
  const workflowServices = [
    'wms-backend/src/receiving-orders/receiving-orders.service.ts',
    'wms-backend/src/outbound-orders/outbound-orders.service.ts',
    'wms-backend/src/waves/waves.service.ts',
    'wms-backend/src/boxes/boxes.service.ts',
    'wms-backend/src/rate-cards/rate-cards.service.ts',
    'wms-backend/src/transit-orders/transit-orders.service.ts',
    'wms-backend/src/stock-counts/stock-counts.service.ts',
    'wms-backend/src/returns/returns.service.ts',
    'wms-backend/src/shipments/shipments.service.ts',
    'wms-backend/src/bills/bills.service.ts',
    'wms-backend/src/putaway-tasks/putaway-tasks.service.ts',
    'wms-backend/src/replenishment/replenishment.service.ts',
    'wms-backend/src/wcs/wcs.service.ts',
    'wms-backend/src/common/exception-case.service.ts',
    'wms-backend/src/dock-appointments/dock-appointments.service.ts',
    'wms-backend/src/intercepts/intercepts.service.ts',
    'wms-backend/src/serials/serials.service.ts',
    'wms-backend/src/unclaimed/unclaimed.service.ts',
    'wms-backend/src/transit-ops/transit-ops.service.ts',
    'wms-backend/src/fba/fba-orders.service.ts',
    'wms-backend/src/fba/fba-transfers.service.ts',
    'wms-backend/src/finance-ops/receivables.service.ts',
    'wms-backend/src/org-system/announcements.service.ts',
  ];
  for (const rel of workflowServices) {
    const code = stripComments(read(rel));
    if (!/\bassertTransition\s*\(/.test(code)) {
      throw new Error(`${rel}: stateful workflow service must route status mutations through assertTransition()`);
    }
  }
});

// ── Rule 20 (Phase 0): Collaboration screens must be API-backed, never localStorage mocks ─
check('no-local-mock-collab-screens', () => {
  const collabFiles = [
    'wms-frontend/src/pages/DockCalendar/index.tsx',
    'wms-frontend/src/pages/Messages/index.tsx',
  ];
  for (const rel of collabFiles) {
    const code = stripComments(read(rel));
    if (/\blocalStorage\b|INITIAL_EVENTS|INITIAL_THREADS|Local Preview/.test(code)) {
      throw new Error(`${rel}: collaboration screen must use live backend APIs, not localStorage mock data`);
    }
  }
});

// ── Rule 21: Single audit & inventory-ledger sink (no direct Prisma writes) ────
check('single-audit-ledger-sink', () => {
  const sinks = new Set([
    'wms-backend/src/common/operation-log.service.ts',
    'wms-backend/src/common/inventory-transaction.service.ts',
  ]);
  const directRe = /\b(operationLog|inventoryTransaction)\s*\.\s*(create|createMany|createManyAndReturn|upsert)\b/;
  const files = walkFiles('wms-backend/src', ['.ts'], /node_modules|dist|\.spec\.ts$/);
  for (const rel of files) {
    if (sinks.has(rel)) continue;
    const code = stripComments(read(rel));
    if (directRe.test(code)) {
      throw new Error(`${rel}: direct operationLog/inventoryTransaction write bypasses audit/ledger sink service`);
    }
  }
});

// ── Rule 22: Backend build entrypoint matches Dockerfile CMD dist/main ─────────
check('backend-build-entrypoint-parity', () => {
  const cfg = JSON.parse(read('wms-backend/tsconfig.build.json'));
  const excl = Array.isArray(cfg.exclude) ? cfg.exclude : [];
  for (const required of ['scripts', 'prisma', 'prisma.config.ts']) {
    assert(
      excl.includes(required),
      `wms-backend/tsconfig.build.json must exclude "${required}" so nest build emits dist/main.js`,
    );
  }
  const dockerfile = read('wms-backend/Dockerfile');
  assert(
    dockerfile.includes('CMD ["node", "dist/main"]'),
    'wms-backend/Dockerfile must launch dist/main matching tsconfig.build.json',
  );
});

// ── Rule 23: Public-repo hygiene (LICENSE present, no internal hosts/local paths) ─
check('public-repo-hygiene', () => {
  assert(fs.existsSync(path.join(ROOT, 'LICENSE')), 'Root LICENSE file must exist');
  const pkgBackend = JSON.parse(read('wms-backend/package.json'));
  assert(
    pkgBackend.license && pkgBackend.license !== 'UNLICENSED',
    'wms-backend/package.json must declare an open-source license',
  );
  const files = [
    ...walkFiles('docs', ['.md']),
    ...walkFiles('wms-backend/prisma', ['.sql', '.ts']),
    ...walkFiles('wms-backend/scripts', ['.sh', '.cmd', '.ts']),
    ...walkFiles('wms-backend/src', ['.ts']),
    ...walkFiles('wms-frontend/src', ['.ts', '.tsx']),
  ];
  const forbidden = [
    { re: /supabase\.opentrust\.net/i, label: 'internal Supabase hostname' },
    { re: /E:\\Antigravity folder|E:\/Antigravity folder/i, label: 'developer local workstation path' },
    { re: /E:\\wms-backups|\/e\/wms-backups/i, label: 'developer local backup path' },
  ];
  for (const rel of files) {
    const content = read(rel);
    for (const rule of forbidden) {
      if (rule.re.test(content)) {
        throw new Error(`${rel}: contains forbidden ${rule.label}`);
      }
    }
  }
});

// ── Rule 24: Scoped SKU & bin uniqueness (never query product/location globally by bare sku/code) ─
check('scoped-sku-and-bin-uniqueness', () => {
  const srcFiles = walkFiles('wms-backend/src', ['.ts']).filter((f) => !f.endsWith('.spec.ts'));
  const forbidden = [
    { re: /product\.findUnique\s*\(\s*\{\s*where\s*:\s*\{\s*sku\b/, label: 'product.findUnique({ where: { sku } })' },
    { re: /location\.findUnique\s*\(\s*\{\s*where\s*:\s*\{\s*code\b/, label: 'location.findUnique({ where: { code } })' },
  ];
  for (const rel of srcFiles) {
    const content = read(rel);
    for (const rule of forbidden) {
      if (rule.re.test(content)) {
        throw new Error(`${rel}: forbidden unscoped lookup ${rule.label}; use composite (customerId, sku) / (warehouseId, code)`);
      }
    }
  }
});

// ── Rule 25 (PRD-308): Frontend pages must wrap CJK UI copy in tr() / bilingual props ─
check('frontend-pages-bilingual-i18n', () => {
  const pageFiles = walkFiles('wms-frontend/src/pages', ['.tsx']);
  const cjk = /[\u4e00-\u9fff]/;
  const bareJsxAttr = /\b(?:title|label|placeholder|okText|cancelText|tooltip)=["'][^"']*[\u4e00-\u9fff][^"']*["']/;
  const bareJsxText = />[^<>{}]*[\u4e00-\u9fff][^<>{}]*</;

  for (const rel of pageFiles) {
    const raw = read(rel);
    if (!cjk.test(raw)) continue;
    assert(
      /\buseI18n\b|\btr\s*\(|\btitleZh\b|\bzh\s*:/.test(raw),
      `${rel}: contains Chinese UI text without useI18n/tr() bilingual support`,
    );
    const code = stripComments(raw);
    const lines = code.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!cjk.test(line)) continue;
      if (/EN \/ 中文/.test(line)) continue;
      if (bareJsxAttr.test(line)) {
        throw new Error(`${rel}:${i + 1}: hardcoded Chinese JSX attribute (wrap in tr(en, zh))`);
      }
      if (bareJsxText.test(line) && !/\btr\s*\(/.test(line)) {
        throw new Error(`${rel}:${i + 1}: hardcoded Chinese JSX text node (wrap in tr(en, zh))`);
      }
    }
  }
});

// ── Rule 26 (PRD-401): No raw global fetch() in egress integration/carrier/ERP services ─
check('no-raw-fetch-without-ssrf-guard', () => {
  const dirs = [
    'wms-backend/src/integrations',
    'wms-backend/src/carriers',
    'wms-backend/src/erp-connectors',
  ];
  const rawFetchRe = /\bfetch\s*\(/;
  for (const dir of dirs) {
    const files = walkFiles(dir, ['.ts']).filter((f) => !f.endsWith('.spec.ts'));
    for (const rel of files) {
      const code = stripComments(read(rel));
      if (rawFetchRe.test(code)) {
        throw new Error(`${rel}: raw fetch() bypasses DNS-safe SSRF guard; use safeExternalFetch() / safeDownloadBuffer()`);
      }
    }
  }
});

// ── Rule 27 (PRD-401): Security-critical services must enforce warehouse scope & RBAC ─
check('prd401-scope-and-sod-guards', () => {
  const opLogSrc = stripComments(read('wms-backend/src/common/operation-log.service.ts'));
  assert(
    /\bscopedWarehouseId\s*\(/.test(opLogSrc),
    'operation-log.service.ts must enforce scopedWarehouseId() on audit queries',
  );
  const vasSrc = stripComments(read('wms-backend/src/vas/vas.service.ts'));
  assert(
    !/query\.customerId\s*\?\s*null\s*:\s*scopedWarehouseId/.test(vasSrc),
    'vas.service.ts must not bypass scopedWarehouseId() via staff-supplied query.customerId',
  );
  const dictCtrl = stripComments(read('wms-backend/src/common/dictionary.controller.ts'));
  assert(
    /@Roles\([^)]*\)\s*@Get\(\s*['"`]categories['"`]\s*\)/.test(dictCtrl) &&
      /@Roles\([^)]*\)\s*@Get\(\s*['"`]by-category\/:category['"`]\s*\)/.test(dictCtrl),
    'dictionary.controller.ts GET routes must carry explicit @Roles(...) decorators',
  );
});

// ── Rule 28 (PRD-408): Protected /metrics auth, zero-external-broker self-host & safe rollback guards ─
check('prd408-observability-and-ops-guards', () => {
  const metricsCtrl = stripComments(read('wms-backend/src/common/metrics.controller.ts'));
  assert(
    !/@Public\s*\(/.test(metricsCtrl),
    'metrics.controller.ts must NEVER be @Public() (must require admin RBAC or METRICS_TOKEN)',
  );
  assert(
    /@Roles\([^)]*'SUPER_ADMIN'/.test(metricsCtrl),
    'metrics.controller.ts must restrict metrics to admin roles',
  );
  const jwtGuard = stripComments(read('wms-backend/src/common/guards/jwt-auth.guard.ts'));
  assert(
    /timingSafeEqual/.test(jwtGuard) && /configuredMetricsToken\.length\s*>=\s*16/.test(jwtGuard),
    'jwt-auth.guard.ts must verify METRICS_TOKEN with timingSafeEqual and >=16 char minimum length',
  );
  const composeSelfhost = read('docker-compose.selfhost.yml');
  assert(
    !/^\s+(?:redis|kafka|jaeger):/m.test(composeSelfhost),
    'docker-compose.selfhost.yml must not introduce mandatory Redis/Kafka/Jaeger dependencies',
  );
  const safeUpgrade = read('scripts/safe-upgrade.mjs');
  assert(
    safeUpgrade.includes('Refusing destructive rollback without --yes') &&
      safeUpgrade.includes('--dry-run') &&
      !/compose\b[^\n]*\bdown\s+-v\b/.test(safeUpgrade),
    'scripts/safe-upgrade.mjs must enforce --yes rollback confirmation, --dry-run, and never wipe volumes with down -v',
  );
});

if (failures.length > 0) {
  console.error(`POLICY CHECK FAILED (${failures.length} failure(s) across ${checksRun} checks):`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}

console.log(`POLICY CHECK PASSED (${checksRun}/${checksRun} checks)`);
