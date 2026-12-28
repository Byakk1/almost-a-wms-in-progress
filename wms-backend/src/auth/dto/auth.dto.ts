import { IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @IsString({ message: '请输入邮箱' })
  @IsNotEmpty({ message: '请输入邮箱' })
  email!: string;

  @IsString({ message: '请输入密码' })
  @IsNotEmpty({ message: '请输入密码' })
  password!: string;
}

export class RefreshTokenDto {
  @IsOptional()
  @IsString({ message: 'refreshToken 格式无效' })
  refreshToken?: string;
}

export class LogoutDto {
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

export class ChangePasswordDto {
  @IsString({ message: '请输入旧密码' })
  @IsNotEmpty({ message: '请输入旧密码' })
  oldPassword!: string;

  @IsString({ message: '新密码长度不能少于 8 位' })
  @MinLength(8, { message: '新密码长度不能少于 8 位' })
  @MaxLength(72, { message: '新密码长度不能超过 72 位' })
  newPassword!: string;
}
