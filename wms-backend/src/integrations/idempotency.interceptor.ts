import { createHash } from 'node:crypto';
import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, concatMap, from, of, switchMap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * P2-02: Global `Idempotency-Key` interceptor for write endpoints (POST/PUT/PATCH).
 * - No-op when `Idempotency-Key` header is absent (100% backward compatible).
 * - Scopes keys by (idempotencyKey, actorScope, method, path).
 * - Rejects payload reuse with 409 Conflict if request body SHA-256 differs.
 * - Replays stored response with `X-Idempotent-Replay: true` on exact retry.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();

    if (!MUTATING_METHODS.has(req.method)) return next.handle();
    const rawKey = req.headers?.['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!idempotencyKey) return next.handle();

    const actorScope = String(req.user?.sub ?? 'anonymous');
    const method = String(req.method);
    const path = String((req.originalUrl ?? req.url ?? '').split('?')[0]);
    const requestHash = createHash('sha256')
      .update(JSON.stringify(req.body ?? null))
      .digest('hex');

    return from(
      this.prisma.idempotencyRecord.findUnique({
        where: {
          idempotencyKey_actorScope_method_path: {
            idempotencyKey,
            actorScope,
            method,
            path,
          },
        },
      }),
    ).pipe(
      switchMap((existing) => {
        if (existing && existing.expiresAt > new Date()) {
          if (existing.requestHash !== requestHash) {
            throw new ConflictException('相同的 Idempotency-Key 不能用于不同的请求体');
          }
          res.setHeader('X-Idempotent-Replay', 'true');
          res.status(existing.statusCode);
          try {
            return of(JSON.parse(existing.responseBody));
          } catch {
            return of(existing.responseBody);
          }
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
                    idempotencyKey_actorScope_method_path: {
                      idempotencyKey,
                      actorScope,
                      method,
                      path,
                    },
                  },
                  update: { requestHash, statusCode, responseBody, expiresAt },
                  create: {
                    idempotencyKey,
                    actorScope,
                    method,
                    path,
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
        );
      }),
    );
  }
}
