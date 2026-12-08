import { Module } from '@nestjs/common';
import { PortalController } from './portal.controller';
import { PortalService } from './portal.service';
import { CustomerPortalGuard } from './customer-portal.guard';

@Module({
  controllers: [PortalController],
  providers: [PortalService, CustomerPortalGuard],
})
export class PortalModule {}
