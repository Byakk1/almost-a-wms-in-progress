import React from 'react';
import { Link } from 'react-router-dom';
import logoSVG from '../../assets/logo.svg';

export interface BrandLogoProps {
  readonly collapsed?: boolean;
  readonly className?: string;
}

/**
 * Preserved original Cherry logistics SVG logo (src/assets/logo.svg)
 * paired with exact brand wordmark "Cherry wms".
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  collapsed = false,
  className = '',
}) => {
  return (
    <Link
      to="/dashboard"
      title="Cherry wms"
      className={`group inline-flex items-center gap-2.5 no-underline select-none min-w-0 ${className}`}
    >
      <img
        src={logoSVG}
        alt="Cherry wms"
        className="h-9 w-auto shrink-0 object-contain transition-transform duration-200 group-hover:scale-[1.03]"
      />
      {!collapsed && (
        <span className="text-[18px] font-bold tracking-tight text-v4-heading whitespace-nowrap truncate">
          Cherry wms
        </span>
      )}
    </Link>
  );
};

export default BrandLogo;
