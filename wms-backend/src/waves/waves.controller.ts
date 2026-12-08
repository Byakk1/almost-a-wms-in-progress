import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ok } from '../common/api-response';
import { WavesService } from './waves.service';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateWaveDto } from './dto/create-wave.dto';
import { AutoWaveDto } from './dto/auto-wave.dto';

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
}
