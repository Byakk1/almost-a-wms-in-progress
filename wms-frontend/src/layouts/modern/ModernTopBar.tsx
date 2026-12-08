import React, { useEffect, useRef } from 'react';
import {
  ScanOutlined,
  SunOutlined,
  MoonOutlined,
  LogoutOutlined,
  SwapOutlined,
  EnvironmentOutlined,
  CloseCircleFilled,
} from '@ant-design/icons';
import { Dropdown, Tooltip, type MenuProps } from 'antd';
import { WORKBENCH_COPY, type WarehouseOption } from '../../types/workbench';
import type { ThemeMode, UiVersion } from '../../store/ui';

export interface ModernTopBarProps {
  readonly searchValue: string;
  readonly onSearchChange: (value: string) => void;
  readonly onSearchSubmit: (value: string) => void;
  readonly themeMode: ThemeMode;
  readonly onToggleTheme: () => void;
  readonly uiVersion: UiVersion;
  readonly onSwitchToLegacy: () => void;
  readonly warehouses: readonly WarehouseOption[];
  readonly activeWarehouseLabel: string;
  readonly activeWarehouseCode?: string;
  readonly onSelectWarehouse?: (code: string) => void;
  readonly userName: string;
  readonly onLogout: () => void;
  readonly className?: string;
}

