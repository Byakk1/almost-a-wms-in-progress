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

const DEFAULT_FALLBACK_COLOR = '#2563EB';
const SAFE_HEX_COLOR = /^#([0-9a-fA-F]{6})$/;
const SAFE_FAVICON_URL = /^(https?:\/\/|\/|data:image\/(png|jpeg|svg\+xml|x-icon|webp);base64,)/i;

const FALLBACK: BrandingConfig = {
  brandName: 'Cherry WMS',
  brandSubtitle: 'Global 3PL Fulfillment & Warehouse OS',
  logoUrl: null,
  faviconUrl: null,
  primaryColor: DEFAULT_FALLBACK_COLOR,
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

/**
 * PRD-404: Sync document.title, faviconUrl, and explicit custom white-label primaryColor.
 * Preserves Cherry WMS V4 dual-theme tokens (Light Deep Navy #122E8A / Dark Cherry Magenta #E6397C)
 * whenever the tenant uses the default fallback color (`#2563EB`).
 */
function syncDocumentBranding(config: BrandingConfig): void {
  if (typeof document === 'undefined') return;
  document.title = config.brandName || FALLBACK.brandName;

  if (config.faviconUrl && SAFE_FAVICON_URL.test(config.faviconUrl)) {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    if (link.href !== config.faviconUrl) {
      link.href = config.faviconUrl;
    }
  }

  const rawColor = (config.primaryColor || '').trim();
  const isCustomPrimary =
    SAFE_HEX_COLOR.test(rawColor) &&
    rawColor.toUpperCase() !== DEFAULT_FALLBACK_COLOR.toUpperCase();
  if (isCustomPrimary) {
    document.documentElement.style.setProperty('--primary', rawColor);
  } else {
    // Restore V4 CSS theme token cascade (Light #122E8A / Dark #E6397C)
    document.documentElement.style.removeProperty('--primary');
  }
}

export function applyBrandingUpdate(partial: Partial<BrandingConfig>): BrandingConfig {
  const next = normalizeBranding(partial);
  cachedBranding = next;
  syncDocumentBranding(next);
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
  const [branding, setBranding] = useState<BrandingConfig>(() => cachedBranding ?? FALLBACK);

  useEffect(() => {
    brandingListeners.add(setBranding);
    syncDocumentBranding(cachedBranding ?? FALLBACK);

    if (!cachedBranding) {
      void fetchBrandingOnce();
    }

    return () => {
      brandingListeners.delete(setBranding);
    };
  }, []);

  return branding;
}
