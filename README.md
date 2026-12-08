# Cherry WMS

3PL Warehouse Management System (`wms-backend`: NestJS 11 + Prisma 7 + PostgreSQL; `wms-frontend`: React 19 + Vite 7 + Ant Design 5 + Tailwind 4).

## Quick Start

```bash
# Backend (http://127.0.0.1:3001/api/v1, Swagger at /api/docs)
cd wms-backend && npm install && npx prisma generate && npm run start:dev

# Frontend (http://127.0.0.1:5173)
cd wms-frontend && npm install && npm run dev
```

## Verification

```bash
node scripts/check-repo-policy.mjs   # Architecture, security, RBAC & design policy guards
cd wms-backend && npx tsc --noEmit && npm test
cd wms-frontend && npm run build
```

## Operational Docs

- Database backup & restore runbook: [docs/runbooks/backup-and-restore.md](docs/runbooks/backup-and-restore.md)
- Warehouse pilot SOP: [docs/operations/pilot-sop-and-ownership.md](docs/operations/pilot-sop-and-ownership.md)
