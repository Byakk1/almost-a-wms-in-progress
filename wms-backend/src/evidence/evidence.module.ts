import { Module } from '@nestjs/common';
import { EvidenceController } from './evidence.controller';
import { EvidenceService } from './evidence.service';
import { EvidenceStorageService } from './evidence-storage.service';

@Module({
  controllers: [EvidenceController],
  providers: [EvidenceStorageService, EvidenceService],
  exports: [EvidenceStorageService, EvidenceService],
})
export class EvidenceModule {}
