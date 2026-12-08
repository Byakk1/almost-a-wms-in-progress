import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';

// E2E verification of who may reach what, and how soon a change to a user applies.
//
// Two gaps this suite closes:
//   · A CUSTOMER account could list and open every customer's bills and quote
//     any lane. A user row carries no link to a customer, so nothing could limit
//     such an account to its own data; until that link exists the role is
//     admitted to no business route.
//   · An access token lives for 7 days and is signed with the role, warehouse
//     and e-mail the user had at login. The guard re-read only `isActive`, so a
//     demoted or reassigned user kept the old authority until the token expired.
//
// Everything is driven through the real routes: the whole app is assembled
// in-process (no port is opened) and throwaway users log in with real passwords.
// A user is then changed the way the admin screen changes one (UsersService),
// and the SAME token is used again — nobody here logs in twice.
//
// ── Headline assertions ──────────────────────────────────────────────
//   A  a CUSTOMER account can log in, and is refused the bill list, a bill and
//      the fee quote; staff roles still get them.
//   B  a role change applies to the next request of a token issued before it:
//      demotion and promotion, on a read route and on a write route.
//   C  a warehouse admin's staff list follows a warehouse reassignment.
//   D  audit rows carry the user's current e-mail, not the one in the token.
//   E  deactivation and deletion still end a session at once, and reactivation
//      revives the same token.
//   F  no controller admits the CUSTOMER role.

const TAG = 'ACCESS-E2E';
const WH_A = `WH-${TAG}-A`;
const WH_B = `WH-${TAG}-B`;
const DOMAIN = 'access-e2e.invalid';
const ADMIN = { sub: 'e2e-access-setup', role: 'SUPER_ADMIN' };

type Session = { id: string; email: string; token: string };

