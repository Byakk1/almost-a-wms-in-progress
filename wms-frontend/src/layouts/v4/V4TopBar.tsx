import React from 'react';
import type { ThemeMode, WorkspaceMode } from '../../store/ui';
import {
  IconChevronDown,
  IconGlobe,
  IconMoon,
  IconPlus,
  IconSearch,
  IconSun,
} from '../../components/v4/V4Icons';
import { useI18n } from '../../i18n';

export interface WarehouseOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface V4TopBarProps {
  readonly pageTitle: string;
  readonly warehouses: readonly WarehouseOption[];
  readonly activeWarehouseCode?: string;
  readonly activeWarehouseLabel: string;
  readonly onSelectWarehouse?: (code: string) => void;
  readonly themeMode: ThemeMode;
  readonly onSetTheme: (mode: ThemeMode) => void;
  readonly workspaceMode?: WorkspaceMode;
  readonly onSetWorkspaceMode?: (mode: WorkspaceMode) => void;
  readonly onOpenSearch?: () => void;
  readonly onOpenExports?: () => void;
  readonly onOpenQuickModal: () => void;
}

export const V4TopBar: React.FC<V4TopBarProps> = ({
  pageTitle,
  warehouses,
  activeWarehouseCode,
  activeWarehouseLabel,
  onSelectWarehouse,
  themeMode,
  onSetTheme,
  workspaceMode,
  onSetWorkspaceMode,
  onOpenSearch,
  onOpenExports,
  onOpenQuickModal,
}) => {
  const { locale, toggleLocale, tr } = useI18n();
  const hasWarehouseDropdown = Boolean(onSelectWarehouse && warehouses.length > 0);

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 px-1">
      <div className="flex items-center gap-3 min-w-0">
        <h1 className="m-0 text-[24px] font-bold tracking-tight text-v4-heading truncate">
          {pageTitle}
        </h1>
        {/* Only show read-only warehouse pill when the right dropdown is not rendered (avoids duplicate label) */}
        {!hasWarehouseDropdown && (
          <span
            className="hidden sm:inline-flex items-center rounded-full px-3 py-1 text-[11.5px] font-semibold whitespace-nowrap"
            style={{
              backgroundColor: 'var(--primary-tint)',
              color: 'var(--primary)',
            }}
          >
            {activeWarehouseLabel}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2.5 min-w-0 max-w-full">
        {workspaceMode && onSetWorkspaceMode && (
          <div
            role="group"
            aria-label={tr('Workspace Mode', '双态工作空间切换')}
            className="inline-flex h-[38px] items-center gap-1 rounded-full border border-[var(--card-border)] bg-v4-card p-1 shadow-[var(--card-shadow)]"
          >
            <button
              type="button"
              onClick={() => onSetWorkspaceMode('floor')}
              className="inline-flex h-[28px] items-center rounded-full border-0 px-3 text-[12px] font-semibold transition-colors cursor-pointer"
              style={{
                backgroundColor: workspaceMode === 'floor' ? 'var(--primary)' : 'transparent',
                color: workspaceMode === 'floor' ? '#FFFFFF' : 'var(--text-secondary)',
              }}
            >
              {tr('Floor Hub', '作业大厅')}
            </button>
            <button
              type="button"
              onClick={() => onSetWorkspaceMode('ops')}
              className="inline-flex h-[28px] items-center rounded-full border-0 px-3 text-[12px] font-semibold transition-colors cursor-pointer"
              style={{
                backgroundColor: workspaceMode === 'ops' ? 'var(--primary)' : 'transparent',
                color: workspaceMode === 'ops' ? '#FFFFFF' : 'var(--text-secondary)',
              }}
            >
              {tr('Ops Console', '运营管理')}
            </button>
          </div>
        )}

        {onOpenSearch && (
          <button
            type="button"
            onClick={onOpenSearch}
            title={tr('Quick Search (Ctrl+K)', '全局别名直达搜索 (Ctrl+K)')}
            className="inline-flex h-[38px] items-center gap-2 rounded-full border border-[var(--card-border)] bg-v4-card px-3.5 text-[12px] font-medium text-v4-muted shadow-[var(--card-shadow)] hover:text-v4-primary transition-colors cursor-pointer"
          >
            <IconSearch />
            <span className="hidden xl:inline">{tr('Search…', '搜页面/别名…')}</span>
            <kbd className="hidden xl:inline rounded bg-v4-elevated px-1.5 py-0.5 text-[10px] font-mono">
              Ctrl+K
            </kbd>
          </button>
        )}

        {onOpenExports && (
          <button
            type="button"
            onClick={onOpenExports}
            title={tr('Async Export Center', '异步导出下载中心')}
            className="inline-flex h-[38px] items-center gap-1.5 rounded-full border border-[var(--card-border)] bg-v4-card px-3.5 text-[12px] font-semibold text-v4-ink shadow-[var(--card-shadow)] hover:text-v4-primary transition-colors cursor-pointer"
          >
            <span>{tr('Exports', '导出中心')}</span>
          </button>
        )}

        {hasWarehouseDropdown && onSelectWarehouse && (
          <div className="relative inline-flex items-center">
            <select
              aria-label={tr('Select Warehouse', '切换仓库')}
              value={activeWarehouseCode ?? ''}
              onChange={(e) => onSelectWarehouse(e.target.value)}
              className="v4-select appearance-none h-[38px] max-w-[200px] bg-v4-card shadow-[var(--card-shadow)] border-[var(--card-border)]"
            >
              <option value="">
                {tr(`All Warehouses (${warehouses.length})`, `全仓视图 (${warehouses.length}仓)`)}
              </option>
              {warehouses.map((wh) => (
                <option key={wh.id} value={wh.code}>
                  {wh.code} · {wh.name}
                </option>
              ))}
            </select>
            <IconChevronDown className="pointer-events-none absolute right-3 text-v4-muted" />
          </div>
        )}

        {/* Language Toggle Pill (EN / 中文) */}
        <button
          type="button"
          onClick={toggleLocale}
          title={tr('Switch to Chinese', '切换为英文')}
          className="inline-flex h-[38px] items-center gap-1.5 rounded-full border border-[var(--card-border)] bg-v4-card px-3.5 text-[12px] font-semibold text-v4-ink shadow-[var(--card-shadow)] hover:text-v4-primary transition-colors cursor-pointer"
        >
          <IconGlobe />
          <span>{locale === 'en' ? 'EN / 中文' : '中文 / EN'}</span>
        </button>

        {/* Light / Dark Theme Pill Switch */}
        <div
          role="group"
          aria-label={tr('Theme Switch', '双色主题切换')}
          className="inline-flex h-[38px] items-center gap-1 rounded-full border border-[var(--card-border)] bg-v4-card p-1 shadow-[var(--card-shadow)]"
        >
          <button
            type="button"
            onClick={() => onSetTheme('light')}
            className="inline-flex h-[28px] items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-semibold transition-colors cursor-pointer"
            style={{
              backgroundColor: themeMode === 'light' ? 'var(--primary)' : 'transparent',
              color: themeMode === 'light' ? '#FFFFFF' : 'var(--text-secondary)',
            }}
          >
            <IconSun />
            <span>{tr('Light', '浅色')}</span>
          </button>
          <button
            type="button"
            onClick={() => onSetTheme('dark')}
            className="inline-flex h-[28px] items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-semibold transition-colors cursor-pointer"
            style={{
              backgroundColor: themeMode === 'dark' ? 'var(--primary)' : 'transparent',
              color: themeMode === 'dark' ? '#FFFFFF' : 'var(--text-secondary)',
            }}
          >
            <IconMoon />
            <span>{tr('Dark', '暗黑')}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenQuickModal}
          className="v4-btn-primary h-[38px] px-4"
        >
          <IconPlus />
          <span>{tr('Quick Order', '快捷作业')}</span>
        </button>
      </div>
    </header>
  );
};

export default V4TopBar;
