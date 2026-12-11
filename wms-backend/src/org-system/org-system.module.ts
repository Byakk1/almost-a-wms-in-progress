import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AnnouncementsService } from './announcements.service';
import { AnnouncementsController } from './announcements.controller';
import { DepartmentsService } from './departments.service';
import { DepartmentsController } from './departments.controller';
import { BrandingService } from './branding.service';
import { BrandingController } from './branding.controller';

@Module({
  imports: [PrismaModule],
  controllers: [AnnouncementsController, DepartmentsController, BrandingController],
  providers: [AnnouncementsService, DepartmentsService, BrandingService],
  exports: [AnnouncementsService, DepartmentsService, BrandingService],
})
export class OrgSystemModule {}
