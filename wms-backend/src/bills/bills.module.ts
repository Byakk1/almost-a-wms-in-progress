import { Module } from '@nestjs/common';
import { BillsController } from './bills.controller';
import { BillsService } from './bills.service';
import { BillsQuoteHelper } from './bills-quote.helper';
import { BillsChargeEngineService } from './bills-charge-engine.service';
import { PrismaModule } from '../prisma/prisma.module';
import { RateCardsModule } from '../rate-cards/rate-cards.module';

// OperationLogService comes from the global @Global() CommonModule.
@Module({
  imports: [PrismaModule, RateCardsModule],
  controllers: [BillsController],
  providers: [BillsService, BillsQuoteHelper, BillsChargeEngineService],
  exports: [BillsService],
})
export class BillsModule {}