export const ModernTopBar: React.FC<ModernTopBarProps> = ({
  searchValue,
  onSearchChange,
  onSearchSubmit,
  themeMode,
  onToggleTheme,
  uiVersion,
  onSwitchToLegacy,
  warehouses,
  activeWarehouseLabel,
  activeWarehouseCode,
  onSelectWarehouse,
  userName,
  onLogout,
  className = '',
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  // Keyboard "/" focuses the global barcode/order search box
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/') return;
      const target = event.target as HTMLElement | null;
      const isInputFocused =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if (isInputFocused) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const warehouseMenuItems: MenuProps['items'] = warehouses.map((wh) => ({
    key: wh.code,
    label: (
      <div className="flex items-center justify-between gap-4 py-0.5">
        <span className="font-medium">{wh.name}</span>
        <span className="wms-mono text-[11px] opacity-70">{wh.code}</span>
      </div>
    ),
    onClick: () => onSelectWarehouse?.(wh.code),
  }));

  const userInitials = (userName || 'AD').slice(0, 2).toUpperCase();

  return (
    <header
      className={`h-[56px] shrink-0 px-4 flex items-center justify-between gap-3 bg-wms-surface border-b border-wms-border-strong ${className}`}
    >
      {/* Left/Center: Global Barcode & Omnibox Search */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSearchSubmit(searchValue);
        }}
        className="flex-1 max-w-[460px] flex items-center gap-2 h-9 px-3 rounded-[4px] bg-wms-sunken border border-wms-border-strong focus-within:border-wms-accent transition-colors"
      >
        <ScanOutlined className="text-wms-accent text-[15px] shrink-0" />
        <input
          ref={inputRef}
          type="text"
          value={searchValue}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={WORKBENCH_COPY.searchPlaceholder}
          aria-label="全局单号与库位检索"
          className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[13px] text-wms-ink placeholder:text-wms-ink-muted wms-mono"
        />
        {searchValue ? (
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="清空搜索"
            className="border-0 bg-transparent p-0 text-wms-ink-muted hover:text-wms-ink cursor-pointer inline-flex items-center"
          >
            <CloseCircleFilled className="text-[13px]" />
          </button>
        ) : (
          <kbd className="wms-mono shrink-0 px-1.5 py-0.5 text-[11px] leading-none rounded-[3px] bg-wms-surface border border-wms-border-strong text-wms-ink-muted">
            /
          </kbd>
        )}
      </form>

      {/* Right Control Cluster */}
      <div className="flex items-center gap-2 shrink-0">
        {/* UI Version Switch: One-click rollback to Legacy UI */}
        <Tooltip title="一键切换新版机能风 UI / 经典原版 UI（无损保留原版）">
          <button
            type="button"
            onClick={onSwitchToLegacy}
            data-ui-version={uiVersion}
            className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-[4px] border border-wms-border-strong bg-wms-sunken text-[12px] font-medium text-wms-ink hover:border-wms-accent hover:text-wms-accent transition-colors cursor-pointer whitespace-nowrap"
          >
            <SwapOutlined className="text-[12px]" />
            <span>经典原版 UI</span>
          </button>
        </Tooltip>

        {/* Dual-Theme Toggle: Light (污白茶花红) ↔ Dark (炭黑甜酷粉) */}
        <Tooltip
          title={
            themeMode === 'light'
              ? '当前：浅色污白茶花红（点击切换暗黑炭黑甜酷粉）'
              : '当前：暗黑炭黑甜酷粉（点击切换浅色污白茶花红）'
          }
        >
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="切换浅色或暗黑主题"
            className="h-8 p-0.5 inline-flex items-center rounded-[4px] border border-wms-border-strong bg-wms-sunken cursor-pointer"
          >
            <span
              className={`h-full px-2 inline-flex items-center gap-1 rounded-[3px] text-[12px] font-medium transition-colors ${
                themeMode === 'light'
                  ? 'bg-wms-accent text-white'
                  : 'text-wms-ink-muted hover:text-wms-ink'
              }`}
            >
              <SunOutlined className="text-[12px]" />
              <span className="hidden xl:inline">浅色</span>
            </span>
            <span
              className={`h-full px-2 inline-flex items-center gap-1 rounded-[3px] text-[12px] font-medium transition-colors ${
                themeMode === 'dark'
                  ? 'bg-wms-accent text-white'
                  : 'text-wms-ink-muted hover:text-wms-ink'
              }`}
            >
              <MoonOutlined className="text-[12px]" />
              <span className="hidden xl:inline">暗黑</span>
            </span>
          </button>
        </Tooltip>

        {/* Active Warehouse Scope Indicator (backed by /warehouses & JWT scope) */}
        {warehouseMenuItems.length > 1 ? (
          <Dropdown menu={{ items: warehouseMenuItems }} trigger={['click']}>
            <Tooltip title="可用仓库列表来自 /warehouses；实际数据权限由服务端登录凭证严格隔离">
              <button
                type="button"
                className="h-8 px-2.5 hidden md:inline-flex items-center gap-1.5 rounded-[4px] border border-wms-border-strong bg-wms-sunken text-[12px] font-medium text-wms-ink hover:border-wms-accent transition-colors cursor-pointer whitespace-nowrap"
              >
                <EnvironmentOutlined className="text-wms-accent text-[12px]" />
                <span>{activeWarehouseLabel}</span>
                {activeWarehouseCode && (
                  <span className="wms-mono text-[11px] text-wms-ink-muted">
                    ({activeWarehouseCode})
                  </span>
                )}
              </button>
            </Tooltip>
          </Dropdown>
        ) : (
          <Tooltip title="当前账号绑定的仓库作用域（由服务端严格隔离）">
            <div className="h-8 px-2.5 hidden md:inline-flex items-center gap-1.5 rounded-[4px] border border-wms-border-strong bg-wms-sunken text-[12px] font-medium text-wms-ink whitespace-nowrap">
              <EnvironmentOutlined className="text-wms-accent text-[12px]" />
              <span>{activeWarehouseLabel}</span>
              {activeWarehouseCode && (
                <span className="wms-mono text-[11px] text-wms-ink-muted">
                  ({activeWarehouseCode})
                </span>
              )}
            </div>
          </Tooltip>
        )}

        {/* Live System Status LED */}
        <div className="h-8 px-2.5 hidden 2xl:inline-flex items-center gap-1.5 rounded-[4px] border border-wms-border bg-wms-sunken text-[12px] text-wms-outbound font-medium whitespace-nowrap">
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-wms-outbound wms-led-pulse"
          />
          <span>系统在线 · 实时同步</span>
        </div>

        {/* Operator Avatar & Logout */}
        <div className="h-5 w-[1px] bg-wms-border-strong mx-0.5 hidden sm:block" />
        <div className="flex items-center gap-2">
          <span className="h-7 w-7 rounded-[4px] bg-wms-accent text-white text-[11px] font-bold wms-mono inline-flex items-center justify-center shrink-0">
            {userInitials}
          </span>
          <span className="text-[13px] font-medium text-wms-ink hidden lg:inline max-w-[84px] truncate">
            {userName || 'Admin'}
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="h-8 px-2 inline-flex items-center gap-1 rounded-[4px] border border-wms-border bg-transparent text-[12px] text-wms-ink-secondary hover:border-wms-accent hover:text-wms-accent transition-colors cursor-pointer whitespace-nowrap"
          >
            <LogoutOutlined className="text-[12px]" />
            <span className="hidden sm:inline">退出登录</span>
          </button>
        </div>
      </div>
    </header>
  );
};

export default ModernTopBar;
