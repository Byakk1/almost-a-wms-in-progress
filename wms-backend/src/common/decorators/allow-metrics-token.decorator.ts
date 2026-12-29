import { SetMetadata } from '@nestjs/common';

export const ALLOW_METRICS_TOKEN_KEY = 'allowMetricsToken';

/**
 * PRD-408: Marks an observability endpoint (e.g. GET /api/v1/metrics) as accepting
 * a dedicated constant-time `METRICS_TOKEN` header (`X-Metrics-Token` or
 * `Authorization: Bearer <METRICS_TOKEN>`) IN ADDITION TO standard admin JWT / API Key
 * authentication. Never weakens auth when `METRICS_TOKEN` is unset.
 */
export const AllowMetricsToken = () => SetMetadata(ALLOW_METRICS_TOKEN_KEY, true);
