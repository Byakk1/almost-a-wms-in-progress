import { Module } from '@nestjs/common';
import { FbaController } from './fba.controller';
import { FbaConfigService } from './fba-config.service';
import { FbaOrdersService } from './fba-orders.service';
import { FbaTransfersService } from './fba-transfers.service';

@Module({
  controllers: [FbaController],
  providers: [FbaConfigService, FbaOrdersService, FbaTransfersService],
  exports: [FbaConfigService, FbaOrdersService, FbaTransfersService],
})
export class FbaModule {}
