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
let inflightBranding: Promise<BrandingConfig | null> | null = null;
const brandingListeners = new Set<(config: BrandingConfig) => void>();

function normalizeBranding(partial: Partial<BrandingConfig>): BrandingConfig {
  return {
    ...FALLBACK,
    ...partial,
    brandName: partial.brandName?.trim() || FALLBACK.brandName,
    logoUrl: partial.logoUrl?.trim() || null,
    faviconUrl: partial.faviconUrl?.trim() || null,
  };
}

function syncDocumentTitle(config: BrandingConfig): void {
  if (typeof document !== 'undefined') {
    document.title = config.brandName || FALLBACK.brandName;
  }
}

export function applyBrandingUpdate(partial: Partial<BrandingConfig>): BrandingConfig {
  const next = normalizeBranding(partial);
  cachedBranding = next;
  syncDocumentTitle(next);
  for (const listener of brandingListeners) {
    listener(next);
  }
  return next;
}

function fetchBrandingOnce(): Promise<BrandingConfig | null> {
  if (inflightBranding) return inflightBranding;
  inflightBranding = request
    .get('/branding')
    .then((res: any) => (res?.data ? applyBrandingUpdate(res.data) : null))
    .catch(() => null)
    .finally(() => {
      inflightBranding = null;
    });
  return inflightBranding;
}

export function useBranding(): BrandingConfig {
  const [branding, setBranding] = useState<BrandingConfig>(cachedBranding ?? FALLBACK);

  useEffect(() => {
    brandingListeners.add(setBranding);
    syncDocumentTitle(cachedBranding ?? FALLBACK);

    if (cachedBranding) {
      setBranding(cachedBranding);
    } else {
      void fetchBrandingOnce();
    }

    return () => {
      brandingListeners.delete(setBranding);
    };
  }, []);

  return branding;
}
