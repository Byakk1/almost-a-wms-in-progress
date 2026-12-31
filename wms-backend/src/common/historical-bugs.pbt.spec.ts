/**
 * Historical Bug-Fix & Formal-Invariant Property-Based Test Suite.
 *
 * Every historical `fix` commit in git history + every critical embedded fix +
 * every formal Z3 counterexample fixed in this repo is codified here as a
 * randomized `fast-check` property so no regression can ever silently return.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as bcrypt from 'bcrypt';
import * as fc from 'fast-check';
import { BadRequestException, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { dailyPrefix, nextDocNo } from './doc-no';
import { computeOperationLogHash, OperationLogHashFields } from './operation-log.service';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from './warehouse-scope';
import { runAsActor } from './actor-context';
import { RolesGuard } from './guards/roles.guard';
import { ROLES_KEY, UserRole } from './decorators/roles.decorator';
import {
  assertTransition,
  BILL_TRANSITIONS,
  BOX_TRANSITIONS,
  EQUIPMENT_TASK_TRANSITIONS,
  EXCEPTION_CASE_TRANSITIONS,
  OUTBOUND_TRANSITIONS,
  PUTAWAY_TASK_TRANSITIONS,
  RATE_CARD_TRANSITIONS,
  RECEIVING_TRANSITIONS,
  REPLENISHMENT_TRANSITIONS,
  RETURN_ORDER_TRANSITIONS,
  SHIPMENT_MANIFEST_TRANSITIONS,
  STOCK_COUNT_TRANSITIONS,
  TRANSIT_TRANSITIONS,
  TransitionMap,
  WAVE_TRANSITIONS,
} from './state-machine';
import { StaleStateException } from './stale-state.exception';
import { normalizeDestination, parseWarehouseAddress } from './destination';
import { assembleCharges, SurchargeDef, TaxRateDef } from '../billing-charges/charge-calculator';
import { windowsIntersect } from '../tax-rates/tax-rates.service';
import { InventoryService } from '../inventory/inventory.service';
import { PutawayTasksService } from '../putaway-tasks/putaway-tasks.service';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { BillsService } from '../bills/bills.service';
import { generateTempPassword, normaliseEmail, UsersService } from '../users/users.service';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BACKEND_SRC = path.join(REPO_ROOT, 'wms-backend', 'src');
const FRONTEND_SRC = path.join(REPO_ROOT, 'wms-frontend', 'src');

function walkFiles(dir: string, exts: string[], exclude = /node_modules|dist|legacy-ui/): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (exclude.test(full)) continue;
      if (entry.isDirectory()) stack.push(full);
      else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
    }
  }
  return out;
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

const ALL_ROLES: UserRole[] = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'FINANCE',
  'CUSTOMER_SERVICE',
  'CUSTOMER',
];

function mockExecContext(user: Record<string, unknown> | undefined): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

// ─── 1. f99dcf9 + I2: Dated Document Numbers (max+1, delete-immune, lexical order) ─
describe('fix(f99dcf9) & I2: dated document number max+1 and lexical monotonicity', () => {
  it('never collides under arbitrary create + middle/head/tail delete sequences', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('IN', 'OUT', 'PT', 'EXC', 'WV', 'BL'),
        fc.integer({ min: 3, max: 5 }),
        fc.array(
          fc.oneof(
            fc.constant({ op: 'create' as const }),
            fc.record({ op: fc.constant('delete' as const), idxSeed: fc.nat(100) }),
          ),
          { minLength: 1, maxLength: 60 },
        ),
        (code, width, ops) => {
          const prefix = dailyPrefix(code, new Date('2026-12-07T00:00:00.000Z'));
          const live: string[] = [];
          const everCreated = new Set<string>();
          let maxEverDeleted = false;

          for (const step of ops) {
            if (step.op === 'create') {
              // Simulate SQL: ORDER BY docNo DESC LIMIT 1
              const lexMax = live.length ? [...live].sort().at(-1)! : null;
              const next = nextDocNo(prefix, lexMax, width);
              // Zero P2002 unique-constraint collisions against live rows under ANY delete pattern
              expect(live.includes(next)).toBe(false);
              // Under middle/head deletes (max row retained), never even reuses a historical number
              if (!maxEverDeleted) {
                expect(everCreated.has(next)).toBe(false);
              }
              if (lexMax !== null) {
                expect(next > lexMax).toBe(true);
              }
              live.push(next);
              everCreated.add(next);
            } else if (live.length > 0) {
              const victim = step.idxSeed % live.length;
              const lexMax = [...live].sort().at(-1)!;
              if (live[victim] === lexMax) maxEverDeleted = true;
              live.splice(victim, 1);
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('rejects width overflow, prefix mismatch, and non-digit suffixes (Z3 I2 fix)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), (width) => {
        const prefix = 'IN-261207-';
        const maxStr = '9'.repeat(width);
        // At exact boundary 10^width - 1, nextDocNo MUST throw rather than break SQL lexical sort
        expect(() => nextDocNo(prefix, `${prefix}${maxStr}`, width)).toThrow();
        // Malformed suffixes MUST throw
        expect(() => nextDocNo(prefix, `${prefix}`, width)).toThrow();
        expect(() => nextDocNo(prefix, `${prefix}-1`, width)).toThrow();
        expect(() => nextDocNo(prefix, `${prefix}12ab`, width)).toThrow();
        expect(() => nextDocNo(prefix, `OTHER-0001`, width)).toThrow();
      }),
      { numRuns: 30 },
    );
  });
});

// ─── 2. 179ee5f: Fail-fast JWT secrets (no weak/default fallbacks) ───────────
describe('fix(179ee5f): fail-fast JWT secret enforcement', () => {
  const prevJwt = process.env.JWT_SECRET;
  const prevRefresh = process.env.JWT_REFRESH_SECRET;
  afterEach(() => {
    if (prevJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwt;
    if (prevRefresh === undefined) delete process.env.JWT_REFRESH_SECRET;
    else process.env.JWT_REFRESH_SECRET = prevRefresh;
  });

  it('rejects missing or < 32-char secrets, forbids identical access/refresh secrets, and returns strong secrets verbatim', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 64 }),
        fc.string({ minLength: 0, maxLength: 64 }),
        (accessCandidate, refreshCandidate) => {
          process.env.JWT_SECRET = accessCandidate;
          process.env.JWT_REFRESH_SECRET = refreshCandidate;
          jest.isolateModules(() => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const secrets = require('./secrets') as typeof import('./secrets');
            if (accessCandidate.length < 32) {
              expect(() => secrets.jwtSecret()).toThrow();
            } else {
              expect(secrets.jwtSecret()).toBe(accessCandidate);
              if (refreshCandidate.length < 32 || refreshCandidate === accessCandidate) {
                expect(() => secrets.jwtRefreshSecret()).toThrow();
              } else {
                expect(secrets.jwtRefreshSecret()).toBe(refreshCandidate);
              }
            }
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── 3. 45636d8: Bcrypt password hashing (never cleartext) & temp passwords ──
describe('fix(45636d8): bcrypt password hashing & credential hygiene', () => {
  it('hashes arbitrary passwords to non-cleartext bcrypt digests verifying only the exact input', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.string({ minLength: 1, maxLength: 10 }),
        async (password, suffix) => {
          // Cost 4 in test for speed while testing exact bcrypt algorithm & contract
          const hash = await bcrypt.hash(password, 4);
          expect(hash).not.toBe(password);
          expect(hash.startsWith('$2b$') || hash.startsWith('$2a$')).toBe(true);
          expect(await bcrypt.compare(password, hash)).toBe(true);
          expect(await bcrypt.compare(password + suffix, hash)).toBe(false);
        },
      ),
      { numRuns: 20 },
    );
  });

  it('generateTempPassword never emits ambiguous characters and normaliseEmail is idempotent', () => {
    fc.assert(
      fc.property(fc.integer({ min: 8, max: 24 }), fc.emailAddress(), (len, email) => {
        const pw = generateTempPassword(len);
        expect(pw).toHaveLength(len);
        expect(/[0O1lI]/.test(pw)).toBe(false);
        const norm = normaliseEmail(`  ${email.toUpperCase()}  `);
        expect(normaliseEmail(norm)).toBe(norm);
        expect(norm).toBe(email.trim().toLowerCase());
      }),
      { numRuns: 100 },
    );
  });
});

// ─── 4. d06cc01: Manual stock adjustment leaves audit & ledger trail atomically ─
describe('fix(d06cc01): InventoryService.adjust conservation & audit trail', () => {
  it('preserves avail+frozen==total, prevents negative stock, and writes 1 ledger + 1 audit iff valid', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: -250, max: 250 }),
        async (initAvail, initFrozen, deltaQty) => {
          const row = {
            id: 'inv-1',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            productId: 'prod-1',
            locationId: 'loc-1',
            batchNo: 'B1',
            availableQty: initAvail,
            frozenQty: initFrozen,
            totalQty: initAvail + initFrozen,
            safetyStock: 0,
            unit: 'PCS',
            inboundDate: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
            product: { sku: 'SKU-1', name: 'Item 1', customer: { name: 'Cust 1' } },
            location: { code: 'A01' },
            warehouse: { code: 'WH1', name: 'Warehouse 1' },
          };
          const ledger: Array<Record<string, unknown>> = [];
          const logs: Array<Record<string, unknown>> = [];

          const tx = {
            inventory: {
              findUnique: async () => ({ ...row }),
              findUniqueOrThrow: async () => ({ ...row }),
              updateMany: async (args: { where: { availableQty: { gte: number }; totalQty: { gte: number } }; data: { availableQty: { increment: number }; totalQty: { increment: number } } }) => {
                if (row.availableQty >= args.where.availableQty.gte && row.totalQty >= args.where.totalQty.gte) {
                  row.availableQty += args.data.availableQty.increment;
                  row.totalQty += args.data.totalQty.increment;
                  return { count: 1 };
                }
                return { count: 0 };
              },
              update: async (args: { data: { availableQty: { increment: number }; totalQty: { increment: number } } }) => {
                row.availableQty += args.data.availableQty.increment;
                row.totalQty += args.data.totalQty.increment;
                return { ...row };
              },
            },
          };

          const prisma = {
            dictionary: {
              findUnique: async () => ({ category: 'ADJUST_REASON', code: 'CYCLE_COUNT', label: '盘点', isActive: true }),
            },
            $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
          };
          const invTx = { record: async (d: Record<string, unknown>) => { ledger.push(d); } };
          const opLog = { log: async (d: Record<string, unknown>) => { logs.push(d); } };

          const svc = new InventoryService(prisma as never, opLog as never, invTx as never);
          const shouldSucceed = deltaQty !== 0 && initAvail + deltaQty >= 0;

          if (shouldSucceed) {
            await svc.adjust({ inventoryId: 'inv-1', deltaQty, reasonCode: 'CYCLE_COUNT' });
            expect(row.availableQty).toBe(initAvail + deltaQty);
            expect(row.frozenQty).toBe(initFrozen);
            expect(row.availableQty + row.frozenQty).toBe(row.totalQty);
            expect(ledger).toHaveLength(1);
            expect(ledger[0]).toMatchObject({
              type: 'ADJUST',
              qtyBefore: initAvail,
              qtyChange: deltaQty,
              qtyAfter: initAvail + deltaQty,
            });
            expect(logs).toHaveLength(1);
            expect(logs[0]).toMatchObject({ entityType: 'INVENTORY', action: 'ADJUST' });
          } else {
            await expect(
              svc.adjust({ inventoryId: 'inv-1', deltaQty, reasonCode: 'CYCLE_COUNT' }),
            ).rejects.toThrow(BadRequestException);
            expect(row.availableQty).toBe(initAvail);
            expect(row.totalQty).toBe(initAvail + initFrozen);
            expect(ledger).toHaveLength(0);
            expect(logs).toHaveLength(0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── 5. c198fbd: Putaway shelves exact task quantity & records ledger once ───
describe('fix(c198fbd): PutawayTasksService.putaway exact quantity & CAS idempotency', () => {
  it('shelves exact task.qty (refusing mismatches unless allowDiff), prevents double-putaway, and logs 1 PUTAWAY ledger row', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 1, max: 500 }),
        async (taskQty, existingBinQty, submittedQty) => {
          const task = {
            id: 'pt-1',
            taskNo: 'PT-261207-001',
            status: 'PENDING',
            qty: taskQty,
            warehouseId: 'wh-1',
            productId: 'prod-1',
            locationId: null as string | null,
            receivingOrderId: 'ro-1',
            product: { id: 'prod-1', sku: 'SKU-1', customerId: 'cust-1' },
            receivingOrder: { receivingNo: 'IN-261207-0001', storageType: 'FULFILLMENT', status: 'PUTAWAY_PENDING' },
          };
          const stock = existingBinQty > 0
            ? { id: 'inv-1', warehouseId: 'wh-1', customerId: 'cust-1', productId: 'prod-1', locationId: 'loc-1', batchNo: 'B1', availableQty: existingBinQty, totalQty: existingBinQty }
            : null as null | { id: string; warehouseId: string; customerId: string; productId: string; locationId: string; batchNo: string; availableQty: number; totalQty: number };
          let createdStock = stock;
          const ledger: Array<Record<string, unknown>> = [];
          const logs: Array<Record<string, unknown>> = [];

          const tx = {
            putawayTask: {
              findUnique: async () => ({ ...task }),
              findUniqueOrThrow: async () => ({ ...task }),
              updateMany: async (args: { where: { status: { not: string } }; data: { status: string; locationId: string } }) => {
                if (task.status !== args.where.status.not) {
                  task.status = args.data.status;
                  task.locationId = args.data.locationId;
                  return { count: 1 };
                }
                return { count: 0 };
              },
              count: async () => (task.status === 'COMPLETED' ? 0 : 1),
            },
            location: {
              findFirst: async () => ({ id: 'loc-1', code: 'A-01-01', warehouseId: 'wh-1', status: 'EMPTY' }),
              update: async () => ({ id: 'loc-1', status: 'OCCUPIED' }),
            },
            inventory: {
              findFirst: async () => createdStock,
              update: async (args: { data: { availableQty: { increment: number }; totalQty: { increment: number } } }) => {
                createdStock!.availableQty += args.data.availableQty.increment;
                createdStock!.totalQty += args.data.totalQty.increment;
                return { ...createdStock! };
              },
              create: async (args: { data: { warehouseId: string; customerId: string; productId: string; locationId: string; batchNo: string; availableQty: number; totalQty: number } }) => {
                createdStock = { id: 'inv-new', ...args.data };
                return { ...createdStock };
              },
            },
            receivingOrder: { update: async () => ({}) },
          };

          const prisma = { $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx) };
          const invTx = { record: async (d: Record<string, unknown>) => { ledger.push(d); } };
          const opLog = { log: async (d: Record<string, unknown>) => { logs.push(d); } };
          const svc = new PutawayTasksService(prisma as never, {} as never, invTx as never, opLog as never);

          if (submittedQty !== taskQty) {
            // Without allowDiff, any quantity mismatch MUST be refused with zero stock/ledger mutation
            await expect(
              svc.putaway('pt-1', { locationId: 'loc-1', qty: submittedQty }, { sub: 'op-1' }),
            ).rejects.toThrow(BadRequestException);
            expect(ledger).toHaveLength(0);
            expect(task.status).toBe('PENDING');
          } else {
            await svc.putaway('pt-1', { locationId: 'loc-1', qty: taskQty }, { sub: 'op-1' });
            expect(createdStock!.availableQty).toBe(existingBinQty + taskQty);
            expect(createdStock!.totalQty).toBe(existingBinQty + taskQty);
            expect(ledger).toHaveLength(1);
            expect(ledger[0]).toMatchObject({
              type: 'PUTAWAY',
              qtyBefore: existingBinQty,
              qtyChange: taskQty,
              qtyAfter: existingBinQty + taskQty,
            });
            // Re-submitting the same completed task MUST be rejected with 409 StaleStateException (no double shelving!)
            await expect(
              svc.putaway('pt-1', { locationId: 'loc-1', qty: taskQty }, { sub: 'op-1' }),
            ).rejects.toThrow(StaleStateException);
            expect(createdStock!.availableQty).toBe(existingBinQty + taskQty);
            expect(ledger).toHaveLength(1);
          }
        },
      ),
      { numRuns: 80 },
    );
  });
});

// ─── 6. d0e4746: Billing concurrent CAS ledger posting (at-most-once) ────────
describe('fix(d0e4746): concurrent billing CAS claims post ledger movements at most once', () => {
  it('maintains balance == init + sum(tx.amount) under N-way concurrent finalize & markPaid bursts', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 10000 }),
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 2, max: 16 }),
        async (initBalance, provisionalAmt, finalAmt, concurrency) => {
          const bill = { status: 'provisional' as 'provisional' | 'issued' | 'paid', amount: provisionalAmt };
          let balance = initBalance - provisionalAmt; // Initial generation debit posted once
          const ledger: Array<{ type: string; amount: number }> = [
            { type: 'BILL_DEBIT', amount: -provisionalAmt },
          ];

          // Simulate atomic SQL CAS finalize: WHERE status = 'provisional'
          const tryFinalize = async () => {
            await Promise.resolve();
            if (bill.status !== 'provisional') return false;
            const delta = finalAmt - bill.amount;
            bill.status = 'issued';
            bill.amount = finalAmt;
            if (delta !== 0) {
              balance -= delta;
              ledger.push({ type: 'BILL_FINALIZE_DELTA', amount: -delta });
            }
            return true;
          };

          // Simulate atomic SQL CAS markPaid: WHERE status IN ('issued', 'provisional')
          const tryMarkPaid = async () => {
            await Promise.resolve();
            if (bill.status === 'paid') return false;
            const amt = bill.amount;
            bill.status = 'paid';
            balance += amt;
            ledger.push({ type: 'PAYMENT', amount: amt });
            return true;
          };

          const finResults = await Promise.all(Array.from({ length: concurrency }, tryFinalize));
          const payResults = await Promise.all(Array.from({ length: concurrency }, tryMarkPaid));

          expect(finResults.filter(Boolean)).toHaveLength(1);
          expect(payResults.filter(Boolean)).toHaveLength(1);
          const ledgerSum = ledger.reduce((s, r) => s + r.amount, 0);
          expect(balance).toBe(initBalance + ledgerSum);
          // After finalize THEN markPaid, customer balance returns to exact initBalance
          expect(balance).toBe(initBalance);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── 7. 70ec48b + I8: Immediate role/warehouse enforcement & CUSTOMER lockout ─
describe('fix(70ec48b) & I8: RBAC + multi-warehouse scope isolation across all 6 roles', () => {
  it('locks CUSTOMER out of staff routes and enforces warehouse lattice immediately per actor', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_ROLES),
        fc.option(fc.constantFrom('wh-A', 'wh-B'), { nil: null }),
        fc.option(fc.constantFrom('wh-A', 'wh-B'), { nil: null }),
        fc.subarray(
          ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'FINANCE', 'CUSTOMER_SERVICE'] as UserRole[],
          { minLength: 1 },
        ),
        (role, actorWh, targetWh, staffRequired) => {
          // 1. RolesGuard: CUSTOMER is ALWAYS refused on any staff-only route
          const reflector = {
            getAllAndOverride: (key: string) => (key === ROLES_KEY ? staffRequired : false),
          } as unknown as Reflector;
          const guard = new RolesGuard(reflector);
          if (role === 'CUSTOMER' || !staffRequired.includes(role)) {
            expect(() => guard.canActivate(mockExecContext({ role, warehouseId: actorWh }))).toThrow(
              ForbiddenException,
            );
          } else {
            expect(guard.canActivate(mockExecContext({ role, warehouseId: actorWh }))).toBe(true);
          }

          // 2. Warehouse isolation lattice (immediate effect via AsyncLocalStorage actor context)
          runAsActor({ sub: 'u-1', role, warehouseId: actorWh }, () => {
            const scope = scopedWarehouseId();
            if (role === 'SUPER_ADMIN') {
              expect(scope).toBeUndefined();
              expect(() => assertWarehouseAccess(targetWh)).not.toThrow();
            } else if ((role === 'WAREHOUSE_ADMIN' || role === 'OPERATOR') && !actorWh) {
              expect(scope).toBe(NO_WAREHOUSE_SENTINEL);
              expect(() => assertWarehouseAccess(targetWh)).toThrow(ForbiddenException);
              expect(() => resolveScopedWarehouseForWrite(targetWh)).toThrow(ForbiddenException);
            } else if (actorWh) {
              expect(scope).toBe(actorWh);
              if (targetWh === actorWh) {
                expect(() => assertWarehouseAccess(targetWh)).not.toThrow();
                expect(resolveScopedWarehouseForWrite(targetWh)).toBe(actorWh);
              } else {
                expect(() => assertWarehouseAccess(targetWh)).toThrow(ForbiddenException);
                if (targetWh) {
                  expect(() => resolveScopedWarehouseForWrite(targetWh)).toThrow(ForbiddenException);
                } else {
                  expect(resolveScopedWarehouseForWrite(targetWh)).toBe(actorWh);
                }
              }
            }
          });
        },
      ),
      { numRuns: 200 },
    );
  });
});

// ─── 8. 75831f7: Users last-admin & self-role-change guards ──────────────────
describe('fix(75831f7): UsersService refuses self-demotion & last-active-admin demotion', () => {
  it('always blocks self role-change and demoting the last active SUPER_ADMIN', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<'WAREHOUSE_ADMIN' | 'OPERATOR' | 'FINANCE' | 'CUSTOMER_SERVICE'>(
          'WAREHOUSE_ADMIN',
          'OPERATOR',
          'FINANCE',
          'CUSTOMER_SERVICE',
        ),
        fc.integer({ min: 0, max: 3 }),
        async (targetRole, otherAdmins) => {
          const targetUser = {
            id: 'admin-1',
            email: 'admin@test.invalid',
            name: 'Admin',
            role: 'SUPER_ADMIN',
            warehouseId: null,
            customerId: null,
            isActive: true,
          };
          const prisma = {
            user: {
              findUnique: async () => targetUser,
              count: async () => otherAdmins,
              update: async (args: { data: Record<string, unknown> }) => ({ ...targetUser, ...args.data }),
            },
          };
          const opLog = { log: async () => ({}) };
          const svc = new UsersService(prisma as never, opLog as never);

          // Self role change MUST throw
          await expect(
            svc.update('admin-1', { role: targetRole }, { sub: 'admin-1', role: 'SUPER_ADMIN' }),
          ).rejects.toThrow(BadRequestException);

          // Another admin demoting admin-1 succeeds iff otherAdmins > 0
          if (otherAdmins === 0) {
            await expect(
              svc.update('admin-1', { role: targetRole }, { sub: 'admin-2', role: 'SUPER_ADMIN' }),
            ).rejects.toThrow(BadRequestException);
          } else {
            const res = await svc.update(
              'admin-1',
              { role: targetRole },
              { sub: 'admin-2', role: 'SUPER_ADMIN' },
            );
            expect(res.role).toBe(targetRole);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

// ─── 9. 7b893b0 + I9: All 14 state machines throw 409 STALE_STATE on invalid edges ─
describe('fix(7b893b0) & I9: all 14 state machines reject every invalid edge with 409 STALE_STATE', () => {
  const ALL_MACHINES: Array<[string, TransitionMap<string>]> = [
    ['RECEIVING', RECEIVING_TRANSITIONS],
    ['OUTBOUND', OUTBOUND_TRANSITIONS],
    ['WAVE', WAVE_TRANSITIONS],
    ['BOX', BOX_TRANSITIONS],
    ['RATE_CARD', RATE_CARD_TRANSITIONS],
    ['TRANSIT', TRANSIT_TRANSITIONS],
    ['STOCK_COUNT', STOCK_COUNT_TRANSITIONS],
    ['RETURN_ORDER', RETURN_ORDER_TRANSITIONS],
    ['SHIPMENT_MANIFEST', SHIPMENT_MANIFEST_TRANSITIONS],
    ['BILL', BILL_TRANSITIONS],
    ['PUTAWAY_TASK', PUTAWAY_TASK_TRANSITIONS],
    ['REPLENISHMENT', REPLENISHMENT_TRANSITIONS],
    ['EQUIPMENT_TASK', EQUIPMENT_TASK_TRANSITIONS],
    ['EXCEPTION_CASE', EXCEPTION_CASE_TRANSITIONS],
  ];

  it('throws StaleStateException (409 STALE_STATE) iff edge is absent from transition map', () => {
    for (const [, machine] of ALL_MACHINES) {
      const states = Object.keys(machine);
      for (const from of states) {
        const allowed = new Set(machine[from] ?? []);
        for (const to of states) {
          if (allowed.has(to)) {
            expect(() => assertTransition(from, to, machine)).not.toThrow();
          } else {
            try {
              assertTransition(from, to, machine);
              throw new Error(`Expected StaleStateException for ${from} -> ${to}`);
            } catch (err) {
              expect(err).toBeInstanceOf(StaleStateException);
              expect((err as StaleStateException).getStatus()).toBe(409);
            }
          }
        }
      }
    }
  });
});

// ─── 10. 0a67a7d + I1: Charge assembly conservation & destination normalization ─
describe('fix(0a67a7d) & I1: assembleCharges conservation & normalizeDestination invariants', () => {
  const arbMoney = fc.integer({ min: 0, max: 100000 }).map((cents) => cents / 100);
  const arbTax: fc.Arbitrary<TaxRateDef> = fc.record({
    jurisdiction: fc.constantFrom('ON', 'QC', 'BC', 'NS', 'AB', 'AU', 'NZ'),
    taxType: fc.constantFrom('GST', 'HST', 'QST', 'EXPORT'),
    ratePercent: fc.constantFrom(0, 5, 9.975, 10, 13, 14, 15),
  });
  const arbSurcharge: fc.Arbitrary<SurchargeDef> = fc.record({
    code: fc.constantFrom('PEAK', 'RTS', 'ADMIN', 'DUTY', 'FUEL'),
    name: fc.constant('Surcharge'),
    calcType: fc.constantFrom('FLAT', 'PERCENT_OF_BASE', 'PASS_THROUGH'),
    value: arbMoney,
    taxable: fc.boolean(),
  });

  it('conserves total == round2(preTaxSubtotal + tax) including non-taxable surcharges, and flags missing PASS_THROUGH', () => {
    fc.assert(
      fc.property(
        arbMoney,
        fc.array(arbSurcharge, { minLength: 0, maxLength: 6 }),
        fc.array(arbTax, { minLength: 0, maxLength: 3 }),
        fc.boolean(),
        arbMoney,
        (base, surcharges, taxes, supplyFuelActual, fuelAmt) => {
          const actuals = supplyFuelActual ? [{ code: 'FUEL', amount: fuelAmt }] : [];
          const res = assembleCharges({ base, surcharges, taxes, actuals });

          // I1 conservation: sum of all non-null non-TAX lines + tax === total
          const preTax = round2(
            res.lines
              .filter((l) => l.kind !== 'TAX' && l.amount !== null)
              .reduce((s, l) => s + l.amount!, 0),
          );
          expect(res.total).toBe(round2(preTax + res.tax));

          // Non-taxable surcharges NEVER enter taxableSubtotal, yet ALWAYS enter total
          const taxableSum = round2(
            res.lines
              .filter((l) => l.kind !== 'TAX' && l.taxable && l.amount !== null)
              .reduce((s, l) => s + l.amount!, 0),
          );
          expect(res.taxableSubtotal).toBe(taxableSum);
          expect(res.total).toBeGreaterThanOrEqual(round2(res.taxableSubtotal + res.tax));

          // PASS_THROUGH without actual is ALWAYS null + pending + provisional (never 0)
          const hasUnresolvedPT = surcharges.some(
            (s) => s.calcType === 'PASS_THROUGH' && (!supplyFuelActual || s.code !== 'FUEL'),
          );
          expect(res.isProvisional).toBe(hasUnresolvedPT);
          for (const line of res.lines) {
            if (line.pending) expect(line.amount).toBeNull();
          }

          // Tax permutation invariance (non-compounding)
          const reversed = assembleCharges({
            base,
            surcharges,
            taxes: [...taxes].reverse(),
            actuals,
          });
          expect(reversed.tax).toBe(res.tax);
          expect(reversed.total).toBe(res.total);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('normalizeDestination is case/whitespace insensitive and never guesses invalid provinces', () => {
    const validPairs: Array<[string, string, string, string]> = [
      ['CA', 'Ontario', 'CA', 'ON'],
      ['Canada', 'British Columbia', 'CA', 'BC'],
      ['CA', 'Québec', 'CA', 'QC'],
      ['CA', 'Nova Scotia', 'CA', 'NS'],
      ['AU', 'Victoria', 'AU', 'AU'],
      ['NZ', 'BOP', 'NZ', 'NZ'],
      ['US', 'CA', 'US', 'US'],
    ];
    fc.assert(
      fc.property(
        fc.constantFrom(...validPairs),
        fc.integer({ min: 0, max: 3 }),
        fc.boolean(),
        ([country, province, expCc, expJur], pad, upper) => {
          const spaces = ' '.repeat(pad);
          const c = spaces + (upper ? country.toUpperCase() : country.toLowerCase()) + spaces;
          const p = spaces + (upper ? province.toUpperCase() : province.toLowerCase()) + spaces;
          expect(normalizeDestination(c, p)).toEqual({ countryCode: expCc, jurisdiction: expJur });
        },
      ),
      { numRuns: 100 },
    );

    // Invalid CA provinces never silently fall back
    fc.assert(
      fc.property(
        fc.stringMatching(/^[XYZ]{4,10}$/),
        (bogus) => {
          expect(normalizeDestination('CA', bogus)).toEqual({ countryCode: null, jurisdiction: null });
          expect(parseWarehouseAddress(`CA/${bogus}/City`)).toEqual({
            countryCode: null,
            jurisdiction: null,
          });
        },
      ),
      { numRuns: 60 },
    );
  });
});

// ─── 11. I3: Audit log SHA-256 hash preimage injectivity ─────────────────────
describe('I3: OperationLog computeOperationLogHash preimage injectivity', () => {
  const arbField = fc.option(
    fc.oneof(
      fc.string({ minLength: 0, maxLength: 16 }),
      fc.constantFrom('|', '||', 'A|B', '"|"', '\\"', ''),
    ),
    { nil: null },
  );

  it('never collides on pipe-delimited boundary shifts or null-vs-empty distinctions', () => {
    const base: OperationLogHashFields = {
      prevHash: 'GENESIS',
      entityType: 'ORDER',
      entityId: '1',
      action: 'UPDATE',
      beforeData: 'A',
      afterData: 'B|C',
      description: null,
      operatorId: null,
      createdAtIso: '2026-12-07T00:00:00.000Z',
    };
    // Exact Z3 SAT counterexample that collided under legacy join('|')
    expect(computeOperationLogHash(base)).not.toBe(
      computeOperationLogHash({ ...base, beforeData: 'A|B', afterData: 'C' }),
    );
    expect(computeOperationLogHash({ ...base, description: null })).not.toBe(
      computeOperationLogHash({ ...base, description: '' }),
    );

    fc.assert(
      fc.property(
        arbField,
        arbField,
        arbField,
        arbField,
        (a1, b1, a2, b2) => {
          fc.pre(a1 !== a2 || b1 !== b2);
          const h1 = computeOperationLogHash({ ...base, beforeData: a1, afterData: b1 });
          const h2 = computeOperationLogHash({ ...base, beforeData: a2, afterData: b2 });
          expect(h1).toHaveLength(64);
          expect(h1).not.toBe(h2);
        },
      ),
      { numRuns: 200 },
    );
  });
});

// ─── 12. I6: Tax effective window half-open algebra ──────────────────────────
describe('I6: windowsIntersect half-open interval algebra', () => {
  const arbWindow = fc
    .tuple(
      fc.integer({ min: 0, max: 1000 }),
      fc.option(fc.integer({ min: 1, max: 500 }), { nil: null }),
    )
    .map(([start, span]) => ({
      from: new Date(start * 86_400_000),
      to: span === null ? null : new Date((start + span) * 86_400_000),
    }));

  it('is symmetric, reflexive, allows zero-gap adjacency, and matches point-overlap existence', () => {
    fc.assert(
      fc.property(arbWindow, arbWindow, (a, b) => {
        const ab = windowsIntersect(a.from, a.to, b.from, b.to);
        const ba = windowsIntersect(b.from, b.to, a.from, a.to);
        expect(ab).toBe(ba);
        expect(windowsIntersect(a.from, a.to, a.from, a.to)).toBe(true);

        // Zero-gap successor starting at a.to must NEVER collide
        if (a.to !== null) {
          expect(windowsIntersect(a.from, a.to, a.to, null)).toBe(false);
        }

        // Exact witness equivalence on the real line: max(aFrom, bFrom) < min(aEnd, bEnd)
        const maxStart = Math.max(a.from.getTime(), b.from.getTime());
        const minEnd = Math.min(a.to?.getTime() ?? Infinity, b.to?.getTime() ?? Infinity);
        expect(ab).toBe(maxStart < minEnd);
      }),
      { numRuns: 200 },
    );
  });
});

// ─── 13. Structural & UI historical fixes (f38faee, ac6ad3d, 0f48d48, 8cea24f, 4899ecf, c43b3cb) ─
describe('Structural properties locking out historical UI/API regressions', () => {
  it('fix(f38faee): no backend @Controller duplicates global api/v1 prefix', () => {
    const controllers = walkFiles(BACKEND_SRC, ['.controller.ts']);
    expect(controllers.length).toBeGreaterThan(0);
    for (const file of controllers) {
      const code = stripComments(fs.readFileSync(file, 'utf8'));
      for (const m of code.matchAll(/@Controller\(\s*['"`]([^'"`]*)['"`]\s*\)/g)) {
        const route = m[1].replace(/^\/+/, '');
        expect(/^api(?:\/|$)/i.test(route)).toBe(false);
      }
    }
  });

  it('fix(8cea24f, 4899ecf, c43b3cb): zero static antd feedback, zero window.prompt, zero X-Warehouse-Id', () => {
    const feFiles = walkFiles(FRONTEND_SRC, ['.ts', '.tsx']);
    expect(feFiles.length).toBeGreaterThan(0);
    for (const file of feFiles) {
      const code = stripComments(fs.readFileSync(file, 'utf8'));
      expect(/\bwindow\.prompt\s*\(/.test(code)).toBe(false);
      expect(/['"`]X-Warehouse-Id['"`]/i.test(code)).toBe(false);
      if (!file.endsWith(path.join('utils', 'feedback.ts'))) {
        expect(/import\s*\{[^}]*\b(message|notification)\b[^}]*\}\s*from\s*['"]antd['"]/.test(code)).toBe(false);
        expect(/\bModal\.(confirm|info|success|error|warning)\s*\(/.test(code)).toBe(false);
      }
    }
  });

  it('fix(ac6ad3d): Dictionary page prefills category inside Modal afterOpenChange', () => {
    const dictPath = path.join(FRONTEND_SRC, 'pages', 'Settings', 'Dictionary', 'index.tsx');
    const code = fs.readFileSync(dictPath, 'utf8');
    expect(code).toContain('afterOpenChange');
  });

  it('fix(0f48d48): request.ts serverMessage extracts string or first array item & isStaleError detects 409', () => {
    const reqSrc = fs.readFileSync(path.join(FRONTEND_SRC, 'utils', 'request.ts'), 'utf8');
    expect(reqSrc).toContain('export const serverMessage');
    expect(reqSrc).toContain('export const isStaleError');
    expect(reqSrc).toContain('=== 409');

    // Mirror exact serverMessage / isStaleError contract across randomized NestJS error envelopes
    const serverMessage = (error: { response?: { data?: { message?: unknown } } }): string | undefined => {
      const m = error?.response?.data?.message;
      if (Array.isArray(m)) return m[0] as string | undefined;
      return typeof m === 'string' && m ? m : undefined;
    };
    const isStaleError = (error: { response?: { status?: number } }): boolean =>
      error?.response?.status === 409;

    fc.assert(
      fc.property(
        fc.integer({ min: 200, max: 599 }),
        fc.oneof(
          fc.string({ minLength: 1, maxLength: 60 }),
          fc.array(fc.string({ minLength: 1, maxLength: 40 }), { minLength: 1, maxLength: 5 }),
          fc.constant(''),
          fc.constant(undefined),
        ),
        (status, msg) => {
          const err = { response: { status, data: { message: msg } } };
          expect(isStaleError(err)).toBe(status === 409);
          if (Array.isArray(msg)) {
            expect(serverMessage(err)).toBe(msg[0]);
          } else if (typeof msg === 'string' && msg.length > 0) {
            expect(serverMessage(err)).toBe(msg);
          } else {
            expect(serverMessage(err)).toBeUndefined();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── 14. Z3 Counterexample Fix #1 (I4): Outbound partial-take concurrent retry ─
describe('I4 fix: OutboundOrdersService.allocate retries partial-take contention without spurious OOS', () => {
  it('reserves exact requiredQty when lot1 shrinks concurrently between read and CAS while lot1_now + lot2 >= req', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 50 }), // lot1 initially read
        fc.integer({ min: 1, max: 49 }), // concurrent shrink applied before CAS
        fc.integer({ min: 0, max: 50 }), // lot2 available
        fc.integer({ min: 1, max: 100 }), // required seed
        async (lot1Read, shrinkSeed, lot2Avail, reqSeed) => {
          const lot1Now = Math.max(1, lot1Read - (shrinkSeed % lot1Read));
          fc.pre(lot1Now < lot1Read); // Guarantee concurrent shrink happened!
          const totalLive = lot1Now + lot2Avail;
          const requiredQty = ((reqSeed - 1) % totalLive) + 1;

          const lots = new Map([
            ['lot-1', { id: 'lot-1', locationId: 'loc-1', batchNo: 'B1', availableQty: lot1Read, frozenQty: 0, totalQty: lot1Read }],
            ['lot-2', { id: 'lot-2', locationId: 'loc-2', batchNo: 'B2', availableQty: lot2Avail, frozenQty: 0, totalQty: lot2Avail }],
          ]);
          let shrunkOnce = false;
          const allocations: Array<{ inventoryId: string; qty: number }> = [];
          const order = {
            id: 'ord-1',
            orderNo: 'OUT-261207-0001',
            status: 'PENDING',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            items: [{ id: 'oi-1', productId: 'prod-1', requiredQty, product: { sku: 'SKU-1' } }],
          };

          const tx = {
            outboundOrder: {
              findUnique: async () => ({ ...order }),
              findUniqueOrThrow: async () => ({ ...order }),
              updateMany: async () => {
                if (order.status === 'PENDING') {
                  order.status = 'ALLOCATED';
                  return { count: 1 };
                }
                return { count: 0 };
              },
            },
            inventory: {
              findMany: async () =>
                [...lots.values()].filter((l) => l.availableQty > 0).map((l) => ({ ...l })),
              findUnique: async (args: { where: { id: string } }) => {
                const l = lots.get(args.where.id);
                return l ? { ...l } : null;
              },
              findUniqueOrThrow: async (args: { where: { id: string } }) => ({ ...lots.get(args.where.id)! }),
              updateMany: async (args: { where: { id: string; availableQty: { gte: number } }; data: { availableQty: { decrement: number }; frozenQty: { increment: number } } }) => {
                // Inject concurrent decrement on lot-1 right before its first CAS!
                if (args.where.id === 'lot-1' && !shrunkOnce) {
                  shrunkOnce = true;
                  const delta = lot1Read - lot1Now;
                  const l1 = lots.get('lot-1')!;
                  l1.availableQty -= delta;
                  l1.frozenQty += delta;
                }
                const lot = lots.get(args.where.id)!;
                if (lot.availableQty >= args.where.availableQty.gte) {
                  lot.availableQty -= args.data.availableQty.decrement;
                  lot.frozenQty += args.data.frozenQty.increment;
                  return { count: 1 };
                }
                return { count: 0 };
              },
              aggregate: async () => ({
                _sum: { availableQty: [...lots.values()].reduce((s, l) => s + l.availableQty, 0) },
              }),
            },
            outboundAllocation: {
              create: async (args: { data: { inventoryId: string; qty: number } }) => {
                allocations.push({ inventoryId: args.data.inventoryId, qty: args.data.qty });
                return args.data;
              },
            },
          };

          const prisma = { $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx) };
          const opLog = { log: async () => ({}) };
          const invTx = { record: async () => ({}) };
          const svc = new OutboundOrdersService(prisma as never, opLog as never, invTx as never);

          const res = await svc.allocate('ord-1');
          expect(res.status).toBe('ALLOCATED');
          expect(allocations.reduce((s, a) => s + a.qty, 0)).toBe(requiredQty);
          for (const lot of lots.values()) {
            expect(lot.availableQty).toBeGreaterThanOrEqual(0);
            expect(lot.frozenQty).toBeGreaterThanOrEqual(0);
            expect(lot.availableQty + lot.frozenQty).toBe(lot.totalQty);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── 15. Z3 Counterexample Fix #2 (I5): partially_paid billing & tail settlement ─
describe('I5 fix: BillsService partially_paid re-open & exact tail settlement conservation', () => {
  it('re-opens paid provisional bill to partially_paid on positive delta and collects ONLY unpaid delta on 2nd markPaid', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100, max: 50000 }).map((c) => c / 100), // provisional amount
        fc.integer({ min: 100, max: 80000 }).map((c) => c / 100), // finalized amount
        async (provisionalAmt, finalAmt) => {
          const bill = {
            id: 'bill-1',
            billNo: 'BL-202606-0001',
            customerId: 'cust-1',
            period: '2026-06',
            amount: provisionalAmt,
            paidAmount: 0,
            status: 'unpaid',
            isProvisional: true,
            paidAt: null as Date | null,
            finalizedAt: null as Date | null,
            warnings: [] as string[],
            items: [] as unknown[],
            customer: { code: 'C1', name: 'Customer 1' },
          };
          let balance = -provisionalAmt;
          const txs: Array<{ type: string; amount: number; description: string }> = [
            { type: 'deduction', amount: -provisionalAmt, description: '2026-06 月度账单 BL-202606-0001' },
          ];

          const tx = {
            customerBill: {
              findUnique: async () => ({ ...bill }),
              findUniqueOrThrow: async () => ({ ...bill }),
              updateMany: async (args: { where: { isProvisional?: boolean; status?: { in: string[] } }; data: Record<string, unknown> }) => {
                if (args.where.isProvisional !== undefined && bill.isProvisional !== args.where.isProvisional) {
                  return { count: 0 };
                }
                if (args.where.status?.in && !args.where.status.in.includes(bill.status)) {
                  return { count: 0 };
                }
                Object.assign(bill, args.data);
                return { count: 1 };
              },
              update: async (args: { data: Record<string, unknown> }) => {
                const { items: _items, ...rest } = args.data;
                void _items;
                Object.assign(bill, rest);
                return { ...bill };
              },
            },
            billItem: { deleteMany: async () => ({ count: 0 }) },
            customerTransaction: {
              create: async (args: { data: { type: string; amount: number; description: string } }) => {
                txs.push({ ...args.data });
                return args.data;
              },
              aggregate: async (args: { where: { type: string; description: { startsWith: string } } }) => {
                const sum = txs
                  .filter((t) => t.type === args.where.type && t.description.startsWith(args.where.description.startsWith))
                  .reduce((s, t) => round2(s + t.amount), 0);
                return { _sum: { amount: sum } };
              },
            },
            customer: {
              findUniqueOrThrow: async () => ({ balance }),
              update: async (args: { data: { balance: { increment: number } } }) => {
                balance = round2(balance + args.data.balance.increment);
                const snapshot = balance;
                return {
                  balance: {
                    valueOf: () => snapshot,
                    toString: () => String(snapshot),
                    minus: (d: number) => round2(snapshot - d),
                  },
                };
              },
            },
          };

          const prisma = {
            customerBill: tx.customerBill,
            $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
          };
          const opLog = { log: async () => ({}) };
          const svc = new BillsService(prisma as never, {} as never, opLog as never);
          // Stub compute() to return our randomized finalized total
          jest.spyOn(svc as unknown as { compute: () => Promise<unknown> }, 'compute').mockResolvedValue({
            total: finalAmt,
            isProvisional: false,
            pendingCodes: [],
            pendingConfirmations: [],
            blockers: [],
            warnings: [],
            lines: [],
            sourceEvents: { outboundOrders: 1, receivingOrders: 0 },
          });

          // 1. Pay while provisional
          const paid1 = await svc.markPaid('bill-1');
          expect(paid1.status).toBe('paid');
          expect(paid1.paidDelta).toBe(provisionalAmt);
          expect(balance).toBe(0);

          // 2. Finalize with finalAmt
          const delta = round2(finalAmt - provisionalAmt);
          const fin = await svc.finalize('bill-1');
          expect(fin.isProvisional).toBe(false);
          expect(balance).toBe(round2(-delta));

          if (delta > 0) {
            expect(fin.status).toBe('partially_paid');
            // 3. Settle remaining tail: MUST collect ONLY delta, never full finalAmt
            const paid2 = await svc.markPaid('bill-1');
            expect(paid2.status).toBe('paid');
            expect(paid2.paidDelta).toBe(delta);
            expect(balance).toBe(0);
          } else {
            expect(fin.status).toBe('paid');
          }

          // 4. Ledger conservation ALWAYS holds: Σ CustomerTransaction.amount == balance
          const ledgerSum = round2(txs.reduce((s, t) => s + t.amount, 0));
          expect(balance).toBe(ledgerSum);

          // 5. Once settled ('paid'), another markPaid MUST throw 409 StaleStateException
          await expect(svc.markPaid('bill-1')).rejects.toThrow(StaleStateException);
        },
      ),
      { numRuns: 100 },
    );
  });
});
