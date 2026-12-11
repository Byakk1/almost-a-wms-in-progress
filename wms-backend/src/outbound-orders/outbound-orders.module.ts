import { Module } from '@nestjs/common';
import { OutboundOrdersController } from './outbound-orders.controller';
import { OutboundOrdersService } from './outbound-orders.service';
import { SerialsModule } from '../serials/serials.module';
import { WarehouseConfigModule } from '../warehouse-config/warehouse-config.module';
import { LogisticsModule } from '../logistics/logistics.module';

@Module({
  imports: [SerialsModule, WarehouseConfigModule, LogisticsModule],
  controllers: [OutboundOrdersController],
  providers: [OutboundOrdersService],
  exports: [OutboundOrdersService],
})
export class OutboundOrdersModule {}
