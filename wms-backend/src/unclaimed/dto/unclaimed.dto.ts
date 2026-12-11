import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateUnclaimedParcelDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() @MaxLength(100) trackingNo!: string;
  @IsOptional() @IsString() @MaxLength(80) carrier?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) weightKg?: number;
  @IsOptional() @IsString() @MaxLength(50) tempLocationCode?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) photoUrls?: string[];
}

export class ClaimUnclaimedDto {
  @IsString() @IsNotEmpty() customerId!: string;
  @IsOptional() @IsString() @MaxLength(300) claimNote?: string;
}

export class PortalClaimRequestDto {
  @IsOptional() @IsString() @MaxLength(300) claimNote?: string;
}

export class ConvertItemDto {
  @IsString() @IsNotEmpty() productId!: string;
  @Type(() => Number) @IsInt() @Min(1) qty!: number;
}

export class ConvertUnclaimedDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConvertItemDto)
  items!: ConvertItemDto[];

  @IsOptional() @IsString() @MaxLength(300) remark?: string;
}

export class DisposeUnclaimedDto {
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
