import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { MasterDataService } from './master-data.service';
import {
  CreateBankAccountDto,
  UpdateBankAccountDto,
  UpsertCountryDto,
  UpsertCurrencyDto,
} from './dto/master-data.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@Controller('master-data')
export class MasterDataController {
  constructor(private readonly svc: MasterDataService) {}

  @Roles(...STAFF_ROLES)
  @Get('countries')
  async listCountries(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.svc.listCountries(includeInactive === 'true'));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('countries')
  async upsertCountry(@Body() body: UpsertCountryDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.upsertCountry(body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('currencies')
  async listCurrencies(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.svc.listCurrencies(includeInactive === 'true'));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('currencies')
  async upsertCurrency(@Body() body: UpsertCurrencyDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.upsertCurrency(body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('bank-accounts')
  async listBankAccounts(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.svc.listBankAccounts(includeInactive === 'true'));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('bank-accounts')
  async createBankAccount(@Body() body: CreateBankAccountDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createBankAccount(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Put('bank-accounts/:id')
  async updateBankAccount(
    @Param('id') id: string,
    @Body() body: UpdateBankAccountDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateBankAccount(id, body, req.user));
  }
}
