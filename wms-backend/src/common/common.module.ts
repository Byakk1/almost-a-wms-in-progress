import { Global, Module } from '@nestjs/common';
import { InventoryTransactionService } from './inventory-transaction.service';
import { OperationLogService } from './operation-log.service';
import { ExceptionCaseService } from './exception-case.service';
import { DictionaryService } from './dictionary.service';
import { SystemModulesService } from './system-modules.service';
import { ObservabilityService } from './observability.service';
import { AuditController } from './audit.controller';
import { ExceptionCaseController } from './exception-case.controller';
import { DictionaryController } from './dictionary.controller';
import { SystemModulesController } from './system-modules.controller';
import { MetricsController } from './metrics.controller';

@Global()
@Module({
  controllers: [
    AuditController,
    ExceptionCaseController,
    DictionaryController,
    SystemModulesController,
    MetricsController,
  ],
  providers: [
    InventoryTransactionService,
    OperationLogService,
    ExceptionCaseService,
    DictionaryService,
    SystemModulesService,
    ObservabilityService,
  ],
  exports: [
    InventoryTransactionService,
    OperationLogService,
    ExceptionCaseService,
    DictionaryService,
    SystemModulesService,
    ObservabilityService,
  ],
})
export class CommonModule {}
