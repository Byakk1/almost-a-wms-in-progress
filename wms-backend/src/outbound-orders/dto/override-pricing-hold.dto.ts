import { IsNotEmpty, IsNumber, IsString, MaxLength, Min } from 'class-validator';

export class OverridePricingHoldDto {
  @IsNumber({}, { message: '人工核定预冻结金额必须为数字（manualFreezeAmount）' })
  @Min(0, { message: '人工核定预冻结金额不能为负' })
  manualFreezeAmount!: number;

  @IsString()
  @IsNotEmpty({ message: '请填写特批核价放行原因（reason）' })
  @MaxLength(500)
  reason!: string;
}
