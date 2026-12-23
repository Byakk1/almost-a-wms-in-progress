import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { CommonModule } from './common/common.module';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { CustomersModule } from './customers/customers.module';
import { ProductsModule } from './products/products.module';
import { InventoryModule } from './inventory/inventory.module';
import { LocationsModule } from './locations/locations.module';
import { ReceivingOrdersModule } from './receiving-orders/receiving-orders.module';
import { PutawayTasksModule } from './putaway-tasks/putaway-tasks.module';
import { PutawayRulesModule } from './putaway-rules/putaway-rules.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { OutboundOrdersModule } from './outbound-orders/outbound-orders.module';
import { WavesModule } from './waves/waves.module';
import { WarehousesModule } from './warehouses/warehouses.module';
import { FeeModule } from './fee/fee.module';
import { BillsModule } from './bills/bills.module';
import { TransitOrdersModule } from './transit-orders/transit-orders.module';
import { BoxesModule } from './boxes/boxes.module';
import { RateCardsModule } from './rate-cards/rate-cards.module';
import { UsersModule } from './users/users.module';
import { TaxRatesModule } from './tax-rates/tax-rates.module';
import { SurchargesModule } from './surcharges/surcharges.module';
import { StorageModule } from './storage/storage.module';
import { StockCountsModule } from './stock-counts/stock-counts.module';
import { ReturnsModule } from './returns/returns.module';
import { ShipmentsModule } from './shipments/shipments.module';
import { ApiKeysModule } from './api-keys/api-keys.module';
import { PortalModule } from './portal/portal.module';
import { ReplenishmentModule } from './replenishment/replenishment.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { CarriersModule } from './carriers/carriers.module';
import { WcsModule } from './wcs/wcs.module';
import { DockAppointmentsModule } from './dock-appointments/dock-appointments.module';
import { MessagesModule } from './messages/messages.module';
import { InterceptsModule } from './intercepts/intercepts.module';
import { PrintingModule } from './printing/printing.module';
import { ExportsModule } from './exports/exports.module';
import { LogisticsModule } from './logistics/logistics.module';
import { WarehouseConfigModule } from './warehouse-config/warehouse-config.module';
import { SerialsModule } from './serials/serials.module';
import { MasterDataModule } from './master-data/master-data.module';
import { UnclaimedModule } from './unclaimed/unclaimed.module';
import { TransitOpsModule } from './transit-ops/transit-ops.module';
import { ReportsModule } from './reports/reports.module';
import { FbaModule } from './fba/fba.module';
import { FinanceOpsModule } from './finance-ops/finance-ops.module';
import { OrgSystemModule } from './org-system/org-system.module';
import { ErpConnectorsModule } from './erp-connectors/erp-connectors.module';
import { VasModule } from './vas/vas.module';
import { EvidenceModule } from './evidence/evidence.module';
import { JobsModule } from './jobs/jobs.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { PrincipalThrottlerGuard, PublicIpThrottlerGuard } from './common/guards/principal-throttler.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { ModuleEnabledGuard } from './common/guards/module-enabled.guard';
import { ActorContextInterceptor } from './common/interceptors/actor-context.interceptor';
import { RequestLoggingInterceptor } from './common/interceptors/request-logging.interceptor';
import { IdempotencyInterceptor } from './integrations/idempotency.interceptor';
import { jwtSecret } from './common/secrets';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60_000,
        limit: () => Number(process.env.PUBLIC_THROTTLE_LIMIT) || 100,
      },
      {
        name: 'nat_burst',
        ttl: 60_000,
        limit: () => Number(process.env.NAT_IP_BURST_THROTTLE_LIMIT) || 3000,
      },
      {
        name: 'principal',
        ttl: 60_000,
        limit: () => Number(process.env.PRINCIPAL_THROTTLE_LIMIT) || 600,
      },
    ]),
    CommonModule,
    // registerAsync (not register): the factory runs during DI bootstrap, after
    // ConfigModule has loaded .env — evaluating jwtSecret() at import time would
    // read process.env before the file is loaded.
    JwtModule.registerAsync({
      useFactory: () => ({ secret: jwtSecret() }),
    }),
    PrismaModule,
    AuthModule,
    CustomersModule,
    ProductsModule,
    InventoryModule,
    LocationsModule,
    ReceivingOrdersModule,
    PutawayTasksModule,
    PutawayRulesModule,
    DashboardModule,
    OutboundOrdersModule,
    WavesModule,
    WarehousesModule,
    FeeModule,
    BillsModule,
    TransitOrdersModule,
    BoxesModule,
    RateCardsModule,
    StorageModule,
    StockCountsModule,
    ReturnsModule,
    ShipmentsModule,
    ApiKeysModule,
    PortalModule,
    ReplenishmentModule,
    IntegrationsModule,
    CarriersModule,
    WcsModule,
    UsersModule,
    TaxRatesModule,
    SurchargesModule,
    DockAppointmentsModule,
    MessagesModule,
    InterceptsModule,
    PrintingModule,
    ExportsModule,
    LogisticsModule,
    WarehouseConfigModule,
    SerialsModule,
    MasterDataModule,
    UnclaimedModule,
    TransitOpsModule,
    ReportsModule,
    FbaModule,
    FinanceOpsModule,
    OrgSystemModule,
    ErpConnectorsModule,
    VasModule,
    EvidenceModule,
    JobsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: PublicIpThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PrincipalThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ModuleEnabledGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: RequestLoggingInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ActorContextInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: IdempotencyInterceptor,
    },
  ],
})
export class AppModule {}