import { Module } from '@nestjs/common';
import { DockAppointmentsController } from './dock-appointments.controller';
import { DockAppointmentsService } from './dock-appointments.service';

@Module({
  controllers: [DockAppointmentsController],
  providers: [DockAppointmentsService],
  exports: [DockAppointmentsService],
})
export class DockAppointmentsModule {}
