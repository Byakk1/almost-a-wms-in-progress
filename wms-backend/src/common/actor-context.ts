import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who is acting right now.
 *
 * The operation log and the inventory ledger are written from some sixty places.
 * Handing the caller to each of them by parameter is how most of them came to
 * record no operator at all: every new endpoint had to remember, and nothing
 * failed when one forgot. So the operator travels with the request instead:
 * ActorContextInterceptor opens a scope for each authenticated request, and the
 * two audit services read it when the caller names nobody.
 *
 * Outside a request (scripts, jobs, direct service calls) there is no scope and
 * currentActor() is undefined — those rows are written with no operator, never
 * with one left over from an earlier request.
 */
export interface RequestActor {
  sub: string;
  email?: string;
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
