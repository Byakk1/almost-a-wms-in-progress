import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from 'class-validator';

export class UpsertCountryDto {
  @IsString() @Length(2, 2) code!: string;
  @IsOptional() @IsString() @Length(3, 3) iso3?: string;
  @IsString() @IsNotEmpty() @MaxLength(80) nameZh!: string;
  @IsString() @IsNotEmpty() @MaxLength(80) nameEn!: string;
  @IsOptional() @IsString() @Length(3, 3) defaultCurrency?: string;
  @IsOptional() @IsString() @MaxLength(200) postalRegex?: string;
  @IsOptional() @IsString() @MaxLength(32) region?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpsertCurrencyDto {
  @IsString() @Length(3, 3) code!: string;
  @IsOptional() @IsString() @MaxLength(8) symbol?: string;
  @IsString() @IsNotEmpty() @MaxLength(64) nameZh!: string;
  @IsString() @IsNotEmpty() @MaxLength(64) nameEn!: string;
  @Type(() => Number) @IsNumber() @Min(0.000001) exchangeRateToBase!: number;
  @IsOptional() @IsBoolean() isBase?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateBankAccountDto {
  @IsString() @IsNotEmpty() @MaxLength(40) accountCode!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) bankName!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) accountName!: string;
  @IsString() @IsNotEmpty() @MaxLength(80) accountNo!: string;
  @IsOptional() @IsString() @Length(3, 3) currencyCode?: string;
  @IsOptional() @IsString() @Length(2, 2) countryCode?: string;
  @IsOptional() @IsString() @MaxLength(32) swiftCode?: string;
  @IsOptional() @IsString() @MaxLength(64) iban?: string;
  @IsOptional() @IsString() @MaxLength(32) routingNo?: string;
  @IsOptional() @IsString() @MaxLength(200) remark?: string;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

export class UpdateBankAccountDto {
  @IsOptional() @IsString() @MaxLength(120) bankName?: string;
  @IsOptional() @IsString() @MaxLength(120) accountName?: string;
  @IsOptional() @IsString() @MaxLength(80) accountNo?: string;
  @IsOptional() @IsString() @Length(3, 3) currencyCode?: string;
  @IsOptional() @IsString() @Length(2, 2) countryCode?: string;
  @IsOptional() @IsString() @MaxLength(32) swiftCode?: string;
  @IsOptional() @IsString() @MaxLength(64) iban?: string;
  @IsOptional() @IsString() @MaxLength(32) routingNo?: string;
  @IsOptional() @IsString() @MaxLength(200) remark?: string;
  @IsOptional() @IsBoolean() isDefault?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
