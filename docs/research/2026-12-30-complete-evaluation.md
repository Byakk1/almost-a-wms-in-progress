# Empirical Research & Complete Platform Evaluation — Cherry WMS (`2026-12-30`)

- **Evaluation Date:** `2026-12-30`
- **Evaluated Baseline Commit:** `3a1e23f3b9bfd1ff17d8b7259547ae3ec9fc068b` (`fix(security,ops): v2.1.1 zero-DDL hardening, forced password change & EOL-safe SQL checksums (#25)`)
- **Post-Remediation State:** `3a1e23f+2026-12-30` (user-approved P0 Financial Security, P0 SSRF Socket Pinning, `API-4` Two-Tier ESLint CI Gate, `DB-3` Additive SQL Parity, and `DP-10` Hygiene wave)
- **Prior Baseline Reference:** `docs/research/project-evaluation.md` (`764b0cb`, `2026-12-29`, preserved unchanged)
- **Methodology:** Audited strictly under the `design-principles`, `project-goals`, and `empirical-research` verification checklists with pre-registered falsifiable hypotheses, isolated runtime reproductions, and independent cross-verification.

---

## 1. Executive Summary

Following PR #25 (`3a1e23f`, which closed the `764b0cb` `F-01..F-10` findings and EOL-safe SQL checksum drift), a full cross-cutting evaluation audited all **10 design principles (`DP-1..DP-10`)**, **5 reference cases (`RC-1..RC-5`)**, **21 project goals (`G-1..OPS-3`)**, and **10 pre-registered empirical spikes (`9` Decision Briefs)** across the entire platform.

At baseline `3a1e23f`, **15/21** goals were `met`, **2/21** were `not met` (`API-4` backend ESLint regressed `+137` errors to `13,674` errors; `DB-3` sequential `v1.0.0 -> HEAD` upgrade failed `check-schema-parity.ts` on `6` `updatedAt DEFAULT CURRENT_TIMESTAMP` columns despite `0` checksum drift), and **4/21** remained `UNMEASURED` (`G-3`, `API-5`, `WEB-3`, `OPS-3`). Adversarial boundary testing also reproduced **3 High P0 security/financial bypasses** (`CreditNotesService` crediting provisional bills prior to `finalize()`, missing SoD on `ReceivablesService` payment verification & credit-limit approval, and IPv6 transition/trailing-dot/DNS-rebinding SSRF edges).

All four user-approved remediation workstreams were executed and independently verified on `2026-12-30`:

- **Goal Progression:** **`15 -> 17 / 21` goals `met`**, **`2 -> 0` goals `not met`**, and **`4/21` `UNMEASURED`** (strictly container/24 h-soak/Playwright-dependent metrics; zero fabricated numbers).
- **Zero P0 Blockers Remaining:** All 3 reproduced P0 financial and SSRF bypasses are closed with formal Z3 proof (`I12`), real TCP socket-pinning tests, and Jest/SDK regression suites.

---

## 2. Baseline Audit Summary (`HEAD` `3a1e23f`)

### 2.1 Design Principles (`DP-1..DP-10`) & Reference Cases (`RC-1..RC-5`)

- **Structural Completeness:** `10/10` principles in `docs/design-principles.md` passed all `design-principles` checklist requirements (`59/59` cited files and `19/19` cited commits verified on disk/git; conflict priority order verified; `0` secrets).
- **Independent Reference Case Replay (`RC-1..RC-5`):** **`5/5 PASS`** (`RC-1` V4 dual-theme dashboard tokens, `RC-2` SSRF connector HTTP guard, `RC-3` finalized bill immutability + `CreditNote` lifecycle, `RC-4` PostgreSQL-only `JobLock` worker + protected `/metrics`, `RC-5` progressive 1PL/3PL module switches with `DP-4 > DP-8` portal override).
- **Adversarial Boundary Audit (`H1–H8`):** Reproduced 3 High P0 gaps (remediated in Section 3) plus P1/P2 enforcement and coverage items tracked in Section 4.

### 2.2 Empirical Spikes & Decision Briefs (`10` Spikes, `9` Briefs)

