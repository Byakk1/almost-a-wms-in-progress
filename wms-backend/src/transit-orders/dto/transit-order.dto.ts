import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateTransitItemDto {
  @IsString()
  @IsNotEmpty({ message: 'productId 不能为空' })
  productId!: string;

  @Type(() => Number)
  @IsInt({ message: '预期数量必须为整数' })
  @Min(1, { message: '预期数量必须 ≥ 1' })
  expectedQty!: number;
}

export class CreateTransitOrderDto {
  @IsString()
  @IsNotEmpty({ message: '客户不能为空（customerId）' })
  customerId!: string;

  @IsString()
  @IsNotEmpty({ message: '仓库不能为空（warehouseId）' })
  warehouseId!: string;

  @IsOptional()
  @IsString()
  trackingNo?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '中转单至少包含 1 个明细行' })
  @ValidateNested({ each: true })
  @Type(() => CreateTransitItemDto)
  items!: CreateTransitItemDto[];
}

export class ReceiveTransitItemDto {
  @IsString()
  @IsNotEmpty({ message: 'productId 不能为空' })
  productId!: string;

  @Type(() => Number)
  @IsInt({ message: '收货数量必须为整数' })
  @Min(1, { message: '收货数量必须 ≥ 1' })
  qty!: number;
}

export class ReceiveTransitOrderDto {
  @IsArray()
  @ArrayMinSize(1, { message: '收货明细不能为空' })
  @ValidateNested({ each: true })
  @Type(() => ReceiveTransitItemDto)
  items!: ReceiveTransitItemDto[];
}

export class ShipTransitOrderDto {
  @IsString()
  @IsNotEmpty({ message: '物流单号不能为空（trackingNo）' })
  trackingNo!: string;
}
