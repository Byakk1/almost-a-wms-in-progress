import React from 'react';
import { IconRefresh, IconSearch } from './V4Icons';
import { useI18n } from '../../i18n';

export interface V4FilterBarProps {
  readonly searchValue?: string;
  readonly onSearchChange?: (val: string) => void;
  readonly onSearchSubmit?: () => void;
  readonly searchPlaceholder?: string;
  readonly filters?: React.ReactNode;
  readonly onReset?: () => void;
  readonly onRefresh?: () => void;
  readonly loading?: boolean;
  readonly extra?: React.ReactNode;
  readonly className?: string;
}

export const V4FilterBar: React.FC<V4FilterBarProps> = ({
  searchValue,
  onSearchChange,
  onSearchSubmit,
  searchPlaceholder,
  filters,
  onReset,
  onRefresh,
  loading = false,
  extra,
  className = '',
}) => {
  const { tr } = useI18n();

  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 ${className}`}>
      <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
        {onSearchChange && (
          <div className="relative flex-1 min-w-[210px] max-w-[340px]">
            <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-v4-muted" />
            <input
              type="text"
              value={searchValue ?? ''}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onSearchSubmit?.();
              }}
              placeholder={searchPlaceholder || tr('Search keyword, code, SKU...', '搜索单号、关键词、SKU…')}
              className="v4-input w-full pl-10 pr-4"
            />
          </div>
        )}
        {filters}
        {onSearchSubmit && (
          <button
            type="button"
            onClick={onSearchSubmit}
            className="v4-btn-primary h-[38px] px-4 text-[12.5px]"
          >
            {tr('Search', '查询')}
          </button>
        )}
        {onReset && (
          <button
            type="button"
            onClick={onReset}
            className="v4-btn-ghost h-[38px] px-3.5 text-[12.5px]"
          >
            {tr('Reset', '重置')}
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2.5 min-w-0 max-w-full">
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            aria-label={tr('Refresh', '刷新')}
            className="v4-btn-ghost h-[38px] px-3.5 text-[12.5px]"
          >
            <IconRefresh className={loading ? 'animate-spin' : ''} />
            <span>{tr('Refresh', '刷新')}</span>
          </button>
        )}
        {extra}
      </div>
    </div>
  );
};
