import { Body, Controller, Get, Headers, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { ok } from '../common/api-response';
import { HumanSessionOnly } from '../common/decorators/human-session-only.decorator';
import { Public } from '../common/decorators/public.decorator';
import { ChangePasswordDto, LoginDto, LogoutDto, RefreshTokenDto } from './dto/auth.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Throttle({ default: { limit: () => Number(process.env.LOGIN_THROTTLE_LIMIT) || 20, ttl: 60_000 } })
  @Post('login')
  async login(@Body() body: LoginDto) {
    return ok(await this.authService.login(body.email, body.password));
  }

  @Public()
  @Post('refresh')
  async refresh(@Body() body: RefreshTokenDto) {
    return ok(await this.authService.refresh(body.refreshToken));
  }

  @HumanSessionOnly()
  @Post('logout')
  async logout(@Body() body: LogoutDto) {
    return ok(await this.authService.logout(body?.refreshToken));
  }

  @HumanSessionOnly()
  @Get('me')
  async me(@Headers('authorization') authorization?: string) {
    return ok(await this.authService.me(authorization));
  }

  @HumanSessionOnly()
  @Put('change-password')
  async changePassword(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: ChangePasswordDto,
  ) {
    return ok(await this.authService.changePassword(authorization, body.oldPassword, body.newPassword));
  }
}
