import { Module } from '@nestjs/common';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { IdempotencyInterceptor } from './idempotency.interceptor';

@Module({
  controllers: [IntegrationsController],
  providers: [IntegrationsService, IdempotencyInterceptor],
  exports: [IntegrationsService, IdempotencyInterceptor],
})
export class IntegrationsModule {}
