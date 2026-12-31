import { createHash } from 'node:crypto';
import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, catchError, concatMap, from, of, switchMap, throwError } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { isUniqueViolation } from '../common/doc-no';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const TTL_MS = 24 * 60 * 60 * 1000;
/** Short TTL for in-flight lock rows so a hard process crash never deadlocks a key permanently. */
const IN_FLIGHT_LOCK_TTL_MS = 60 * 1000;
const IN_FLIGHT_STATUS_CODE = 102;
const IN_FLIGHT_SENTINEL = '__IN_FLIGHT__';
const IN_FLIGHT_CONFLICT_CODE = 'IDEMPOTENCY_IN_FLIGHT';
const IN_FLIGHT_CONFLICT_MESSAGE = '相同 Idempotency-Key 的请求正在处理中，请稍后重试';
const IN_FLIGHT_RETRY_AFTER_SEC = '5';

interface MinimalHttpResponse {
  statusCode?: number;
  setHeader?: (name: string, value: string) => unknown;
  status?: (code: number) => unknown;
}

/**
 * P2-02 (hardened): Global `Idempotency-Key` interceptor for write endpoints (POST/PUT/PATCH).
 * - No-op when `Idempotency-Key` header is absent (100% backward compatible).
 * - Scopes keys by (idempotencyKey, actorScope, method, path).
 * - Atomically inserts an in-flight placeholder row (HTTP 102 / `__IN_FLIGHT__`) BEFORE
 *   invoking the handler, closing the concurrent timeout-retry double-write window (critical
 *   for offline PDA 2.0 FIFO outbox replay).
 * - Releases the in-flight lock on handler error so genuine transient failures remain retryable.
 * - Rejects payload reuse with 409 Conflict if request body SHA-256 differs.
 * - Replays stored response with `X-Idempotent-Replay: true` on exact retry.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  private isInFlight(record: { statusCode: number; responseBody: string }): boolean {
    return (
      record.statusCode === IN_FLIGHT_STATUS_CODE &&
      record.responseBody === IN_FLIGHT_SENTINEL
    );
  }

  private throwInFlightConflict(res: MinimalHttpResponse): never {
    res.setHeader?.('Retry-After', IN_FLIGHT_RETRY_AFTER_SEC);
    throw new ConflictException({
      message: IN_FLIGHT_CONFLICT_MESSAGE,
      code: IN_FLIGHT_CONFLICT_CODE,
    });
  }

  private replayOrReject(
    existing: { requestHash: string; statusCode: number; responseBody: string },
    requestHash: string,
    res: MinimalHttpResponse,
  ): Observable<unknown> {
    if (existing.requestHash !== requestHash) {
      throw new ConflictException('相同的 Idempotency-Key 不能用于不同的请求体');
    }
    if (this.isInFlight(existing)) {
      this.throwInFlightConflict(res);
    }
    res.setHeader?.('X-Idempotent-Replay', 'true');
    res.status?.(existing.statusCode);
    try {
      return of(JSON.parse(existing.responseBody));
    } catch {
      return of(existing.responseBody);
    }
  }

  private async acquireInFlightLock(
    key: {
      idempotencyKey: string;
      actorScope: string;
      method: string;
      path: string;
    },
    requestHash: string,
    res: MinimalHttpResponse,
  ): Promise<
    | { acquired: true }
    | { acquired: false; existing: { requestHash: string; statusCode: number; responseBody: string } }
  > {
    const delegate: any = this.prisma.idempotencyRecord;
    const now = new Date();
    const lockExpiresAt = new Date(now.getTime() + IN_FLIGHT_LOCK_TTL_MS);

    // Full atomic path (production Prisma client): insert placeholder row first.
    if (typeof delegate?.create === 'function') {
      try {
        await delegate.create({
          data: {
            ...key,
            requestHash,
            statusCode: IN_FLIGHT_STATUS_CODE,
            responseBody: IN_FLIGHT_SENTINEL,
            expiresAt: lockExpiresAt,
          },
        });
        return { acquired: true };
      } catch (err) {
        if (!isUniqueViolation(err)) {
          throw err;
        }
      }

      const existing = await delegate.findUnique({
        where: { idempotencyKey_actorScope_method_path: key },
      });

      if (!existing) {
        // Row was deleted concurrently right after our unique conflict — retry once.
        try {
          await delegate.create({
            data: {
              ...key,
              requestHash,
              statusCode: IN_FLIGHT_STATUS_CODE,
              responseBody: IN_FLIGHT_SENTINEL,
              expiresAt: lockExpiresAt,
            },
          });
          return { acquired: true };
        } catch {
          this.throwInFlightConflict(res);
        }
      }

      // Expired completed record OR stale crashed in-flight lock: atomically reclaim.
      if (existing.expiresAt <= now) {
        if (typeof delegate.updateMany === 'function') {
          const reclaimed = await delegate.updateMany({
            where: {
              ...key,
              expiresAt: { lte: now },
            },
            data: {
              requestHash,
              statusCode: IN_FLIGHT_STATUS_CODE,
              responseBody: IN_FLIGHT_SENTINEL,
              expiresAt: lockExpiresAt,
            },
          });
          if ((reclaimed?.count ?? 0) === 1) {
            return { acquired: true };
          }
          this.throwInFlightConflict(res);
        }
        return { acquired: true };
      }

      return { acquired: false, existing };
    }

    // Legacy mock fallback when unit-test stub only provides findUnique + upsert.
    const existing = await delegate.findUnique({
      where: { idempotencyKey_actorScope_method_path: key },
    });
    if (existing && existing.expiresAt > now) {
      return { acquired: false, existing };
    }
    return { acquired: true };
  }

  private async releaseInFlightLock(key: {
    idempotencyKey: string;
    actorScope: string;
    method: string;
    path: string;
  }): Promise<void> {
    const delegate: any = this.prisma.idempotencyRecord;
    if (typeof delegate?.deleteMany === 'function') {
      await delegate
        .deleteMany({
          where: {
            ...key,
            statusCode: IN_FLIGHT_STATUS_CODE,
            responseBody: IN_FLIGHT_SENTINEL,
          },
        })
        .catch(() => undefined);
    }
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse<MinimalHttpResponse>();

    if (!MUTATING_METHODS.has(req.method)) return next.handle();
    const rawKey = req.headers?.['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!idempotencyKey) return next.handle();

    const actorScope = String(req.user?.sub ?? 'anonymous');
    const method = String(req.method);
    const path = String((req.originalUrl ?? req.url ?? '').split('?')[0]);
    const compositeKey = { idempotencyKey, actorScope, method, path };
    const requestHash = createHash('sha256')
      .update(JSON.stringify(req.body ?? null))
      .digest('hex');

    return from(this.acquireInFlightLock(compositeKey, requestHash, res)).pipe(
      switchMap((lock) => {
        if (!lock.acquired) {
          return this.replayOrReject(lock.existing, requestHash, res);
        }

        return next.handle().pipe(
          concatMap((body) => {
            const statusCode = res.statusCode ?? 200;
            const responseBody = JSON.stringify(body ?? null);
            const expiresAt = new Date(Date.now() + TTL_MS);
            return from(
              this.prisma.idempotencyRecord
                .upsert({
                  where: {
                    idempotencyKey_actorScope_method_path: compositeKey,
                  },
                  update: { requestHash, statusCode, responseBody, expiresAt },
                  create: {
                    ...compositeKey,
                    requestHash,
                    statusCode,
                    responseBody,
                    expiresAt,
                  },
                })
                .catch(() => undefined)
                .then(() => body),
            );
          }),
          catchError((err) =>
            from(this.releaseInFlightLock(compositeKey)).pipe(
              switchMap(() => throwError(() => err)),
            ),
          ),
        );
      }),
    );
  }
}
