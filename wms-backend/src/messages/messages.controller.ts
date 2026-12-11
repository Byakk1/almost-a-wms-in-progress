import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { MessagesService } from './messages.service';
import { CreateMessageThreadDto, PostTeamMessageDto } from './dto/messages.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@Controller('messages')
export class MessagesController {
  constructor(private readonly svc: MessagesService) {}

  @Roles(...STAFF_ROLES)
  @Get('unread-count')
  async unreadCount(@Req() req: { user: Actor }) {
    return ok(await this.svc.getUnreadCount(req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('threads')
  async listThreads(
    @Query('category') category?: string,
    @Query('q') q?: string,
    @Query('warehouseId') warehouseId?: string,
    @Req() req?: { user?: Actor },
  ) {
    return ok(await this.svc.listThreads({ category, q, warehouseId }, req?.user));
  }

  @Roles(...STAFF_ROLES)
  @Post('threads')
  async createThread(@Body() body: CreateMessageThreadDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createThread(body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('threads/:id')
  async getThread(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.getThread(id, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Post('threads/:id/messages')
  async postMessage(
    @Param('id') id: string,
    @Body() body: PostTeamMessageDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.postMessage(id, body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Post('threads/:id/read')
  async markRead(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.markRead(id, req.user));
  }
}
