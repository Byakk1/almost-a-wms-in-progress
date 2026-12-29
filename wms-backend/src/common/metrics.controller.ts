import { Controller, Get, Header } from '@nestjs/common';
import { ok } from './api-response';
import { AllowMetricsToken } from './decorators/allow-metrics-token.decorator';
import { Roles } from './decorators/roles.decorator';
import { ObservabilityService } from './observability.service';

/**
 * PRD-408: Protected observability endpoints.
 *
 * Strictly requires EITHER:
 *  - Admin JWT / API Key (`SUPER_ADMIN` or `WAREHOUSE_ADMIN`), OR
 *  - Matching constant-time `METRICS_TOKEN` (`X-Metrics-Token` or `Authorization: Bearer <METRICS_TOKEN>`).
 *
 * Never exposed unauthenticated to the public internet.
 */
@Controller('metrics')
@AllowMetricsToken()
@Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
export class MetricsController {
  constructor(private readonly observability: ObservabilityService) {}

  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async prometheusMetrics(): Promise<string> {
    return this.observability.renderPrometheusText();
  }

  @Get('json')
  async structuredMetrics() {
    return ok(await this.observability.getMetricsSnapshot());
  }
}