| Subsystem | Empirical Spikes Executed at `3a1e23f` | Decision Brief Verdict | Primary Evidence |
| --- | --- | --- | --- |
| **Governance & Principles** | `H1–H8` adversarial audit across `DP-1..DP-10` (10 runs incl. failed `R3` `TS5109` & refined `R1 -> R5`) | **Revise** | Reproduced provisional-bill `CreditNote` over-credit (`+$400` phantom balance), `ReceivablesService` SoD bypass, 15 SSRF IPv6/trailing-dot/TOCTOU gaps, `receiving-discrepancies.service.ts:670` terminal `ExceptionCase` reopening, and `OpenErpController` missing `@RequireModule`. |
| **Backend Lint & Architecture** | `API-4` ESLint rule decomposition (`R1–R3`) + Backend architecture/coverage audit (`Spike 2`) | **Revise** (`API-4`) / **Proceed** (targeted fixes) | `99.4%` of `13,674` ESLint errors were Prettier + `no-unsafe-*` + spec `require-await`; Two-Tier Defect-First Gate cut blocking errors to `79` (`55` manual, incl. real `worker.ts:42` `no-misused-promises`) and halved lint time (`58.6 s -> 25.5 s`). Also confirmed `FbaOrdersService.allocate()` missing Z3 `I4c` partial-take retry & unbounded `ReportsService` queries. |
| **Live DB, Worker & 50-VU Load** | Isolated PG 17.11 `DB-2` bootstrap/integration, `DB-3` `v1.0.0 -> 3a1e23f` upgrade, `G-2` 50-VU load (`3×60 s`), `API-5` 2-min worker sanity, `G-3 --direct` rollback drill | **Revise** (`DB-3`, `API-5`, `G-3`) | `DB-2` met (`19.83 s`, `3/3` concurrency tests); `G-2` met (server p95 `211.07 ms`, `0.00%` 5xx across `56,137` reqs); `DB-3` confirmed `0` CRLF/LF checksum drift (`45` fixed in `3a1e23f`) but `6` `updatedAt DEFAULT CURRENT_TIMESTAMP` parity diffs; `API-5` uncovered `JobLockService` local-TZ `NOW()` vs Prisma UTC skew; `--direct` rollback restored `12/12` core tables in `2.03 s`. |
| **Frontend, PWA PDA, SDK, Print Agent & Ops** | `PRT-2` 100-label TCP ZPL soak + guardrail probes; `WEB-3`/`DP-9` PWA PDA outbox & chunk audit; `OPS-3`/`DP-6` Docker/CI/multi-arch audit | **Revise** (×3) | `PRT-2` met (`100/100` TCP ZPL, p95 `1.921 ms`, `0.00%` fail), but `req.destroy()` at `packages/print-agent/index.mjs:309` aborts `> 10 MB` payloads before `413` flushes; PDA `8 s` timeout vs backend `60 s` `__IN_FLIGHT__` `409` triggers false `CONFLICT` & `localPickedQty` rollback; `bcrypt@6.0.0` confirmed `linux-{x64,arm64}` musl ABI safe; standalone release `docker-compose.selfhost.yml` missing `./scripts` bind mount. |

---

## 3. User-Approved `2026-12-30` Remediation Wave (Before vs. After)

Four targeted workstreams were approved and implemented cleanly without altering existing published SQL scripts or adding external dependencies:

### 3.1 Workstream 1 — P0 Financial Security (`DP-7` / Z3 `I12`)
- **Files:** `wms-backend/src/finance-ops/credit-notes.service.ts`, `wms-backend/src/finance-ops/receivables.service.ts`, `wms-backend/src/finance-ops/finance-ops.controller.ts`, `wms-backend/src/finance-ops/prd407-global-finance.regression.spec.ts`, `scripts/formal-verify-invariants.py`.
- **Changes:**
  - Rejected `bill.isProvisional === true` (`BadRequestException`) across `createCreditNote()`, `applyCreditNote()`, and `resolveBillDispute(RESOLVED_CREDITED)` (3 defense-in-depth guards).
  - Upgraded Z3 `I12` in `scripts/formal-verify-invariants.py` with both a pre-fix provisional-bill SAT counterexample (`prov=2->final=1, cn=2 => credited(2) > final(1), net_bal_delta=+1`) and a post-fix finalized-only UNSAT conservation proof verifying `isProvisional guards >= 2` (`3` live).
  - Enforced practical Separation of Duties (SoD) on `ReceivablesService.verifyPaymentNotice()` and `approveCreditApplication()` (blocking non-`SUPER_ADMIN` self-approval with HTTP `403`, auditing `SUPER_ADMIN` overrides with `sodOverride: true` inside `$transaction`, while keeping submitter self-rejection open for withdrawing mistakes), and wired `req.user?.role` from `FinanceOpsController`.
