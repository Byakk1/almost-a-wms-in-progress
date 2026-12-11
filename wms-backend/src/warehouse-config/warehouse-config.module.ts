import { Module } from '@nestjs/common';
import { WarehouseConfigController } from './warehouse-config.controller';
import { WarehouseConfigService } from './warehouse-config.service';

@Module({
  controllers: [WarehouseConfigController],
  providers: [WarehouseConfigService],
  exports: [WarehouseConfigService],
})
export class WarehouseConfigModule {}
