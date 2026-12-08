# Cherry WMS — Agent Instructions

- **Repo layout**: `wms-backend/` (NestJS 11 + Prisma 7 + PostgreSQL) and `wms-frontend/` (React 19 + Vite 7 + Ant Design 5 + Tailwind 4).
- **Verify before finishing**:
  - `node scripts/check-repo-policy.mjs`
  - `cd wms-backend && npx tsc --noEmit && npm test`
  - `cd wms-frontend && npm run build`
- **Public repo boundary**: This repo is intentionally public. Never commit real customer data, commercial rate cards/surcharge prices, credentials, or DB dumps; use synthetic values in tests.
- **Database changes**: No managed PITR on shared Postgres. Additive idempotent SQL in `wms-backend/prisma/sql/` only after a backup; never run `prisma migrate dev` or `prisma db push`. E2E DB scripts require `DATABASE_URL_TEST`.
- **Git hygiene**: Never push without explicit user instruction.
