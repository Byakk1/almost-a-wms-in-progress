import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who is acting right now.
 *
 * The operation log, inventory ledger, and M11 warehouse scoping all travel with
 * the request through AsyncLocalStorage: ActorContextInterceptor opens a scope for
 * each authenticated request from the verified JWT + live User row.
 *
 * Outside a request (scripts, cron jobs, direct service calls) there is no scope and
 * currentActor() is undefined — audit rows leave operator empty and queries remain
 * unscoped unless explicitly passed a filter.
 */
export interface RequestActor {
  sub: string;
  email?: string;
  role?: string;
  warehouseId?: string | null;
  customerId?: string | null;
  requestId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

const storage = new AsyncLocalStorage<RequestActor>();

/** Run `fn`, and everything it awaits, on behalf of `actor`. */
export function runAsActor<T>(actor: RequestActor, fn: () => T): T {
  return storage.run(actor, fn);
}

export function currentActor(): RequestActor | undefined {
  return storage.getStore();
}

/**
 * The operator columns for an audit or ledger row. An operator named by the
 * caller wins; the display name is only borrowed from the request when it
 * belongs to that same operator.
 */
export function resolveOperator(given: { operatorId?: string; operatorName?: string }) {
  const actor = currentActor();
  const operatorId = given.operatorId ?? actor?.sub;
  const operatorName =
    given.operatorName ?? (operatorId !== undefined && operatorId === actor?.sub ? actor.email : undefined);
  return { operatorId, operatorName };
}
