import { forwardRef, Module, OnModuleInit } from '@nestjs/common';
import { ReportsModule } from '../reports/reports.module';
import { EvidenceModule } from '../evidence/evidence.module';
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
import { BillExportHandler } from './handlers/bill.handler';
import { AccountFlowExportHandler } from './handlers/account-flow.handler';
import { PaymentReceiptsExportHandler } from './handlers/payment-receipts.handler';
import { OrderLabelBatchExportHandler } from './handlers/order-label-batch.handler';

@Module({
  imports: [forwardRef(() => ReportsModule), EvidenceModule],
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
    BillExportHandler,
    AccountFlowExportHandler,
    PaymentReceiptsExportHandler,
    OrderLabelBatchExportHandler,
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
    private readonly billHandler: BillExportHandler,
    private readonly accountFlowHandler: AccountFlowExportHandler,
    private readonly paymentReceiptsHandler: PaymentReceiptsExportHandler,
    private readonly orderLabelBatchHandler: OrderLabelBatchExportHandler,
  ) {}

  onModuleInit(): void {
    this.worker.registerHandler(this.outboundOrderHandler);
    this.worker.registerHandler(this.inventoryStockHandler);
    this.worker.registerHandler(this.inventoryFlowHandler);
    this.worker.registerHandler(this.stockCountHandler);
    this.worker.registerHandler(this.outboundExceptionHandler);
    this.worker.registerHandler(this.reportHandler);
    this.worker.registerHandler(this.billHandler);
    this.worker.registerHandler(this.accountFlowHandler);
    this.worker.registerHandler(this.paymentReceiptsHandler);
    this.worker.registerHandler(this.orderLabelBatchHandler);
  }
}
