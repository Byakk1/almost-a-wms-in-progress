import { Module } from '@nestjs/common';
import { TransitOpsController } from './transit-ops.controller';
import { TransitOpsService } from './transit-ops.service';

@Module({
  controllers: [TransitOpsController],
  providers: [TransitOpsService],
  exports: [TransitOpsService],
})
export class TransitOpsModule {}
