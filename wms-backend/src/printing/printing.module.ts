import { Module } from '@nestjs/common';
import { CarriersModule } from '../carriers/carriers.module';
import { EvidenceModule } from '../evidence/evidence.module';
import { PrintingController } from './printing.controller';
import { PrintingService } from './printing.service';

@Module({
  imports: [CarriersModule, EvidenceModule],
  controllers: [PrintingController],
  providers: [PrintingService],
  exports: [PrintingService],
})
export class PrintingModule {}
