import { randomUUID } from 'node:crypto';
import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';

/**
 * P2-08: Structured JSON request logging + latency SLO observer.
 * Attaches X-Request-Id and logs slow requests (>= SLOW_REQUEST_MS, default 1000ms)
 * or all HTTP requests when STRUCTURED_HTTP_LOGS=true. Never logs headers/bodies/secrets.
 */
@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();

    const incomingId = typeof req.headers?.['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
    const requestId = incomingId || randomUUID();
    res.setHeader('X-Request-Id', requestId);

    const start = process.hrtime.bigint();
    const slowMs = Number(process.env.SLOW_REQUEST_MS ?? 1000) || 1000;
    const logAll = process.env.STRUCTURED_HTTP_LOGS === 'true';

    const emit = (status: number, errName?: string) => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      const slow = durationMs >= slowMs;
      if (!logAll && !slow && status < 500) return;

      const entry = {
        level: status >= 500 ? 'error' : slow ? 'warn' : 'info',
        ts: new Date().toISOString(),
        requestId,
        method: req.method,
        path: req.originalUrl?.split('?')[0] ?? req.url,
        status,
        durationMs: Math.round(durationMs * 100) / 100,
        slow,
        actorId: req.user?.sub ?? null,
        role: req.user?.role ?? null,
        ...(errName ? { errName } : {}),
      };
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
