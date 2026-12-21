# Contributing to Cherry WMS

Thank you for your interest in contributing to **Cherry WMS** — an open-source cross-border 3PL Warehouse Management System.

## Quick Setup

1. Fork the repository and clone your fork locally.
2. Review [AGENTS.md](./AGENTS.md) for non-negotiable engineering boundaries (public-repo hygiene, additive SQL only, single audit/ledger sinks).
3. Install dependencies:
   ```bash
   cd wms-backend && npm install && npx prisma generate
   cd ../wms-frontend && npm install
   ```
4. For clean local PostgreSQL setup (using an isolated test database `DATABASE_URL_TEST`):
   ```bash
   node scripts/bootstrap-clean-db.mjs --with-demo
   ```

## Database Schema Changes (Important)

Cherry WMS supports self-hosted PostgreSQL deployments without managed PITR. Therefore:
- **Never** run `prisma migrate dev` or `prisma db push`.
- Add changes to `wms-backend/prisma/schema.prisma` **and** write an idempotent additive SQL script in `wms-backend/prisma/sql/`.
- Run `node scripts/migrate-sql.mjs status` and `node scripts/migrate-sql.mjs up` against your isolated test DB, followed by `npx ts-node scripts/check-schema-parity.ts` to guarantee zero schema drift.

## Quality Gates (Required Before Opening a PR)

Every pull request must pass all four CI checks:

```bash
node scripts/check-repo-policy.mjs               # 24 architecture, RBAC & security guards
python scripts/formal-verify-invariants.py       # Z3 SMT formal invariant & state machine proofs
cd wms-backend && npx tsc --noEmit && npm test   # Backend TypeScript + Jest unit/regression/PBT
cd wms-frontend && npm run build                 # Frontend TypeScript + Vite production build
```

## Public Repository Hygiene

- **Never** commit real customer data, commercial rate cards, carrier credentials, `.env` files, or `.dump` / `.csv` / `.xlsx` exports. Use synthetic test values only.
- All stateful workflow mutations must pass through `assertTransition()` in `wms-backend/src/common/state-machine.ts`.
- All inventory ledger and audit entries must go through `InventoryTransactionService` and `OperationLogService`.

## Licensing & Contributor Agreement

Cherry WMS is licensed under **GNU AGPL-3.0-only**. Before your first pull request can be merged, please review [CLA.md](./CLA.md) and ensure your commits include a DCO sign-off (`git commit -s`).
