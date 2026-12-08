import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class MarkExceptionDto {
  @IsString({ message: '异常类型必须为字符串' })
  @IsNotEmpty({ message: '请提供异常类型' })
  @MaxLength(64, { message: '异常类型最长 64 字符' })
  type!: string;

  @IsOptional()
  @IsString({ message: '异常原因必须为字符串' })
  @MaxLength(500, { message: '异常原因最长 500 字符' })
  reason?: string;
}
