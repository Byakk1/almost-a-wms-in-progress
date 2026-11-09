import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsPositive } from 'class-validator';

/**
 * Body for POST /outbound-orders/:id/complete-packing — the sealed parcel's weight
 * (required: billing prices by it) and, optionally, its dimensions for volumetric
 * weight. "All three dimensions or none" is enforced in the service, because the E2E
 * scripts call the service without the ValidationPipe.
 */
export class CompletePackingDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 }, { message: '包裹重量必须是数字，最多 3 位小数（kg）' })
  @IsPositive({ message: '包裹重量必须大于 0（kg）' })
  actualWeightKg!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '长度最多 1 位小数（cm）' })
  @IsPositive({ message: '长度必须大于 0（cm）' })
  lengthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '宽度最多 1 位小数（cm）' })
  @IsPositive({ message: '宽度必须大于 0（cm）' })
  widthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '高度最多 1 位小数（cm）' })
  @IsPositive({ message: '高度必须大于 0（cm）' })
  heightCm?: number;
}