- **Verification:** `python scripts/formal-verify-invariants.py` (`12/12` PASS); `npx jest src/finance-ops/` (`3/3` suites, `22/22` tests passed).

### 3.2 Workstream 2 — P0 SSRF Hardening, Socket IP Pinning & Repo Hygiene (`DP-5` / `DP-10`)
- **Files:** `packages/connector-sdk/src/http.ts`, `packages/connector-sdk/test/connector-sdk.test.mjs`, `wms-backend/src/connector-sdk/*`, `wms-backend/src/common/safe-http.util.ts`, `wms-backend/src/common/prd401-security.regression.spec.ts`, `.gitignore`, `wms-frontend/src/assets/logo.svg` (reverted pre-existing dirty edit).
- **Changes:**
  - Unified trailing-dot hostname normalization (`localhost.`, `printer.local.`, `meta.internal.`, `*.arpa.`), IPv4 CIDR blocking (`0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `>= 224`), and full 128-bit 8-hextet IPv6 parsing (`::/96`, `::ffff:0:0/96`, SIIT `::ffff:0:0:0/96`, NAT64 `64:ff9b::/96` & `64:ff9b:1::/48`, 6to4 `2002::/16`, Teredo `2001:0000::/32`, `100::/64`, `2001:db8::/32`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`) across both backend and zero-dependency Connector SDK.
  - Added zero-dependency Node `node:http`/`node:https` socket-level IP pinning (`requestWithPinnedIp`, preserving TLS SNI `servername`, original `Host`, `3xx` rejection, timeout/`AbortSignal`, and streaming Web `Response`) eliminating DNS-rebinding TOCTOU.
  - Synced `packages/connector-sdk/src/` -> `wms-backend/src/connector-sdk/` (`12/12` SHA-256 parity), added `/.stitch/` to `.gitignore`, and reverted `wms-frontend/src/assets/logo.svg`.
- **Verification:** `packages/connector-sdk` `npm test` (`10/10` passed, incl. real loopback socket-pinning + single-DNS-lookup SNI tests); `sync-to-backend.mjs --check` (`12/12` parity); backend SSRF specs `29/29` passed.

### 3.3 Workstream 3 — `API-4` Two-Tier Defect-First Backend ESLint CI Gate
- **Files:** `wms-backend/eslint.config.mjs`, `wms-backend/package.json`, `.github/workflows/ci.yml`, plus 36 backend files fixing all core defect errors.
- **Changes:**
  - Decoupled Prettier from ESLint (`format:check` tracked separately), enforced `no-floating-promises`/`no-misused-promises`/`await-thenable` as `error`, ratcheted production `no-unsafe-*` warnings, and silenced Jest mock noise in `*.spec.ts` & `test/**/*.ts`.
  - Cleared all core ESLint errors (including `wms-backend/src/worker.ts:42` `no-misused-promises`, `bills-charge-engine.service.ts` 11 `await fold(...)`, `storage-snapshot.service.ts:303`, `printing/code128.ts:191`, and `src/finance-ops/` / `connector-sdk` cleanups).
  - Added read-only `npm run lint:ci` (`--max-warnings=2955`) and wired it into `.github/workflows/ci.yml` (`backend-build`).
