import { forwardRef, Module } from '@nestjs/common';
import { ExportsModule } from '../exports/exports.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [forwardRef(() => ExportsModule)],
  controllers: [ReportsController],
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
