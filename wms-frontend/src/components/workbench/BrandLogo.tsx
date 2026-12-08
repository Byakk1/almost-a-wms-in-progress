import React from 'react';
import { Link } from 'react-router-dom';
import logoSVG from '../../assets/logo.svg';

export interface BrandLogoProps {
  readonly collapsed?: boolean;
  readonly className?: string;
}

/**
 * Immutable brand lockup preserving the original Cherry logistics SVG logo
 * (src/assets/logo.svg) and exact system title "Cherry wms".
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  collapsed = false,
  className = '',
}) => {
  return (
    <Link
      to="/dashboard"
      title="Cherry wms"
      className={`group flex items-center gap-2.5 no-underline select-none min-w-0 ${className}`}
    >
      <img
        src={logoSVG}
        alt="Cherry wms"
        className="h-9 w-auto shrink-0 object-contain transition-transform duration-150 group-hover:scale-[1.03]"
      />
      {!collapsed && (
        <div className="flex flex-col min-w-0 leading-none">
          <span className="text-[16px] font-bold tracking-tight text-wms-ink whitespace-nowrap truncate">
            Cherry wms
          </span>
          <span className="mt-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-wms-ink-muted whitespace-nowrap">
            LOGISTICS DECK
          </span>
        </div>
      )}
    </Link>
  );
};

export default BrandLogo;
