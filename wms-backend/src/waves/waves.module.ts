import { Module } from '@nestjs/common';
import { WavesController } from './waves.controller';
import { WavesService } from './waves.service';
import { ReplenishmentModule } from '../replenishment/replenishment.module';

// PrismaService (global PrismaModule) and OperationLogService (global @Global() CommonModule)
// inject without explicit imports — same as OutboundOrdersModule.
@Module({
  imports: [ReplenishmentModule],
  controllers: [WavesController],
  providers: [WavesService],
  exports: [WavesService],
})
export class WavesModule {}
