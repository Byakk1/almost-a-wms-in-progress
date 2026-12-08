import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Min } from 'class-validator';

export class ScanReplenishmentDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;
}

export class ExecuteReplenishmentDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '实际补货数量必须为整数' })
  @Min(1, { message: '实际补货数量必须 ≥ 1' })
  movedQty?: number;
}
