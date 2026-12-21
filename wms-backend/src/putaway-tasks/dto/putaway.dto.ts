import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Body for PUT /putaway-tasks/:id/putaway — shelve a task's goods at one bin.
 *
 * By default (`allowDiff` omitted or false), `qty` is a confirmation and the
 * service refuses anything other than the task's own quantity (`task.qty >= 1`).
 * When `allowDiff: true` is passed with `qty !== task.qty`, `diffReason` is
 * required and the service opens an ExceptionCase (`PUTAWAY_TASK` /
 * `QUANTITY_MISMATCH`) inside the same transaction.
 */
export class PutawayDto {
  @IsString()
  @IsNotEmpty({ message: '库位不能为空（locationId）' })
  locationId!: string; // a Location id or code

  @Type(() => Number)
  @IsInt({ message: '上架数量必须为整数' })
  @Min(0, { message: '上架数量必须 ≥ 0' })
  qty!: number;

  @IsOptional()
  @IsBoolean()
  allowDiff?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '差异原因不能超过 500 字' })
  diffReason?: string;

  /** S3-T3: Admin-only override to bypass bin capacity / mixed-SKU / temperature checks (audited). */
  @IsOptional()
  @IsBoolean()
  forceOverride?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '特批原因不能超过 500 字' })
  overrideReason?: string;
}

export class ReservePutawayBinDto {
  @IsOptional()
  @IsString()
  locationId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ttlMinutes?: number;
}

export class ResolvePutawayDiffDto {
  @IsString()
  @IsNotEmpty({ message: '平账备注不能为空（resolution）' })
  @MaxLength(500, { message: '平账备注不能超过 500 字' })
  resolution!: string;
}
