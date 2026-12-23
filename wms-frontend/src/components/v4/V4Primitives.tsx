import React, { useState, useRef, useEffect } from 'react';
import { IconDots } from './V4Icons';

export type V4Tone = 'primary' | 'chart2' | 'green' | 'amber' | 'red' | 'neutral';

export const V4OrbitBackdrop: React.FC = () => (
  <svg
    className="pointer-events-none fixed inset-0 z-0 h-full w-full overflow-hidden"
    viewBox="0 0 1600 1000"
    fill="none"
    preserveAspectRatio="xMidYMid slice"
    aria-hidden="true"
  >
    <circle
      cx="1220"
      cy="170"
      r="460"
      stroke="var(--orbit-stroke)"
      strokeWidth="1.2"
      strokeDasharray="5 7"
    />
    <circle
      cx="260"
      cy="880"
      r="390"
      stroke="var(--orbit-stroke)"
      strokeWidth="1.2"
      strokeDasharray="5 7"
    />
  </svg>
);

export interface V4OverflowItem {
  readonly key: string;
  readonly label: string;
  readonly danger?: boolean;
  readonly onClick: () => void;
}

export interface V4CardProps {
  readonly title?: React.ReactNode;
  readonly subtitle?: React.ReactNode;
  readonly extra?: React.ReactNode;
  readonly overflowItems?: readonly V4OverflowItem[];
  readonly noPadding?: boolean;
  readonly className?: string;
  readonly style?: React.CSSProperties;
  readonly children: React.ReactNode;
}

