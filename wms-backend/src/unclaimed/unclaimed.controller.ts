import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { UnclaimedService } from './unclaimed.service';
import {
  ClaimUnclaimedDto,
  ConvertUnclaimedDto,
  CreateUnclaimedParcelDto,
  DisposeUnclaimedDto,
} from './dto/unclaimed.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@RequireModule('returnsVas')
@Controller('unclaimed')
export class UnclaimedController {
  constructor(private readonly svc: UnclaimedService) {}

  @Roles(...STAFF_ROLES)
  @Get()
  async list(@Query('status') status?: string, @Query('q') q?: string) {
    return ok(await this.svc.list({ status, q }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post()
  async create(@Body() body: CreateUnclaimedParcelDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/claim')
  async confirmClaim(
    @Param('id') id: string,
    @Body() body: ClaimUnclaimedDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.confirmClaim(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/reject-claim')
  async rejectClaim(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.rejectClaim(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/convert-receiving')
  async convertReceiving(
    @Param('id') id: string,
    @Body() body: ConvertUnclaimedDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.convertToReceiving(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/convert-return')
  async convertReturn(
    @Param('id') id: string,
    @Body() body: ConvertUnclaimedDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.convertToReturn(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/dispose')
  async dispose(
    @Param('id') id: string,
    @Body() body: DisposeUnclaimedDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.dispose(id, body, req.user));
  }
}
