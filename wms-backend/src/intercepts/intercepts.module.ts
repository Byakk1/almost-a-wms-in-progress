import { Module } from '@nestjs/common';
import { CarriersModule } from '../carriers/carriers.module';
import { InterceptsController } from './intercepts.controller';
import { InterceptsService } from './intercepts.service';

@Module({
  imports: [CarriersModule],
  controllers: [InterceptsController],
  providers: [InterceptsService],
  exports: [InterceptsService],
})
export class InterceptsModule {}
