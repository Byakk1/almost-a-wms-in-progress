import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { BrandingService } from './branding.service';
import { UpdateBrandingDto } from './dto/org-system.dto';

@Controller('branding')
export class BrandingController {
  constructor(private readonly svc: BrandingService) {}

  /** Public read-only branding endpoint for Login screen & app shell whitelabeling. */
  @Public()
  @Get()
  async getBranding() {
    return ok(await this.svc.getPublicBranding());
  }

  @Roles('SUPER_ADMIN')
  @Put()
  async updateBranding(@Body() dto: UpdateBrandingDto, @Req() req: { user?: { sub?: string } }) {
    return ok(await this.svc.updateBranding(dto, req.user?.sub));
  }
}
