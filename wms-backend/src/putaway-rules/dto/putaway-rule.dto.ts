import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreatePutawayRuleDto {
  @IsString()
  @IsNotEmpty({ message: '请选择仓库（warehouseId）' })
  warehouseId!: string;

  @IsString()
  @IsNotEmpty({ message: '请填写推荐库区（zone）' })
  @MaxLength(64)
  zone!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  productCategory?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '优先级必须为整数（priority）' })
  priority?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsDateString({}, { message: '生效日期格式无效（effectiveFrom）' })
  effectiveFrom?: string | null;

  @IsOptional()
  @IsDateString({}, { message: '失效日期格式无效（effectiveTo）' })
  effectiveTo?: string | null;
}

export class UpdatePutawayRuleDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  zone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  productCategory?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  priority?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsDateString({}, { message: '生效日期格式无效（effectiveFrom）' })
  effectiveFrom?: string | null;

  @IsOptional()
  @IsDateString({}, { message: '失效日期格式无效（effectiveTo）' })
  effectiveTo?: string | null;
}
