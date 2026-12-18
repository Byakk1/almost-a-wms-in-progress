import { Module } from '@nestjs/common';
import { RateCardsModule } from '../rate-cards/rate-cards.module';
import { LogisticsController } from './logistics.controller';
import { LogisticsService } from './logistics.service';
import { LogisticsRulesService } from './logistics-rules.service';
import { ZoneSimulatorController } from './zone-simulator.controller';
import { ZoneSimulatorService } from './zone-simulator.service';

@Module({
  imports: [RateCardsModule],
  controllers: [LogisticsController, ZoneSimulatorController],
  providers: [LogisticsService, LogisticsRulesService, ZoneSimulatorService],
  exports: [LogisticsService, LogisticsRulesService, ZoneSimulatorService],
})
export class LogisticsModule {}
