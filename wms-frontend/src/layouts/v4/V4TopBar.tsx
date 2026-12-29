import React from 'react';
import { Dropdown, type MenuProps } from 'antd';
import { KeyOutlined, LogoutOutlined } from '@ant-design/icons';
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
  readonly userName?: string;
  readonly onOpenChangePassword?: () => void;
  readonly onLogout?: () => void;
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
  userName,
  onOpenChangePassword,
  onLogout,
}) => {
  const { locale, toggleLocale, tr } = useI18n();
  const hasWarehouseDropdown = Boolean(onSelectWarehouse && warehouses.length > 0);
  const showCompactProfile = Boolean(userName && onOpenChangePassword && onLogout);
  const profileInitials = (userName || 'AD')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const profileMenuItems: MenuProps['items'] = showCompactProfile
    ? [
        {
          key: 'change-password',
          icon: <KeyOutlined />,
          label: tr('Change Password', '修改密码'),
          onClick: onOpenChangePassword,
        },
        { type: 'divider' },
        {
          key: 'logout',
          icon: <LogoutOutlined />,
          danger: true,
          label: tr('Sign Out', '退出登录'),
          onClick: onLogout,
        },
      ]
    : [];

  return (
    <header className="flex shrink-0 flex-wrap xl:flex-nowrap items-center justify-between gap-2 px-1 min-h-[40px]">
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <h1
          title={pageTitle}
          className="m-0 text-[19px] xl:text-[22px] font-bold tracking-tight text-v4-heading truncate"
        >
          {pageTitle}
        </h1>
        {/* Only show read-only warehouse pill when the right dropdown is not rendered (avoids duplicate label) */}
        {!hasWarehouseDropdown && (
          <span
            className="hidden sm:inline-flex items-center rounded-full px-3 py-1 text-[11.5px] font-semibold whitespace-nowrap shrink-0"
            style={{
              backgroundColor: 'var(--primary-tint)',
              color: 'var(--primary)',
            }}
          >
            {activeWarehouseLabel}
          </span>
        )}
      </div>

      <div className="flex flex-wrap xl:flex-nowrap items-center gap-1.5 xl:gap-2 min-w-0 max-w-full">
        {workspaceMode && onSetWorkspaceMode && (
          <div
            role="group"
            aria-label={tr('Workspace Mode', '双态工作空间切换')}
            className="inline-flex h-[36px] items-center gap-1 rounded-full border border-[var(--card-border)] bg-v4-card p-1 shadow-[var(--card-shadow)] shrink-0"
          >
            <button
              type="button"
              onClick={() => onSetWorkspaceMode('floor')}
              className="inline-flex h-[26px] items-center rounded-full border-0 px-2.5 text-[11.5px] font-semibold whitespace-nowrap transition-colors cursor-pointer"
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
              className="inline-flex h-[26px] items-center rounded-full border-0 px-2.5 text-[11.5px] font-semibold whitespace-nowrap transition-colors cursor-pointer"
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
            className="inline-flex h-[36px] items-center gap-1.5 rounded-full border border-[var(--card-border)] bg-v4-card px-3 text-[11.5px] font-medium text-v4-muted shadow-[var(--card-shadow)] hover:text-v4-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <IconSearch />
            <span className="hidden 2xl:inline">{tr('Search…', '搜页面/别名…')}</span>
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
            className="inline-flex h-[36px] items-center gap-1.5 rounded-full border border-[var(--card-border)] bg-v4-card px-3 text-[11.5px] font-semibold text-v4-ink shadow-[var(--card-shadow)] hover:text-v4-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>{tr('Exports', '导出中心')}</span>
          </button>
        )}

        {hasWarehouseDropdown && onSelectWarehouse && (
          <div className="relative inline-flex items-center shrink-0">
            <select
              aria-label={tr('Select Warehouse', '切换仓库')}
              value={activeWarehouseCode ?? ''}
              onChange={(e) => onSelectWarehouse(e.target.value)}
              className="v4-select appearance-none h-[36px] max-w-[156px] 2xl:max-w-[195px] whitespace-nowrap truncate pr-7 text-[12px] bg-v4-card shadow-[var(--card-shadow)] border-[var(--card-border)]"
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
            <IconChevronDown className="pointer-events-none absolute right-2.5 text-v4-muted" />
          </div>
        )}

        {/* Language Toggle Pill (EN / 中文) */}
        <button
          type="button"
          onClick={toggleLocale}
          title={tr('Switch to Chinese', '切换为英文')}
          className="inline-flex h-[36px] items-center gap-1.5 rounded-full border border-[var(--card-border)] bg-v4-card px-2.5 text-[11.5px] font-semibold text-v4-ink shadow-[var(--card-shadow)] hover:text-v4-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <IconGlobe />
          <span>{locale === 'en' ? 'EN / 中文' : '中文 / EN'}</span>
        </button>

        {/* Light / Dark Theme Pill Switch */}
        <div
          role="group"
          aria-label={tr('Theme Switch', '双色主题切换')}
          className="inline-flex h-[36px] items-center gap-1 rounded-full border border-[var(--card-border)] bg-v4-card p-1 shadow-[var(--card-shadow)] shrink-0"
        >
          <button
            type="button"
            onClick={() => onSetTheme('light')}
            title={tr('Light Mode', '浅色模式')}
            aria-label={tr('Light Mode', '浅色模式')}
            className="inline-flex h-[26px] items-center gap-1.5 rounded-full border-0 px-2 2xl:px-2.5 text-[11.5px] font-semibold whitespace-nowrap transition-colors cursor-pointer"
            style={{
              backgroundColor: themeMode === 'light' ? 'var(--primary)' : 'transparent',
              color: themeMode === 'light' ? '#FFFFFF' : 'var(--text-secondary)',
            }}
          >
            <IconSun />
            <span className="hidden 2xl:inline">{tr('Light', '浅色')}</span>
          </button>
          <button
            type="button"
            onClick={() => onSetTheme('dark')}
            title={tr('Dark Mode', '暗黑模式')}
            aria-label={tr('Dark Mode', '暗黑模式')}
            className="inline-flex h-[26px] items-center gap-1.5 rounded-full border-0 px-2 2xl:px-2.5 text-[11.5px] font-semibold whitespace-nowrap transition-colors cursor-pointer"
            style={{
              backgroundColor: themeMode === 'dark' ? 'var(--primary)' : 'transparent',
              color: themeMode === 'dark' ? '#FFFFFF' : 'var(--text-secondary)',
            }}
          >
            <IconMoon />
            <span className="hidden 2xl:inline">{tr('Dark', '暗黑')}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenQuickModal}
          className="v4-btn-primary h-[36px] px-3.5 text-[12px] whitespace-nowrap shrink-0"
        >
          <IconPlus />
          <span>{tr('Quick Order', '快捷作业')}</span>
        </button>

        {showCompactProfile && (
          <Dropdown menu={{ items: profileMenuItems }} trigger={['click']} placement="bottomRight">
            <button
              type="button"
              title={userName}
              aria-label={tr('Account Menu', '账号菜单')}
              className="inline-flex h-[36px] items-center gap-2 rounded-full border border-[var(--card-border)] bg-v4-card px-2.5 text-[11.5px] font-semibold text-v4-ink shadow-[var(--card-shadow)] hover:text-v4-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10.5px] font-bold"
                style={{
                  backgroundColor: 'var(--primary-tint)',
                  color: 'var(--primary)',
                }}
              >
                {profileInitials}
              </span>
              <span className="hidden sm:inline max-w-[96px] truncate">{userName}</span>
            </button>
          </Dropdown>
        )}
      </div>
    </header>
  );
};

export default V4TopBar;
