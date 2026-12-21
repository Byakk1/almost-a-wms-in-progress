import { IsInt, IsNotEmpty, IsOptional, IsString, NotEquals, ValidateIf } from 'class-validator';

/**
 * Inventory adjust DTO. Manually nudges on-hand stock for one SKU at one location
 * (or directly by `inventoryId`).
 *
 * `deltaQty` may be negative (decrement) or positive (increment), must be a non-zero
 * finite integer — the qty columns are Prisma `Int`. The service enforces atomically
 * inside `$transaction` that available/total may never go below 0.
 */
export class AdjustInventoryDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  inventoryId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  customerId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  productId?: string;

  @IsOptional()
  @IsString()
  batchNo?: string;

  @ValidateIf((o) => !o.inventoryId && !o.productId)
  @IsString()
  @IsNotEmpty()
  sku?: string;

  @ValidateIf((o) => !o.inventoryId)
  @IsString()
  @IsNotEmpty()
  locationCode?: string;

  @IsInt({ message: '调整数量必须为整数（deltaQty）' })
  @NotEquals(0, { message: '调整数量不能为 0（deltaQty）' })
  deltaQty!: number;

  @IsString({ message: '请选择调整原因码（reasonCode）' })
  @IsNotEmpty({ message: '请选择调整原因码（reasonCode）' })
  reasonCode!: string;

  @IsOptional()
  @IsString()
  reason?: string;
}