async function wipe(prisma: PrismaService) {
  const ids = async (rows: Promise<Array<{ id: string }>>) => (await rows).map((r) => r.id);
  const userIds = await ids(prisma.user.findMany({ where: { email: { endsWith: `@${DOMAIN}` } }, select: { id: true } }));
  const caseIds = await ids(prisma.exceptionCase.findMany({ where: { createdBy: { endsWith: `@${DOMAIN}` } }, select: { id: true } }));

  // Audit rows have no foreign keys, so nothing else would remove them.
  await prisma.operationLog.deleteMany({
    where: { OR: [{ entityId: { in: [...userIds, ...caseIds] } }, { operatorId: { in: userIds } }] },
  });
  await prisma.exceptionCase.deleteMany({ where: { id: { in: caseIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.warehouse.deleteMany({ where: { code: { in: [WH_A, WH_B] } } });
}

async function run(prisma: PrismaService) {
  const whA = await prisma.warehouse.create({ data: { code: WH_A, name: 'Access E2E Warehouse A' } });
  const whB = await prisma.warehouse.create({ data: { code: WH_B, name: 'Access E2E Warehouse B' } });

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  // Same options as main.ts.
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: false }));
  await app.init();
  const http = request(app.getHttpServer());

  const checks: Array<[string, boolean]> = [];
  const push = (n: string, ok: boolean) => checks.push([n, ok]);

  const users = app.get(UsersService);
  const create = async (local: string, role: string, warehouseId?: string) => {
    const email = `${local}@${DOMAIN}`;
    const made = await users.create({ email, name: `Access E2E ${local}`, role: role as any, warehouseId }, ADMIN);
    return { id: made.user.id, email, password: made.tempPassword };
  };
  const signIn = async (local: string, role: string, warehouseId?: string): Promise<Session> => {
    const made = await create(local, role, warehouseId);
    const login = await http.post('/api/v1/auth/login').send({ email: made.email, password: made.password });
    return { id: made.id, email: made.email, token: login.body?.data?.accessToken ?? '' };
  };
  const call = (who: Session, method: 'get' | 'post', route: string, body?: any) => {
    const req = http[method](`/api/v1${route}`).set('Authorization', `Bearer ${who.token}`);
    return body === undefined ? req : req.send(body);
  };
  const status = async (who: Session, method: 'get' | 'post', route: string, body?: any) =>
    (await call(who, method, route, body)).status;

  const customer = await signIn('customer', 'CUSTOMER');
  const finance = await signIn('finance', 'FINANCE');
  const service = await signIn('service', 'CUSTOMER_SERVICE');
  const operator = await signIn('operator', 'OPERATOR', whA.id);
  const lead = await signIn('lead', 'WAREHOUSE_ADMIN', whA.id);
  const junior = await signIn('junior', 'OPERATOR', whA.id);
  const leaver = await signIn('leaver', 'OPERATOR');
  const staffA = await create('staff-a', 'OPERATOR', whA.id);
  const staffB = await create('staff-b', 'OPERATOR', whB.id);
  push('setup: all seven users can log in',
    [customer, finance, service, operator, lead, junior, leaver].every((u) => u.token.length > 0));

  // ─── A. A CUSTOMER account ───────────────────────────────────────────
  const QUOTE = { actualWeightKg: 1 };
  const me = await call(customer, 'get', '/auth/me');
  push('A: a CUSTOMER account can log in and is told who it is', me.status === 200 && me.body?.data?.role === 'CUSTOMER');
  push('A: CUSTOMER is refused the bill list (403)', (await status(customer, 'get', '/bills')) === 403);
  push('A: CUSTOMER is refused a bill by id (403)', (await status(customer, 'get', `/bills/${TAG}`)) === 403);
  push('A: CUSTOMER is refused the fee quote (403)', (await status(customer, 'post', '/fee/calculate', QUOTE)) === 403);
  push('A: finance and customer service still read the bill list (200)',
    (await status(finance, 'get', '/bills?pageSize=1')) === 200 && (await status(service, 'get', '/bills?pageSize=1')) === 200);
  push('A: staff still get a fee quote (201)', (await status(operator, 'post', '/fee/calculate', QUOTE)) === 201);

  // ─── B. The role follows the user row ────────────────────────────────
  // `lead` logged in once, as a warehouse admin. Every request below reuses that
  // token. The write route is admin-only and is aimed at a receipt that does not
  // exist: 404 means the request reached the handler, 403 that it was refused first.
  const ADMIN_WRITE = `/receiving-orders/${TAG}-missing/close-exception`;
  push('B: as warehouse admin — staff list 200, admin-only write reaches its handler (404)',
    (await status(lead, 'get', '/users')) === 200 && (await status(lead, 'post', ADMIN_WRITE)) === 404);

  await users.update(lead.id, { role: 'OPERATOR' }, ADMIN);
  push('B: demoted to operator — the same token is refused the staff list (403)', (await status(lead, 'get', '/users')) === 403);
  push('B: …and the admin-only write (403)', (await status(lead, 'post', ADMIN_WRITE)) === 403);
  push('B: …while what an operator may read still works (200)', (await status(lead, 'get', '/putaway-tasks?pageSize=1')) === 200);

  await users.update(lead.id, { role: 'CUSTOMER_SERVICE' }, ADMIN);
  push('B: moved to customer service — putaway tasks are now refused (403)', (await status(lead, 'get', '/putaway-tasks?pageSize=1')) === 403);
  push('B: …and customers, closed to an operator, are now readable (200)', (await status(lead, 'get', '/customers?pageSize=1')) === 200);

  push('B: an operator is refused the staff list (403)', (await status(junior, 'get', '/users')) === 403);
  await users.update(junior.id, { role: 'WAREHOUSE_ADMIN' }, ADMIN);
  push('B: promoted to warehouse admin — the same token now reads it (200)', (await status(junior, 'get', '/users')) === 200);

  // ─── C. The warehouse follows the user row ───────────────────────────
  await users.update(lead.id, { role: 'WAREHOUSE_ADMIN' }, ADMIN);
  const staffSeen = async () => {
    const res = await call(lead, 'get', '/users?pageSize=100');
    const emails: string[] = (res.body?.data ?? []).map((u: { email: string }) => u.email);
    return { status: res.status, a: emails.includes(staffA.email), b: emails.includes(staffB.email) };
  };
  let seen = await staffSeen();
  push('C: a warehouse admin of A lists the staff of A and not of B', seen.a && !seen.b);
  await users.update(lead.id, { warehouseId: whB.id }, ADMIN);
  seen = await staffSeen();
  push('C: reassigned to B — the same token lists the staff of B and not of A', seen.b && !seen.a);
  await users.update(lead.id, { warehouseId: null }, ADMIN);
  seen = await staffSeen();
  push('C: assigned to no warehouse — it lists neither', seen.status === 200 && !seen.a && !seen.b);

  // ─── D. The e-mail on audit rows follows the user row ────────────────
  const renamed = `operator-renamed@${DOMAIN}`;
  await users.update(operator.id, { email: renamed }, ADMIN);
  const opened = await call(operator, 'post', '/exceptions', {
    entityType: 'INVENTORY', entityId: TAG, type: 'OTHER', title: 'Access E2E case',
  });
  const caseRow = await prisma.operationLog.findFirst({
    where: { entityType: 'EXCEPTION_CASE', entityId: opened.body?.data?.id ?? '', action: 'CREATE' },
  });
  push('D: after an e-mail change, a case opened with the old token names the new e-mail',
    opened.status === 201 && opened.body?.data?.createdBy === renamed);
  push('D: …and so does its audit row, under the same user id',
    caseRow?.operatorId === operator.id && caseRow?.operatorName === renamed);

  // ─── E. Ending a session ─────────────────────────────────────────────
  await users.deactivate(finance.id, ADMIN);
  push('E: a deactivated user is refused on the next request (401)', (await status(finance, 'get', '/bills?pageSize=1')) === 401);
  await users.reactivate(finance.id, ADMIN);
  push('E: reactivated — the same token works again (200)', (await status(finance, 'get', '/bills?pageSize=1')) === 200);
  // Its audit rows go first: wipe() finds them through the user row.
  await prisma.operationLog.deleteMany({ where: { entityType: 'USER', entityId: leaver.id } });
  await prisma.user.delete({ where: { id: leaver.id } });
  push('E: a deleted user is refused (401)', (await status(leaver, 'get', '/auth/me')) === 401);
  push('E: no token → 401, and a string that is not a token → 401',
    (await http.get('/api/v1/users')).status === 401
    && (await http.get('/api/v1/users').set('Authorization', 'Bearer not-a-token')).status === 401);

  // ─── F. One rule for the whole API ───────────────────────────────────
  // Until a user row is linked to a customer, admitting CUSTOMER to a route means
  // admitting it to every customer's data. When that link exists, replace this
  // check with ownership tests for the routes that open up.
  const admitting: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.controller.ts') && /@Roles\([^)]*'CUSTOMER'/.test(fs.readFileSync(full, 'utf8'))) {
        admitting.push(entry.name);
      }
    }
  };
  walk(path.join(__dirname, '..', 'src'));
  push(`F: no controller admits the CUSTOMER role${admitting.length ? ` (found in: ${admitting.join(', ')})` : ''}`,
    admitting.length === 0);

  await app.close();
  return checks;
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  await wipe(prisma);

  let checks: Array<[string, boolean]>;
  try {
    checks = await run(prisma);
  } finally {
    // Also after a crash: these fixtures are accounts that can log in.
    await wipe(prisma);
    await prisma.$disconnect();
  }

  let allOk = true;
  for (const [name, passed] of checks) {
    console.log(`CROSS-CHECK ${name} -> ${passed ? 'PASS' : 'FAIL'}`);
    if (!passed) allOk = false;
  }
  console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(allOk ? 0 : 1);
}

main().catch(async (e) => {
  console.error('VERIFY ERROR:', e?.message ?? e);
  process.exit(1);
});
