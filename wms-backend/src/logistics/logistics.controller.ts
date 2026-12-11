import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { LogisticsService } from './logistics.service';
import { LogisticsRulesService } from './logistics-rules.service';
import {
  CreateCarrierProviderDto,
  CreateLogisticsProductDto,
  UpdateCarrierProviderDto,
  UpdateLogisticsProductDto,
} from './dto/logistics.dto';
import {
  BulkImportOdaDto,
  CreateLogisticsRuleDto,
  CreateOdaAreaDto,
  EvaluateLogisticsDto,
  UpdateLogisticsRuleDto,
  UpsertGeoAliasDto,
} from './dto/logistics-rules.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@Controller('logistics')
export class LogisticsController {
  constructor(
    private readonly svc: LogisticsService,
    private readonly rulesSvc: LogisticsRulesService,
  ) {}

  @Roles(...STAFF_ROLES)
  @Get('providers')
  async listProviders(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.svc.listProviders(includeInactive === 'true' || includeInactive === '1'));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('providers')
  async createProvider(@Body() body: CreateCarrierProviderDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createProvider(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('providers/:id')
  async updateProvider(
    @Param('id') id: string,
    @Body() body: UpdateCarrierProviderDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateProvider(id, body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('products')
  async listProducts(
    @Query('providerId') providerId?: string,
    @Query('includeInactive') includeInactive?: string,
  ) {
    return ok(
      await this.svc.listProducts({
        providerId,
        includeInactive: includeInactive === 'true' || includeInactive === '1',
      }),
    );
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('products')
  async createProduct(@Body() body: CreateLogisticsProductDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createProduct(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('products/:id')
  async updateProduct(
    @Param('id') id: string,
    @Body() body: UpdateLogisticsProductDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateProduct(id, body, req.user));
  }

  // ─── Phase 2: ODA Remote Areas ─────────────────────────────────────
  @Roles(...STAFF_ROLES)
  @Get('oda-areas')
  async listOdaAreas(@Query('countryCode') countryCode?: string) {
    return ok(await this.rulesSvc.listOdaAreas(countryCode));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('oda-areas')
  async createOdaArea(@Body() body: CreateOdaAreaDto, @Req() req: { user: Actor }) {
    return ok(await this.rulesSvc.createOdaArea(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('oda-areas/bulk-import')
  async bulkImportOda(@Body() body: BulkImportOdaDto, @Req() req: { user: Actor }) {
    return ok(await this.rulesSvc.bulkImportOda(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('oda-areas/:id')
  async deleteOdaArea(@Param('id') id: string) {
    return ok(await this.rulesSvc.deleteOdaArea(id));
  }

  // ─── Phase 2: Geo Region Aliases ───────────────────────────────────
  @Roles(...STAFF_ROLES)
  @Get('geo-aliases')
  async listGeoAliases(@Query('countryCode') countryCode?: string) {
    return ok(await this.rulesSvc.listGeoAliases(countryCode));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('geo-aliases')
  async upsertGeoAlias(@Body() body: UpsertGeoAliasDto, @Req() req: { user: Actor }) {
    return ok(await this.rulesSvc.upsertGeoAlias(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('geo-aliases/:id')
  async deleteGeoAlias(@Param('id') id: string) {
    return ok(await this.rulesSvc.deleteGeoAlias(id));
  }

  // ─── Phase 2: Routing Rules & Address Validation ───────────────────
  @Roles(...STAFF_ROLES)
  @Get('rules')
  async listRules(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.rulesSvc.listRules(includeInactive === 'true' || includeInactive === '1'));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('rules')
  async createRule(@Body() body: CreateLogisticsRuleDto, @Req() req: { user: Actor }) {
    return ok(await this.rulesSvc.createRule(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('rules/:id')
  async updateRule(
    @Param('id') id: string,
    @Body() body: UpdateLogisticsRuleDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.rulesSvc.updateRule(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('rules/:id')
  async deleteRule(@Param('id') id: string) {
    return ok(await this.rulesSvc.deleteRule(id));
  }

  @Roles(...STAFF_ROLES)
  @Post('evaluate')
  async evaluate(@Body() body: EvaluateLogisticsDto) {
    return ok(await this.rulesSvc.evaluate(body));
  }
}
