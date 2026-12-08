import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../integrations/integrations.module';
import { CarriersController } from './carriers.controller';
import { CarriersService } from './carriers.service';

@Module({
  imports: [IntegrationsModule],
  controllers: [CarriersController],
  providers: [CarriersService],
})
export class CarriersModule {}
