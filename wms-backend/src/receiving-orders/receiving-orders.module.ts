import { Module } from '@nestjs/common';
import { ReceivingOrdersController } from './receiving-orders.controller';
import { ReceivingOrdersService } from './receiving-orders.service';
import { SerialsModule } from '../serials/serials.module';

@Module({
  imports: [SerialsModule],
  controllers: [ReceivingOrdersController],
  providers: [ReceivingOrdersService],
  exports: [ReceivingOrdersService],
})
export class ReceivingOrdersModule {}
