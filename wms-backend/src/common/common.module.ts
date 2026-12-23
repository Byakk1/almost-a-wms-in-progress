import { Global, Module } from '@nestjs/common';
import { InventoryTransactionService } from './inventory-transaction.service';
import { OperationLogService } from './operation-log.service';
import { ExceptionCaseService } from './exception-case.service';
import { DictionaryService } from './dictionary.service';
import { SystemModulesService } from './system-modules.service';
import { AuditController } from './audit.controller';
import { ExceptionCaseController } from './exception-case.controller';
import { DictionaryController } from './dictionary.controller';
import { SystemModulesController } from './system-modules.controller';

@Global()
@Module({
  controllers: [AuditController, ExceptionCaseController, DictionaryController, SystemModulesController],
  providers: [
    InventoryTransactionService,
    OperationLogService,
    ExceptionCaseService,
    DictionaryService,
    SystemModulesService,
  ],
  exports: [
    InventoryTransactionService,
    OperationLogService,
    ExceptionCaseService,
    DictionaryService,
    SystemModulesService,
  ],
})
export class CommonModule {}