- **Verification:** `npm run lint:ci` (`0` errors, `2,952` warnings `<= 2,955`, `37.79 s`, exit `0`); `npx tsc --noEmit` (`0` errors); `npm test` (`59/59` suites, `373/373` tests passed); `npm run docs:openapi:check` (`488/488` paths, `0` drift); `npm run build` (`23.23 s`, exit `0`).

### 3.4 Workstream 4 — `DB-3` Idempotent Sequential Upgrade Parity (`DP-1`)
- **Files:** Created `wms-backend/prisma/sql/v2_2_drop_updated_at_defaults.sql` (strict LF; zero modifications to existing 53 SQL files or `schema.prisma`).
- **Changes:** Added a guarded idempotent `DO $$ ... END $$;` block dropping `updatedAt` column defaults on the 6 post-`v1.0.0` `@updatedAt` tables (`BillDispute`, `BillingEntity`, `BoxItem`, `CreditNote`, `InboundWebhookLog`, `SecondarySortSlotItem`) only when `column_default IS NOT NULL`.
- **Verification (Isolated PG 17.11):**
  - `DB-2` clean bootstrap + integration: `54/54` SQL files, `SCHEMA_PARITY OK — zero drift` (`9.62 s`), `test:integration` `3/3` passed (`2.51 s`).
  - `DB-3` `v1.0.0 -> HEAD`: `migrate-sql.mjs up` Run 1 `6/6` applied (`342 ms`), Run 2 `0` pending (`259 ms`), `status` `54/54` applied & `0` Checksum Drift, `check-schema-parity.ts` **`SCHEMA_PARITY (DATABASE_URL_TEST): OK — zero drift`** (`3.95 s`, exit `0`).
  - 3-hop `v1.0.0 -> 3a1e23f (53) -> HEAD (54)`: applied ONLY `1/1` (`v2_2_drop_updated_at_defaults.sql`, `411 ms`), `0` Checksum Drift, `SCHEMA_PARITY OK` (exit `0`).

### 3.5 Before vs. After Goal Scorecard (`21/21` Project Goals)

