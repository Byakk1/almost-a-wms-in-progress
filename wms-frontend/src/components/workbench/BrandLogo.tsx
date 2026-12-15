import React from 'react';
import { Link } from 'react-router-dom';
import logoSVG from '../../assets/logo.svg';
import { useBranding } from '../../hooks/useBranding';

export interface BrandLogoProps {
  readonly collapsed?: boolean;
  readonly className?: string;
}

/**
 * Preserved original Cherry logistics SVG logo (src/assets/logo.svg)
 * paired with dynamic whitelabel brand wordmark (defaults to "Cherry WMS").
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  collapsed = false,
  className = '',
}) => {
  const branding = useBranding();
  const brandName = branding.brandName || 'Cherry WMS';
  const logoSrc = branding.logoUrl || logoSVG;

  return (
    <Link
      to="/dashboard"
      title={brandName}
      className={`group inline-flex items-center gap-2.5 no-underline select-none min-w-0 ${className}`}
    >
      <img
        src={logoSrc}
        alt={brandName}
        className="h-9 w-auto shrink-0 object-contain transition-transform duration-200 group-hover:scale-[1.03]"
      />
      {!collapsed && (
        <span className="text-[18px] font-bold tracking-tight text-v4-heading whitespace-nowrap truncate">
          {brandName}
        </span>
      )}
    </Link>
  );
};

export default BrandLogo;
