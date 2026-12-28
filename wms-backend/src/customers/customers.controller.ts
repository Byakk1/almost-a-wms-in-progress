import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ok } from '../common/api-response';
import { CustomersService } from './customers.service';
import { Roles } from '../common/decorators/roles.decorator';
import { RequireModule } from '../common/decorators/require-module.decorator';
import {
  ChangeCustomerStatusDto,
  CreateCustomerDto,
  UpdateCustomerDto,
} from './dto/customer.dto';

const FINANCE_SOD_FIELDS = [
  'creditLimit',
  'enforcePrepaidHold',
  'minMonthlyCharge',
  'freeStorageDays',
  'billingCurrency',
  'customDimDivisor',
] as const;

function isFinancePrivileged(role?: string): boolean {
  return role === 'SUPER_ADMIN' || role === 'FINANCE';
}

@RequireModule('billing')
@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('keyword') keyword?: string,
    @Query('status') status?: 'ACTIVE' | 'INACTIVE',
    @Query('scope') scope?: 'all' | 'mine',
    @Req() req?: { user?: { sub?: string } },
  ) {
    const result = await this.customersService.list({
      page,
      pageSize,
      keyword,
      status,
      scope,
      actorUserId: req?.user?.sub,
    });
    return ok(result.data, result.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE')
  @Post()
  async create(
    @Body() body: CreateCustomerDto,
    @Req() req?: { user?: { role?: string } },
  ) {
    if (!isFinancePrivileged(req?.user?.role)) {
      const violatesSod =
        (body.creditLimit !== undefined && Number(body.creditLimit) > 0) ||
        body.enforcePrepaidHold === false ||
        body.minMonthlyCharge !== undefined ||
        body.freeStorageDays !== undefined ||
        body.customDimDivisor !== undefined;
      if (violatesSod) {
        throw new ForbiddenException(
          '仅财务或超级管理员允许设置信用额度、免预付拦截或计费合约参数（请提交信用额度审批）',
        );
      }
    }
    return ok(await this.customersService.create(body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get(':id')
  async detail(@Param('id') id: string) {
    return ok(await this.customersService.detail(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE')
  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateCustomerDto,
    @Req() req?: { user?: { role?: string } },
  ) {
    if (!isFinancePrivileged(req?.user?.role)) {
      const attempted = FINANCE_SOD_FIELDS.filter(
        (field) => body[field] !== undefined,
      );
      if (attempted.length > 0) {
        throw new ForbiddenException(
          `职责分离（SoD）：仅财务或超级管理员允许修改以下计费与信用字段：${attempted.join(', ')}`,
        );
      }
    }
    return ok(await this.customersService.update(id, body));
  }

  @Roles('SUPER_ADMIN')
  @Delete(':id')
  async remove(@Param('id') id: string) {
    return ok(await this.customersService.remove(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Put(':id/status')
  async changeStatus(@Param('id') id: string, @Body() body: ChangeCustomerStatusDto) {
    return ok(await this.customersService.changeStatus(id, body.status));
  }
}