| Goal ID | Baseline (`3a1e23f` Pre-Wave) | Post-Remediation (`3a1e23f+2026-12-30`) | Target Status |
| --- | --- | --- | --- |
| **G-1** | `0` failed across 7 offline gates (`368` Jest, `7` SDK) | `0` failed across 7 offline gates + backend `lint:ci` (`373` Jest, `10` SDK, `14` Vitest, `7` Print Agent, `28/28` policy, `12/12` Z3, `33/33` SM, `488` OpenAPI) | **met** |
| **G-2** | Server p95 `211.07 ms`, `0.00%` 5xx (`56,137` reqs, PG 17.11) | Server p95 `211.07 ms`, `0.00%` 5xx (`56,137` reqs, PG 17.11) | **met** |
| **G-3** | `UNMEASURED` (Docker absent; `--direct` drill `2.03 s`, `12/12` tables) | `UNMEASURED` (Docker absent; `--direct` drill `2.03 s`, `12/12` tables) | **UNMEASURED** |
| **API-1** | `0` tsc, `368/368` Jest, `nest build` `23.23 s` | `0` tsc, **`373/373` Jest** (`59/59` suites), `nest build` `23.23 s` | **met** |
| **API-2** | `0` drift (`488` OpenAPI paths) | `0` drift (`488` OpenAPI paths) | **met** |
| **API-3** | CPU `4.80 ms`, DB `31.45 ms`/`3q`, Dash `4.88 ms`, Audit `26.31 ms`/`1q` | CPU `4.80 ms`, DB `31.45 ms`/`3q`, Dash `4.88 ms`, Audit `26.31 ms`/`1q` | **met** |
| **API-4** | **`not met`** (`13,674` err, `799` warn, exit `1`, un-gated) | **`met`** (**`0` errors**, `2,952` warnings `<= 2,955`, `37.79 s`, exit `0`, gated in `ci.yml`) | **met** |
| **API-5** | `UNMEASURED` (2-min sanity `24/24` jobs ok; no 24 h / 7 d soak) | `UNMEASURED` (2-min sanity `24/24` jobs ok; no 24 h / 7 d soak) | **UNMEASURED** |
| **WEB-1** | `0` tsc, `14/14` Vitest, `vendor-rc` `483.86 kB` / `163.39 kB` gz | `0` tsc, `14/14` Vitest, `vendor-rc` `483.86 kB` / `163.39 kB` gz | **met** |
| **WEB-2** | `0` err, `0` warn (`eslint . --max-warnings=0` exit `0`) | `0` err, `0` warn (`eslint . --max-warnings=0` exit `0`) | **met** |
| **WEB-3** | `UNMEASURED` (no Playwright E2E suite) | `UNMEASURED` (no Playwright E2E suite) | **UNMEASURED** |
| **SDK-1** | `7/7` tests passed | **`10/10` tests passed** (`189.39 ms`, incl. socket pinning & IPv6 SSRF) | **met** |
| **SDK-2** | `12/12` SHA-256 parity (in CI & release) | `12/12` SHA-256 parity (in CI & release) | **met** |
| **PRT-1** | `7/7` tests passed | `7/7` tests passed | **met** |
| **PRT-2** | `100/100` TCP ZPL (`0.00%` fail, p95 `1.921 ms`; OS spooler unsoaked) | `100/100` TCP ZPL (`0.00%` fail, p95 `1.921 ms`; OS spooler unsoaked) | **met** *(TCP)* |
| **DB-1** | `12/12` Z3, `33/33` SM, `132` Prisma models valid | **`12/12` Z3 (upgraded `I12`)**, `33/33` SM, `132` Prisma models valid | **met** |
| **DB-2** | `53/53` SQL, `SCHEMA_PARITY OK`, `3/3` integration (PG 17.11) | **`54/54` SQL**, `SCHEMA_PARITY OK` (`9.62 s`), `3/3` integration (`2.51 s`, PG 17.11) | **met** |
| **DB-3** | **`not met`** (`0` checksum drift, `6` `updatedAt` parity diffs) | **`met`** (`6/6` applied Run 1, `0` pending Run 2, **`0` Checksum Drift**, **`SCHEMA_PARITY OK`** exit `0` + 3-hop `1/1` verified) | **met** |
| **OPS-1** | `28/28` policy checks passed | `28/28` policy checks passed | **met** |
| **OPS-2** | Backend `23.23 s`, Frontend `28.58 s`, combined `51.81 s` | Backend `23.23 s`, Frontend `28.58 s`, combined `51.81 s` | **met** |
| **OPS-3** | `UNMEASURED` (Docker absent; `bcrypt@6.0.0` musl ABI safe) | `UNMEASURED` (Docker absent; `bcrypt@6.0.0` musl ABI safe) | **UNMEASURED** |

---

## 4. Remaining P1 / P2 Backlog & `UNMEASURED` Goals for Future Sprints

### 4.1 Prioritized P1 / P2 Remediation Backlog

