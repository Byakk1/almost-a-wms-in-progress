import { Type } from 'class-transformer';
import { IsArray, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';

/**
 * Body for POST /outbound-orders/:id/pack — records that `qty` units of `sku` were
 * packed for this order (optionally naming a carton `boxNo` and binding `serialNos`).
 */
export class PackOutboundItemDto {
  @IsString()
  @IsNotEmpty({ message: 'sku 不能为空' })
  sku!: string;

  @Type(() => Number)
  @IsInt({ message: '打包数量必须为整数' })
  @Min(1, { message: '打包数量必须 ≥ 1' })
  qty!: number;

  @IsOptional()
  @IsString()
  boxNo?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  serialNos?: string[];
}
