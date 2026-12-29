import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor, Optional } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { redactLogPayload, redactString, sanitizePathForLog, sanitizeRequestId } from '../log-sanitizer';
import { ObservabilityService } from '../observability.service';
import { resolveWorkerMode } from '../worker-mode';

/**
 * PRD-408: Structured JSON request logging + X-Request-Id trace propagation + latency SLO observer.
 *
 * Security & privacy boundary:
 * - Sanitizes inbound `X-Request-Id` to prevent log injection.
 * - Strictly redacts/omits Authorization, Cookie, API keys, secrets, query strings, request bodies,
 *   and customer PII (emails, phones, addresses).
 * - Feeds bounded-cardinality Prometheus metrics in ObservabilityService.
 */
@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  constructor(@Optional() private readonly observability?: ObservabilityService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();

    const requestId = sanitizeRequestId(req.headers?.['x-request-id']);
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const start = process.hrtime.bigint();
    const slowMs = Number(process.env.SLOW_REQUEST_MS ?? 500) || 500;
    const logAll = process.env.STRUCTURED_HTTP_LOGS === 'true';

    const emit = (status: number, errName?: string) => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      const slow = durationMs >= slowMs;
      const safePath = sanitizePathForLog(req.originalUrl ?? req.url);

      this.observability?.recordHttpRequest({
        method: String(req.method ?? 'GET'),
        path: safePath,
        status,
        durationMs,
        slow,
      });

      if (!logAll && !slow && status < 500) return;

      const entry = redactLogPayload({
        level: status >= 500 ? 'error' : slow ? 'warn' : 'info',
        ts: new Date().toISOString(),
        requestId,
        workerMode: resolveWorkerMode(),
        method: String(req.method ?? 'GET').toUpperCase(),
        path: safePath,
        status,
        durationMs: Math.round(durationMs * 100) / 100,
        slow,
        actorId: req.user?.sub ?? null,
        role: req.user?.role ?? null,
        warehouseId: req.user?.warehouseId ?? null,
        ...(errName ? { errName: redactString(String(errName)).slice(0, 80) } : {}),
      });
      const line = JSON.stringify(entry);
      if (status >= 500) this.logger.error(line);
      else if (slow) this.logger.warn(line);
      else this.logger.log(line);
    };

    return next.handle().pipe(
      tap({
        next: () => emit(res.statusCode ?? 200),
        error: (err: any) => emit(err?.getStatus?.() ?? err?.status ?? 500, err?.name),
      }),
    );
  }
}
