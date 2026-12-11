import React from 'react';

export interface IconProps {
  readonly size?: number;
  readonly className?: string;
}

export const IconDashboard: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <rect x="3" y="3" width="8" height="8" rx="2.5" />
    <rect x="13" y="3" width="8" height="8" rx="2.5" opacity="0.4" />
    <rect x="3" y="13" width="8" height="8" rx="2.5" opacity="0.4" />
    <rect x="13" y="13" width="8" height="8" rx="2.5" />
  </svg>
);

export const IconMasterData: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <circle cx="9" cy="8" r="3.5" />
    <path d="M3 19c0-3.3 2.7-5 6-5s6 1.7 6 5v1H3v-1Z" opacity="0.42" />
    <circle cx="17" cy="9" r="2.5" opacity="0.72" />
    <path d="M16 14.5c2.5.4 5 1.8 5 4.5v1h-4.5" opacity="0.42" />
  </svg>
);

export const IconInbound: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <rect x="3" y="12" width="18" height="8" rx="3" opacity="0.35" />
    <path d="M12 3v10m0 0-3.5-3.5M12 13l3.5-3.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </svg>
);

export const IconOutbound: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <rect x="3" y="4" width="5" height="16" rx="2" />
    <rect x="9.5" y="4" width="5" height="11" rx="2" opacity="0.48" />
    <rect x="16" y="4" width="5" height="14" rx="2" opacity="0.78" />
  </svg>
);

export const IconWarehouse: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M12 2.5 3.5 7v10L12 21.5 20.5 17V7L12 2.5Z" opacity="0.35" />
    <path d="M12 2.5 3.5 7 12 11.5 20.5 7 12 2.5Z" />
  </svg>
);

export const IconTransit: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h9A2.5 2.5 0 0 1 17 6.5V16H3V6.5Z" opacity="0.38" />
    <path d="M17 9h3.2a1.8 1.8 0 0 1 1.6 1l1.2 2.5V16h-6V9Z" />
    <circle cx="7.5" cy="17.5" r="2.2" />
    <circle cx="18.5" cy="17.5" r="2.2" />
  </svg>
);

export const IconFinance: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <rect x="4" y="3" width="16" height="18" rx="3.5" opacity="0.35" />
    <rect x="8" y="8" width="8" height="2.2" rx="1.1" />
    <rect x="8" y="12.5" width="5.5" height="2.2" rx="1.1" />
  </svg>
);

export const IconSettings: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="9" opacity="0.3" />
    <circle cx="12" cy="12" r="3.6" />
  </svg>
);

export const IconCalendar: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <rect x="3" y="5" width="18" height="16" rx="3.5" opacity="0.35" />
    <path d="M3 9.5h18V8a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v1.5Z" />
    <rect x="7" y="13" width="4" height="4" rx="1" />
  </svg>
);

export const IconChat: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M4 6.5A3.5 3.5 0 0 1 7.5 3h9A3.5 3.5 0 0 1 20 6.5v6A3.5 3.5 0 0 1 16.5 16H10l-4.5 3.5A.7.7 0 0 1 4.3 19v-3.2A3.5 3.5 0 0 1 4 12.5v-6Z" opacity="0.38" />
    <circle cx="9" cy="9.5" r="1.25" />
    <circle cx="12" cy="9.5" r="1.25" />
    <circle cx="15" cy="9.5" r="1.25" />
  </svg>
);

export const IconPda: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <rect x="6" y="2.5" width="12" height="19" rx="3" opacity="0.35" />
    <rect x="9" y="5.5" width="6" height="5" rx="1.2" />
    <circle cx="12" cy="16" r="1.5" />
  </svg>
);

export const IconAlert: React.FC<IconProps> = ({ size = 19, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="9" opacity="0.3" />
    <rect x="11" y="7" width="2" height="6.5" rx="1" />
    <circle cx="12" cy="16.2" r="1.2" />
  </svg>
);

export const IconDots: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <circle cx="5" cy="12" r="1.9" />
    <circle cx="12" cy="12" r="1.9" />
    <circle cx="19" cy="12" r="1.9" />
  </svg>
);

export const IconSun: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" strokeLinecap="round" />
  </svg>
);

export const IconMoon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className={className} aria-hidden="true">
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const IconPlus: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className={className} aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconSearch: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className={className} aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

export const IconChevronDown: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="m6 9 6 6 6-6" />
  </svg>
);

export const IconChevronLeft: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="m15 18-6-6 6-6" />
  </svg>
);

export const IconLogout: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </svg>
);

export const IconRefresh: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <polyline points="21 3 21 9 15 9" />
  </svg>
);

export const IconGlobe: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M3.6 9h16.8M3.6 15h16.8M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18" />
  </svg>
);
