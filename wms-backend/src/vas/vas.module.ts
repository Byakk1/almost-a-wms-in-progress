import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../integrations/integrations.module';
import { VasController } from './vas.controller';
import { VasService } from './vas.service';

@Module({
  imports: [IntegrationsModule],
  controllers: [VasController],
  providers: [VasService],
  exports: [VasService],
})
export class VasModule {}
