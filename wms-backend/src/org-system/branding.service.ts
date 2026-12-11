import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { UpdateBrandingDto } from './dto/org-system.dto';

const DEFAULT_BRANDING = {
  id: 'default',
  brandName: 'Cherry WMS',
  brandSubtitle: 'Global 3PL Fulfillment & Warehouse OS',
  logoUrl: null as string | null,
  faviconUrl: null as string | null,
  primaryColor: '#2563EB',
  loginHeadline: 'Cherry WMS Enterprise',
  loginSubtitle: 'Sign in to access your fulfillment operations',
  invoiceFooter: 'Thank you for partnering with Cherry Logistics.',
  supportEmail: null as string | null,
};

@Injectable()
export class BrandingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async getPublicBranding() {
    const row = await this.prisma.systemBranding.findUnique({ where: { id: 'default' } });
    if (!row) return DEFAULT_BRANDING;
    return {
      brandName: row.brandName,
      brandSubtitle: row.brandSubtitle,
      logoUrl: row.logoUrl,
      faviconUrl: row.faviconUrl,
      primaryColor: row.primaryColor,
      loginHeadline: row.loginHeadline,
      loginSubtitle: row.loginSubtitle,
      invoiceFooter: row.invoiceFooter,
      supportEmail: row.supportEmail,
      updatedAt: row.updatedAt,
    };
  }

  async updateBranding(dto: UpdateBrandingDto, operatorId?: string) {
    const updated = await this.prisma.systemBranding.upsert({
      where: { id: 'default' },
      create: {
        ...DEFAULT_BRANDING,
        ...(dto.brandName !== undefined ? { brandName: dto.brandName.trim() } : {}),
        ...(dto.brandSubtitle !== undefined ? { brandSubtitle: dto.brandSubtitle.trim() } : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl?.trim() || null } : {}),
        ...(dto.faviconUrl !== undefined ? { faviconUrl: dto.faviconUrl?.trim() || null } : {}),
        ...(dto.primaryColor !== undefined ? { primaryColor: dto.primaryColor.trim() } : {}),
        ...(dto.loginHeadline !== undefined ? { loginHeadline: dto.loginHeadline.trim() } : {}),
        ...(dto.loginSubtitle !== undefined ? { loginSubtitle: dto.loginSubtitle.trim() } : {}),
        ...(dto.invoiceFooter !== undefined ? { invoiceFooter: dto.invoiceFooter.trim() } : {}),
        ...(dto.supportEmail !== undefined ? { supportEmail: dto.supportEmail?.trim() || null } : {}),
        updatedBy: operatorId || null,
      },
      update: {
        ...(dto.brandName !== undefined ? { brandName: dto.brandName.trim() } : {}),
        ...(dto.brandSubtitle !== undefined ? { brandSubtitle: dto.brandSubtitle.trim() } : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl?.trim() || null } : {}),
        ...(dto.faviconUrl !== undefined ? { faviconUrl: dto.faviconUrl?.trim() || null } : {}),
        ...(dto.primaryColor !== undefined ? { primaryColor: dto.primaryColor.trim() } : {}),
        ...(dto.loginHeadline !== undefined ? { loginHeadline: dto.loginHeadline.trim() } : {}),
        ...(dto.loginSubtitle !== undefined ? { loginSubtitle: dto.loginSubtitle.trim() } : {}),
        ...(dto.invoiceFooter !== undefined ? { invoiceFooter: dto.invoiceFooter.trim() } : {}),
        ...(dto.supportEmail !== undefined ? { supportEmail: dto.supportEmail?.trim() || null } : {}),
        updatedBy: operatorId || null,
      },
    });

    await this.opLog.log({
      entityType: 'SystemBranding',
      entityId: 'default',
      action: 'UPDATE',
      afterData: { brandName: updated.brandName, primaryColor: updated.primaryColor },
      description: `更新白标品牌配置（${updated.brandName}）`,
    });

    return updated;
  }
}
