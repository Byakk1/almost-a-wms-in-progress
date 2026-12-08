import { Module } from '@nestjs/common';
import { WcsController } from './wcs.controller';
import { WcsService } from './wcs.service';

@Module({
  controllers: [WcsController],
  providers: [WcsService],
  exports: [WcsService],
})
export class WcsModule {}
