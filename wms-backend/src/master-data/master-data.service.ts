import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation } from '../common/doc-no';
import {
  CreateBankAccountDto,
  UpdateBankAccountDto,
  UpsertCountryDto,
  UpsertCurrencyDto,
} from './dto/master-data.dto';
import type { Actor } from '../users/users.service';

@Injectable()
export class MasterDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  // ─── Countries ──────────────────────────────────────────────────────

  async listCountries(includeInactive = false) {
    return this.prisma.country.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: { code: 'asc' },
    });
  }

  async upsertCountry(dto: UpsertCountryDto, actor?: Actor) {
    const code = dto.code.trim().toUpperCase();
    if (dto.postalRegex?.trim()) {
      try {
        new RegExp(dto.postalRegex.trim());
      } catch {
        throw new BadRequestException('邮编正则表达式语法无效');
      }
    }
    const row = await this.prisma.country.upsert({
      where: { code },
      create: {
        code,
        iso3: dto.iso3?.trim().toUpperCase() || null,
        nameZh: dto.nameZh.trim(),
        nameEn: dto.nameEn.trim(),
        defaultCurrency: (dto.defaultCurrency ?? 'USD').toUpperCase(),
        postalRegex: dto.postalRegex?.trim() || null,
        region: dto.region?.trim().toUpperCase() || null,
        isActive: dto.isActive ?? true,
      },
      update: {
        iso3: dto.iso3?.trim().toUpperCase() || null,
        nameZh: dto.nameZh.trim(),
        nameEn: dto.nameEn.trim(),
        ...(dto.defaultCurrency ? { defaultCurrency: dto.defaultCurrency.toUpperCase() } : {}),
        postalRegex: dto.postalRegex?.trim() || null,
        region: dto.region?.trim().toUpperCase() || null,
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'COUNTRY',
      entityId: row.id,
      action: 'UPSERT',
      afterData: { code: row.code, nameZh: row.nameZh, defaultCurrency: row.defaultCurrency },
      description: `维护国家主数据 ${row.code} (${row.nameZh})`,
      operatorId: actor?.sub,
    });
    return row;
  }

  // ─── Currencies ─────────────────────────────────────────────────────

  async listCurrencies(includeInactive = false) {
    return this.prisma.currency.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ isBase: 'desc' }, { code: 'asc' }],
    });
  }

  async upsertCurrency(dto: UpsertCurrencyDto, actor?: Actor) {
    const code = dto.code.trim().toUpperCase();
    return this.prisma.$transaction(async (tx) => {
      if (dto.isBase) {
        await tx.currency.updateMany({
          where: { isBase: true, code: { not: code } },
          data: { isBase: false },
        });
      }
      const row = await tx.currency.upsert({
        where: { code },
        create: {
          code,
          symbol: dto.symbol?.trim() || '$',
          nameZh: dto.nameZh.trim(),
          nameEn: dto.nameEn.trim(),
          exchangeRateToBase: dto.isBase ? 1 : dto.exchangeRateToBase,
          isBase: Boolean(dto.isBase),
          isActive: dto.isActive ?? true,
        },
        update: {
          ...(dto.symbol !== undefined ? { symbol: dto.symbol.trim() || '$' } : {}),
          nameZh: dto.nameZh.trim(),
          nameEn: dto.nameEn.trim(),
          exchangeRateToBase: dto.isBase ? 1 : dto.exchangeRateToBase,
          ...(dto.isBase !== undefined ? { isBase: dto.isBase } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      await this.opLog.log(
        {
          entityType: 'CURRENCY',
          entityId: row.id,
          action: 'UPSERT',
          afterData: {
            code: row.code,
            exchangeRateToBase: Number(row.exchangeRateToBase),
            isBase: row.isBase,
          },
          description: `维护货币 ${row.code} 汇率 ${row.exchangeRateToBase}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return row;
    });
  }

  // ─── Bank Accounts ──────────────────────────────────────────────────

  async listBankAccounts(includeInactive = false) {
    return this.prisma.bankAccount.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ isDefault: 'desc' }, { accountCode: 'asc' }],
    });
  }

  async createBankAccount(dto: CreateBankAccountDto, actor?: Actor) {
    const accountCode = dto.accountCode.trim().toUpperCase();
    const currencyCode = (dto.currencyCode ?? 'CAD').toUpperCase();
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault) {
          await tx.bankAccount.updateMany({
            where: { currencyCode, isDefault: true },
            data: { isDefault: false },
          });
        }
        const row = await tx.bankAccount.create({
          data: {
            accountCode,
            bankName: dto.bankName.trim(),
            accountName: dto.accountName.trim(),
            accountNo: dto.accountNo.trim(),
            currencyCode,
            countryCode: (dto.countryCode ?? 'CA').toUpperCase(),
            swiftCode: dto.swiftCode?.trim().toUpperCase() || null,
            iban: dto.iban?.trim().toUpperCase() || null,
            routingNo: dto.routingNo?.trim() || null,
            remark: dto.remark?.trim() || null,
            isDefault: Boolean(dto.isDefault),
          },
        });
        await this.opLog.log(
          {
            entityType: 'BANK_ACCOUNT',
            entityId: row.id,
            action: 'CREATE',
            afterData: { accountCode: row.accountCode, bankName: row.bankName, currencyCode },
            description: `新增收款银行账号 ${row.accountCode} (${row.bankName})`,
            operatorId: actor?.sub,
          },
          tx,
        );
        return row;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`银行账号编码「${accountCode}」已存在`);
      throw e;
    }
  }

  async updateBankAccount(id: string, dto: UpdateBankAccountDto, actor?: Actor) {
    const existing = await this.prisma.bankAccount.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('银行账号不存在');
    const currencyCode = dto.currencyCode ? dto.currencyCode.toUpperCase() : existing.currencyCode;
    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.bankAccount.updateMany({
          where: { currencyCode, isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      const row = await tx.bankAccount.update({
        where: { id },
        data: {
          ...(dto.bankName !== undefined ? { bankName: dto.bankName.trim() } : {}),
          ...(dto.accountName !== undefined ? { accountName: dto.accountName.trim() } : {}),
          ...(dto.accountNo !== undefined ? { accountNo: dto.accountNo.trim() } : {}),
          ...(dto.currencyCode !== undefined ? { currencyCode } : {}),
          ...(dto.countryCode !== undefined ? { countryCode: dto.countryCode.toUpperCase() } : {}),
          ...(dto.swiftCode !== undefined ? { swiftCode: dto.swiftCode?.trim().toUpperCase() || null } : {}),
          ...(dto.iban !== undefined ? { iban: dto.iban?.trim().toUpperCase() || null } : {}),
          ...(dto.routingNo !== undefined ? { routingNo: dto.routingNo?.trim() || null } : {}),
          ...(dto.remark !== undefined ? { remark: dto.remark?.trim() || null } : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      await this.opLog.log(
        {
          entityType: 'BANK_ACCOUNT',
          entityId: id,
          action: 'UPDATE',
          afterData: { accountCode: row.accountCode, isActive: row.isActive, isDefault: row.isDefault },
          description: `更新收款银行账号 ${row.accountCode}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return row;
    });
  }
}
