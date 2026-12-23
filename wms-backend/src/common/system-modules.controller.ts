import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ok } from './api-response';
import { HumanSessionOnly } from './decorators/human-session-only.decorator';
import { Roles } from './decorators/roles.decorator';
import { UpdateSystemModulesDto } from './dto/system-modules.dto';
import { SystemModulesService } from './system-modules.service';

@Controller('system-modules')
export class SystemModulesController {
  constructor(private readonly svc: SystemModulesService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get()
  async getConfig() {
    return ok(await this.svc.getConfig());
  }

  @Roles('SUPER_ADMIN')
  @HumanSessionOnly()
  @Put()
  async updateConfig(
    @Body() dto: UpdateSystemModulesDto,
    @Req() req: { user?: { sub?: string } },
  ) {
    return ok(await this.svc.updateConfig(dto, req.user?.sub));
  }
}
