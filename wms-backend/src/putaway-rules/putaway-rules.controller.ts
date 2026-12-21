import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { PutawayRulesService } from './putaway-rules.service';
import { Roles } from '../common/decorators/roles.decorator';
import { CreatePutawayRuleDto, UpdatePutawayRuleDto } from './dto/putaway-rule.dto';

interface ActorReq {
  user?: { sub?: string; email?: string; role?: string };
}

@Controller('putaway-rules')
export class PutawayRulesController {
  constructor(private readonly putawayRulesService: PutawayRulesService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Get()
  async list(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.putawayRulesService.findAll(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post()
  async create(@Body() body: CreatePutawayRuleDto, @Req() req: ActorReq) {
    return ok(await this.putawayRulesService.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body() body: UpdatePutawayRuleDto,
    @Req() req: ActorReq,
  ) {
    return ok(await this.putawayRulesService.update(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: ActorReq) {
    return ok(await this.putawayRulesService.remove(id, req.user));
  }
}
