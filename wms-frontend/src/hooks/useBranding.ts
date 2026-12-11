import { useEffect, useState } from 'react';
import request from '../utils/request';

export interface BrandingConfig {
  brandName: string;
  brandSubtitle: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  primaryColor: string;
  loginHeadline: string;
  loginSubtitle: string;
  invoiceFooter: string;
  supportEmail: string | null;
}

const FALLBACK: BrandingConfig = {
  brandName: 'Cherry WMS',
  brandSubtitle: 'Global 3PL Fulfillment & Warehouse OS',
  logoUrl: null,
  faviconUrl: null,
  primaryColor: '#2563EB',
  loginHeadline: 'Cherry WMS Enterprise',
  loginSubtitle: 'Sign in to access your fulfillment operations',
  invoiceFooter: 'Thank you for partnering with Cherry Logistics.',
  supportEmail: null,
};

let cachedBranding: BrandingConfig | null = null;

export function useBranding(): BrandingConfig {
  const [branding, setBranding] = useState<BrandingConfig>(cachedBranding ?? FALLBACK);

  useEffect(() => {
    let active = true;
    request
      .get('/branding')
      .then((res: any) => {
        if (active && res?.data) {
          cachedBranding = { ...FALLBACK, ...res.data };
          setBranding(cachedBranding!);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return branding;
}
