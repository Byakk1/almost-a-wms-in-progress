import { forwardRef, Module, OnModuleInit } from '@nestjs/common';
import { ReportsModule } from '../reports/reports.module';
import { ExportsController } from './exports.controller';
import { ExportsService } from './exports.service';
import { LocalDiskExportStorage } from './export-storage.service';
import { ExportWorkerService } from './export-worker.service';
import { OutboundOrderExportHandler } from './handlers/outbound-order.handler';
import { InventoryStockExportHandler } from './handlers/inventory-stock.handler';
import { InventoryFlowExportHandler } from './handlers/inventory-flow.handler';
import { StockCountExportHandler } from './handlers/stock-count.handler';
import { OutboundExceptionExportHandler } from './handlers/outbound-exception.handler';
import { ReportExportHandler } from './handlers/report.handler';

@Module({
  imports: [forwardRef(() => ReportsModule)],
  controllers: [ExportsController],
  providers: [
    LocalDiskExportStorage,
    ExportWorkerService,
    ExportsService,
    OutboundOrderExportHandler,
    InventoryStockExportHandler,
    InventoryFlowExportHandler,
    StockCountExportHandler,
    OutboundExceptionExportHandler,
    ReportExportHandler,
  ],
  exports: [ExportsService, ExportWorkerService, LocalDiskExportStorage],
})
export class ExportsModule implements OnModuleInit {
  constructor(
    private readonly worker: ExportWorkerService,
    private readonly outboundOrderHandler: OutboundOrderExportHandler,
    private readonly inventoryStockHandler: InventoryStockExportHandler,
    private readonly inventoryFlowHandler: InventoryFlowExportHandler,
    private readonly stockCountHandler: StockCountExportHandler,
    private readonly outboundExceptionHandler: OutboundExceptionExportHandler,
    private readonly reportHandler: ReportExportHandler,
  ) {}

  onModuleInit(): void {
    this.worker.registerHandler(this.outboundOrderHandler);
    this.worker.registerHandler(this.inventoryStockHandler);
    this.worker.registerHandler(this.inventoryFlowHandler);
    this.worker.registerHandler(this.stockCountHandler);
    this.worker.registerHandler(this.outboundExceptionHandler);
    this.worker.registerHandler(this.reportHandler);
  }
}
