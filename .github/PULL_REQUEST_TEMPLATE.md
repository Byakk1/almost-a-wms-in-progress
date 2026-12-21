## Summary

<!-- Briefly describe the problem solved and key changes made. -->

## Type of Change

- [ ] Bug fix (non-breaking)
- [ ] New feature / WMS workflow
- [ ] 3PL billing / financial invariant change
- [ ] Additive SQL migration (`wms-backend/prisma/sql/`)
- [ ] Documentation / ops runbook

## Verification Checklist

- [ ] `node scripts/check-repo-policy.mjs` passes
- [ ] `python scripts/formal-verify-invariants.py` passes (if state machines or financial/inventory logic changed)
- [ ] `cd wms-backend && npx tsc --noEmit && npm test` passes
- [ ] `cd wms-frontend && npm run build` passes
- [ ] No real customer data, commercial rate cards, secrets, or local workstation paths included
- [ ] Commits are signed off (`git commit -s`) in accordance with [CLA.md](./CLA.md)
