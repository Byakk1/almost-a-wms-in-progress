import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { WavesService } from './waves.service';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateWaveDto } from './dto/create-wave.dto';
import { AutoWaveDto } from './dto/auto-wave.dto';
import { CreateWaveTemplateDto, UpdateWaveTemplateDto } from './dto/wave-template.dto';
import { InitSortWallDto, ScanSortWallDto } from '../outbound-orders/dto/phase1-outbound.dto';
import type { Actor } from '../users/users.service';

@Controller()
export class WavesController {
  constructor(private readonly svc: WavesService) {}

  // ─── List ───────────────────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('waves')
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('waveNo') waveNo?: string,
    @Query('strategy') strategy?: string,
  ) {
    const result = await this.svc.list({ page, pageSize, status, waveNo, strategy });
    return ok(result.data, result.pagination);
  }

  // ─── Auto-create by rules (before :id routes) ──────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('waves/auto-create')
  async autoCreate(@Body() body: AutoWaveDto) {
    return ok(await this.svc.autoCreate(body));
  }

  // ─── PRD-307: Scheduled Wave Templates (before :id routes) ──────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('waves/templates')
  async listTemplates(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.svc.listTemplates(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('waves/templates')
  async createTemplate(@Body() body: CreateWaveTemplateDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createTemplate(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Patch('waves/templates/:id')
  async updateTemplate(
    @Param('id') id: string,
    @Body() body: UpdateWaveTemplateDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateTemplate(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('waves/templates/:id')
  async deleteTemplate(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.deleteTemplate(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('waves/templates/:id/run')
  async runTemplate(@Param('id') id: string) {
    return ok(await this.svc.runTemplate(id));
  }

  // ─── Picker UPH productivity report (P2-05, before :id routes) ─────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('waves/uph')
  async uph(@Query('days') days?: string) {
    return ok(await this.svc.uphReport(Number(days ?? 30)));
  }

  // ─── Detail ─────────────────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('waves/:id')
  async detail(@Param('id') id: string) {
    return ok(await this.svc.detail(id));
  }

  // ─── Pick list (strategy-shaped + P2-05 smart routing) ──────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('waves/:id/pick-list')
  async pickList(
    @Param('id') id: string,
    @Query('routing') routing?: 'PICK_SEQ' | 'S_SHAPE' | 'NEAREST',
  ) {
    return ok(await this.svc.pickList(id, routing));
  }

  // ─── P0-4: Offline-ready PDA Wave Bundle (IndexedDB pre-cache) ─────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('waves/:id/pda-bundle')
  async pdaBundle(
    @Param('id') id: string,
    @Query('routing') routing?: 'PICK_SEQ' | 'S_SHAPE' | 'NEAREST',
    @Query('pickCartId') pickCartId?: string,
  ) {
    return ok(await this.svc.getPdaBundle(id, routing, pickCartId));
  }

  // ─── Create (建波次) ────────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('waves')
  async create(@Body() body: CreateWaveDto) {
    return ok(await this.svc.create(body));
  }

  // ─── Actions ────────────────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('waves/:id/release')
  async release(@Param('id') id: string) {
    return ok(await this.svc.release(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('waves/:id/complete')
  async complete(@Param('id') id: string) {
    return ok(await this.svc.complete(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('waves/:id/cancel')
  async cancel(@Param('id') id: string) {
    return ok(await this.svc.cancel(id));
  }

  // ─── Phase 1: Secondary Sort Wall (二次分拣播种墙 · S8) ─────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('waves/:id/sort-wall')
  async initSortWall(
    @Param('id') id: string,
    @Body() body: InitSortWallDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.initSortWall(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Get('waves/:id/sort-wall')
  async getSortWall(@Param('id') id: string) {
    return ok(await this.svc.getSortWall(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('waves/:id/sort-wall/scan')
  async scanSortWall(
    @Param('id') id: string,
    @Body() body: ScanSortWallDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.scanSortWall(id, body, req.user));
  }
}
