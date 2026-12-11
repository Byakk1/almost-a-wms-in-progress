import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { FeeModule } from '../fee/fee.module';
import { FinanceTemplatesService } from './finance-templates.service';
import { ReceivablesService } from './receivables.service';
import { FinanceOpsController } from './finance-ops.controller';

@Module({
  imports: [PrismaModule, FeeModule],
  controllers: [FinanceOpsController],
  providers: [FinanceTemplatesService, ReceivablesService],
  exports: [FinanceTemplatesService, ReceivablesService],
})
export class FinanceOpsModule {}
