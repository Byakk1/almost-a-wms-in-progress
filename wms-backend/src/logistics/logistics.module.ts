import { Module } from '@nestjs/common';
import { LogisticsController } from './logistics.controller';
import { LogisticsService } from './logistics.service';
import { LogisticsRulesService } from './logistics-rules.service';

@Module({
  controllers: [LogisticsController],
  providers: [LogisticsService, LogisticsRulesService],
  exports: [LogisticsService, LogisticsRulesService],
})
export class LogisticsModule {}
