import { Body, Controller, Delete, Get, Param, Post, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { HumanSessionOnly } from '../common/decorators/human-session-only.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { Actor } from '../users/users.service';
import { ApiKeysService } from './api-keys.service';
import { CreateApiKeyDto } from './dto/api-key.dto';

@HumanSessionOnly()
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly svc: ApiKeysService) {}

  @Roles('SUPER_ADMIN')
  @Get()
  async list() {
    return ok(await this.svc.list());
  }

  @Roles('SUPER_ADMIN')
  @Post()
  async create(@Body() body: CreateApiKeyDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN')
  @Post(':id/revoke')
  async revoke(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.revoke(id, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN')
  @Post(':id/reactivate')
  async reactivate(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.reactivate(id, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN')
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.remove(id, { sub: req.user?.sub, email: req.user?.email }));
  }
}
