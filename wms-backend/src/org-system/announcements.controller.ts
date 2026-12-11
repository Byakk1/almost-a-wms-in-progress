import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { AnnouncementsService } from './announcements.service';
import { CreateAnnouncementDto, UpdateAnnouncementDto } from './dto/org-system.dto';

type StaffReq = { user: { sub: string; role: string } };

@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly svc: AnnouncementsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('feed')
  async staffFeed(@Req() req: StaffReq) {
    return ok(await this.svc.feedForUser(req.user.sub, 'STAFF'));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Post(':id/read')
  async markRead(@Param('id') id: string, @Req() req: StaffReq) {
    return ok(await this.svc.markRead(id, req.user.sub));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(
    @Query('status') status?: string,
    @Query('audience') audience?: string,
    @Query('category') category?: string,
  ) {
    return ok(await this.svc.listStaff({ status, audience, category }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post()
  async create(@Body() dto: CreateAnnouncementDto, @Req() req: StaffReq) {
    return ok(await this.svc.create(dto, req.user.sub));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Put(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateAnnouncementDto) {
    return ok(await this.svc.update(id, dto));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/publish')
  async publish(@Param('id') id: string) {
    return ok(await this.svc.publish(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/archive')
  async archive(@Param('id') id: string) {
    return ok(await this.svc.archive(id));
  }
}