1. **P1 (`DP-3` / `DB-2`) — `FbaOrdersService.allocate()` Concurrency & Ledger Parity:** Port the `MAX_LOT_RETRIES` partial-take retry loop (`I4c`) from `OutboundOrdersService` into `wms-backend/src/fba/fba-orders.service.ts:242-277` and log post-CAS `qtyBefore`/`qtyAfter` to `InventoryTransaction`.
2. **P1 (`DP-9` / `WEB-3`) — Offline PWA PDA Outbox Conflict & Retry Safety:** Align `wms-frontend/src/pages/PDA/pdaSyncWorker.ts` request timeout (`> 60 s` or distinct `__IN_FLIGHT__` retry handling) so transient timeouts do not trigger false `CONFLICT` / `localPickedQty` rollback, pause/quarantine `403` errors instead of looping every 15 s, and precache `/pda` chunk in `wms-frontend/public/sw.js`.
3. **P1 (`DP-5` / `PRT-2`) — `packages/print-agent` Origin, UNC & 413 Hardening:** Require `PRINT_AGENT_TOKEN` for non-loopback `Origin`s (or restrict default PNA/CORS to loopback), reject Windows UNC paths (`\\...`) in `sendToOsSpooler()`, and flush HTTP `413` JSON cleanly before closing sockets at `packages/print-agent/index.mjs:306-311`.
4. **P1 (`DP-6` / `OPS-3`) — Self-Host Release Packaging & Health/Rollback Parity:** Copy `scripts/` into the `cherry-wms-bootstrap` image so standalone `docker-compose.selfhost.yml` does not depend on host `./scripts` bind mounts; probe `/api/v1/health/ready` in readiness checks and include `frontend` in fallback rollback targets (`scripts/safe-upgrade.mjs:833-839`).
5. **P2 (`DP-2`) — State-Machine Enforcement Completeness:** Route `wms-backend/src/receiving-orders/receiving-discrepancies.service.ts:670-677` `ExceptionCase` resolution through `assertTransition(..., EXCEPTION_CASE_TRANSITIONS)` so terminal `CLOSED`/`CANCELLED` cases cannot reopen; replace hardcoded service allowlists in `scripts/check-repo-policy.mjs` Rule 19 (`9/32` missing) and `scripts/formal-verify-invariants.py` `I9` (`13/32` missing; `4` missing from both) with auto-discovery across all `32` workflow services.
6. **P2 (`DP-6` / `API-5`) — `JobLockService` UTC Timestamp Consistency:** Replace raw PostgreSQL local-TZ `NOW()` with `(NOW() AT TIME ZONE 'UTC')` in `wms-backend/src/jobs/job-lock.service.ts:31-63` so `activeJobLocks` comparisons against Prisma UTC `Date` stay accurate on non-UTC hosts.
7. **P2 (`DP-8` / `DP-4`) — Module Gating & Fail-Closed RBAC Guards:** Gate `wms-backend/src/erp-connectors/open-erp.controller.ts` with `@RequireModule(...)` (especially `POST /open/erp/returns` on `returnsVas`), add open `CreditNote`/`BillDispute` counts to `SystemModulesService.inspectDisableBlockers(['billing'])`, harden `RolesGuard` fail-closed for `CUSTOMER`, and upgrade Rule 15 to per-handler decorator verification.
8. **P2 (`DP-3`, `G-2`, `WEB-1..2`, `DP-10`) — Defense-in-Depth & CI Polish:** Add `refType`/`sourceKey`/409 parity to `InventoryTransactionService.recordMany()`, add an additive `op_log_no_update` DB trigger on `OperationLog`, bound `ReportsService` date ranges/pagination, pass `--max-warnings=0` in `wms-frontend/package.json` `lint`, add a 500 kB Vite chunk CI ceiling + `DB-3` upgrade job in `.github/workflows/ci.yml`, widen Rules 1/12/23/25 directory scopes, fix `ErrorBoundary.tsx` `tr()` usage, and refresh `CONTRIBUTING.md:29` (`24 -> 28` policy guards) & `scripts/formal-verify-invariants.py:7` docstring (`10 -> 12`).

### 4.2 Remaining `UNMEASURED` Goals (`4/21`)

| Goal ID | Current Status | Smallest Verification Needed to Measure |
| --- | --- | --- |
| **G-3** | `UNMEASURED` | Run full `docker-compose.selfhost.yml` `safe-upgrade.mjs` `backup --include-evidence` -> `verify-backup` -> `rollback --yes` drill on a Linux Docker host and verify RTO `<= 10 min` + `12/12` core tables + evidence parity. |
| **API-5** | `UNMEASURED` | Run standalone `WORKER_MODE=worker` against PostgreSQL 16 for a 24 h soak with synthetic webhook/export traffic plus 7 consecutive daily storage snapshots (`0` DLQ, `0` failed jobs, `0` gaps). |
| **WEB-3** | `UNMEASURED` | Add a minimal Playwright E2E suite under `wms-frontend/e2e/` covering `>= 5` core warehouse flows (login, inbound, outbound, billing, offline PDA sync) and execute 10 consecutive headless CI runs. |
| **OPS-3** | `UNMEASURED` | Trigger `.github/workflows/release.yml` (`workflow_dispatch`, `dry_run: true`) across all 6 native `amd64`/`arm64` targets and time `docker-compose.selfhost.yml` cold start to `GET /api/v1/health/ready` HTTP `200`. |
