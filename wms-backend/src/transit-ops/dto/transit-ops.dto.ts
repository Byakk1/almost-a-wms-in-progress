import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreatePickupOrderDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() customerId!: string;
  @IsString() @IsNotEmpty() @MaxLength(80) contactName!: string;
  @IsString() @IsNotEmpty() @MaxLength(40) contactPhone!: string;
  @IsString() @IsNotEmpty() @MaxLength(300) pickupAddress!: string;
  @IsDateString() scheduledDate!: string;
  @IsOptional() @IsString() @MaxLength(40) timeSlot?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) expectedBoxes?: number;
  @IsOptional() @IsString() @MaxLength(300) remark?: string;
}

export class SchedulePickupDto {
  @IsString() @IsNotEmpty() @MaxLength(80) driverName!: string;
  @IsString() @IsNotEmpty() @MaxLength(40) vehicleNo!: string;
  @IsOptional() @IsString() @MaxLength(40) timeSlot?: string;
}

export class CreateTransitDispatchDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() @MaxLength(80) carrier!: string;
  @IsOptional() @IsString() @MaxLength(40) vehicleNo?: string;
  @IsOptional() @IsString() @MaxLength(60) sealNo?: string;
  @IsOptional() @IsString() @MaxLength(120) destination?: string;
  @IsOptional() @IsString() @MaxLength(300) remark?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '中转出货单至少包含 1 个已测量箱子' })
  @IsString({ each: true })
  boxIds!: string[];
}
