import { Module } from '@nestjs/common';
import { InterceptsController } from './intercepts.controller';
import { InterceptsService } from './intercepts.service';

@Module({
  controllers: [InterceptsController],
  providers: [InterceptsService],
  exports: [InterceptsService],
})
export class InterceptsModule {}
