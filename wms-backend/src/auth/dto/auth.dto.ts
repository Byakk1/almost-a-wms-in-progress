import { IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';

export class LoginDto {
  @IsString({ message: '请输入邮箱' })
  @IsNotEmpty({ message: '请输入邮箱' })
  email!: string;

  @IsString({ message: '请输入密码' })
  @IsNotEmpty({ message: '请输入密码' })
  password!: string;
}

export class RefreshTokenDto {
  @IsString({ message: '缺少 refreshToken' })
  @IsNotEmpty({ message: '缺少 refreshToken' })
  refreshToken!: string;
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
  newPassword!: string;
}
