import { IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Body for POST /outbound-orders/:id/pick — records that `qty` units of `sku` were
 * physically picked for this order.
 *
 * P2-04: Optional `locationCode` enforces bin-barcode confirmation against the
 * order item's allocated locations when provided by PDA / scan workbench.
 */
export class PickOutboundItemDto {
  @IsString()
  @IsNotEmpty({ message: 'sku 不能为空' })
  sku!: string;

  @Type(() => Number)
  @IsInt({ message: '拣货数量必须为整数' })
  @Min(1, { message: '拣货数量必须 ≥ 1' })
  qty!: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationCode?: string;
}