export const V4Card: React.FC<V4CardProps> = ({
  title,
  subtitle,
  extra,
  overflowItems,
  noPadding = false,
  className = '',
  style,
  children,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menuOpen]);

  const hasHeader = Boolean(title || subtitle || extra || overflowItems?.length);

  return (
    <section
      className={`v4-card ${noPadding ? '' : 'p-5 lg:p-6'} ${className}`}
      style={style}
    >
      {hasHeader && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            noPadding ? 'px-6 pt-5 pb-4' : 'mb-4'
          }`}
        >
          <div className="min-w-0">
            {title && (
              <h2 className="m-0 text-[16px] font-semibold tracking-tight text-v4-heading">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="m-0 mt-0.5 text-[11.5px] text-v4-muted">{subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {extra}
            {overflowItems && overflowItems.length > 0 && (
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  aria-label="More options"
                  onClick={() => setMenuOpen((o) => !o)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent text-v4-muted hover:bg-v4-primary-tint hover:text-v4-primary transition-colors cursor-pointer"
                >
                  <IconDots />
                </button>
                {menuOpen && (
                  <div
                    className="absolute right-0 top-9 z-40 min-w-[148px] rounded-[14px] p-1.5"
                    style={{
                      background: 'var(--bg-card)',
                      border: '1px solid var(--border-subtle)',
                      boxShadow: 'var(--popover-shadow)',
                    }}
                  >
                    {overflowItems.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          item.onClick();
                        }}
                        className="w-full flex items-center gap-2 rounded-[10px] border-0 bg-transparent px-3 py-2 text-left text-[12px] font-semibold transition-colors cursor-pointer"
                        style={{
                          color: item.danger ? 'var(--status-red)' : 'var(--text-primary)',
                        }}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {children}
    </section>
  );
};

export interface V4PageHeaderProps {
  readonly title: React.ReactNode;
  readonly subtitle?: React.ReactNode;
  readonly badge?: React.ReactNode;
  readonly extra?: React.ReactNode;
  readonly className?: string;
}

export const V4PageHeader: React.FC<V4PageHeaderProps> = ({
  title,
  subtitle,
  badge,
  extra,
  className = '',
}) => (
  <div className={`flex flex-wrap items-center justify-between gap-3 ${className}`}>
    <div className="min-w-[260px] flex-1">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="m-0 text-[22px] font-bold tracking-tight text-v4-heading">
          {title}
        </h1>
        {badge}
      </div>
      {subtitle && (
        <p className="m-0 mt-1 text-[12.5px] text-v4-muted">{subtitle}</p>
      )}
    </div>
    {extra && <div className="flex flex-wrap items-center gap-2.5 shrink-0 max-w-full">{extra}</div>}
  </div>
);

export interface V4KpiCardProps {
  readonly icon: React.ReactNode;
  readonly value: React.ReactNode;
  readonly label: string;
  readonly subtext?: string;
  readonly tone?: V4Tone;
  readonly onClick?: () => void;
  readonly className?: string;
}

const KPI_TONE_STYLES: Record<V4Tone, React.CSSProperties> = {
  primary: { background: 'var(--primary-tint)', color: 'var(--primary)' },
  chart2: { background: 'var(--primary-tint-soft)', color: 'var(--chart-2)' },
  green: { background: 'var(--status-green-bg)', color: 'var(--status-green)' },
  amber: { background: 'var(--status-amber-bg)', color: 'var(--status-amber)' },
  red: { background: 'var(--status-red-bg)', color: 'var(--status-red)' },
  neutral: { background: 'var(--bg-elevated)', color: 'var(--text-secondary)' },
};

export const V4KpiCard: React.FC<V4KpiCardProps> = ({
  icon,
  value,
  label,
  subtext,
  tone = 'primary',
  onClick,
  className = '',
}) => {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`v4-card w-full text-left px-5 py-5 flex items-center gap-4 border-0 ${
        onClick ? 'cursor-pointer hover:-translate-y-0.5' : ''
      } ${className}`}
    >
      <span
        className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full"
        style={KPI_TONE_STYLES[tone]}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="tabular-nums text-[23px] font-bold leading-tight tracking-tight text-v4-heading truncate">
          {value}
        </div>
        <div className="mt-1 text-[12px] font-medium text-v4-muted truncate">
          {label}
        </div>
        {subtext && (
          <div className="mt-0.5 text-[11px] text-v4-muted opacity-80 truncate">
            {subtext}
          </div>
        )}
      </div>
    </Tag>
  );
};

export interface V4StatusPillProps {
  readonly label: React.ReactNode;
  readonly tone?: V4Tone;
  readonly showDot?: boolean;
  readonly className?: string;
}

const PILL_STYLES: Record<V4Tone, { bg: string; color: string; dot: string }> = {
  primary: { bg: 'var(--primary-tint)', color: 'var(--primary)', dot: 'var(--primary)' },
  chart2: { bg: 'var(--primary-tint-soft)', color: 'var(--chart-2)', dot: 'var(--chart-2)' },
  green: { bg: 'var(--status-green-bg)', color: 'var(--status-green)', dot: 'var(--status-green)' },
  amber: { bg: 'var(--status-amber-bg)', color: 'var(--status-amber)', dot: 'var(--status-amber-dot)' },
  red: { bg: 'var(--status-red-bg)', color: 'var(--status-red)', dot: 'var(--status-red)' },
  neutral: { bg: 'var(--bg-elevated)', color: 'var(--text-secondary)', dot: 'var(--text-secondary)' },
};

export const V4StatusPill: React.FC<V4StatusPillProps> = ({
  label,
  tone = 'neutral',
  showDot = true,
  className = '',
}) => {
  const s = PILL_STYLES[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold whitespace-nowrap leading-none ${className}`}
      style={{ backgroundColor: s.bg, color: s.color }}
    >
      {showDot && (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full shrink-0"
          style={{ backgroundColor: s.dot }}
        />
      )}
      <span>{label}</span>
    </span>
  );
};

export interface V4SegmentedOption<T extends string = string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly count?: number;
}

export interface V4SegmentedProps<T extends string = string> {
  readonly options: readonly V4SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly className?: string;
}

export function V4Segmented<T extends string = string>({
  options,
  value,
  onChange,
  className = '',
}: V4SegmentedProps<T>) {
  return (
    <div
      role="tablist"
      className={`inline-flex items-center gap-1 rounded-full p-1 ${className}`}
      style={{ backgroundColor: 'var(--bg-elevated)' }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className="inline-flex items-center gap-1.5 rounded-full border-0 px-3.5 py-1.5 text-[12px] font-semibold transition-all cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: active ? 'var(--primary)' : 'transparent',
              color: active ? '#FFFFFF' : 'var(--text-secondary)',
            }}
          >
            <span>{opt.label}</span>
            {typeof opt.count === 'number' && (
              <span
                className="tabular-nums rounded-full px-1.5 py-0.5 text-[10.5px] leading-none"
                style={{
                  backgroundColor: active ? 'rgba(255,255,255,0.2)' : 'var(--bg-card)',
                  color: active ? '#FFFFFF' : 'var(--text-secondary)',
                }}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

