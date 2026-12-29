import React, { useMemo } from 'react';
import { Dropdown, type MenuProps } from 'antd';
import { KeyOutlined, LogoutOutlined } from '@ant-design/icons';
import type { RouteConfig } from '../../router/routes';
import logoSVG from '../../assets/logo.svg';
import { useI18n } from '../../i18n';
import { useBranding } from '../../hooks/useBranding';

export interface V4IconRailProps {
  readonly domains: readonly RouteConfig[];
  readonly activeDomainPath: string | null;
  readonly sidebarCollapsed: boolean;
  readonly exceptionCount: number;
  readonly unreadMessagesCount: number;
  readonly userName: string;
  readonly onToggleSidebar: () => void;
  readonly onSelectDomain: (domain: RouteConfig) => void;
  readonly onOpenChangePassword: () => void;
  readonly onLogout: () => void;
}

const RAIL_GROUP_ORDER = ['core', 'ops', 'flow', 'sys'] as const;

export const V4IconRail: React.FC<V4IconRailProps> = ({
  domains,
  activeDomainPath,
  sidebarCollapsed,
  exceptionCount,
  unreadMessagesCount,
  userName,
  onToggleSidebar,
  onSelectDomain,
  onOpenChangePassword,
  onLogout,
}) => {
  const { railLabel, railGroupLabel, routeLabel, tr } = useI18n();
  const branding = useBranding();
  const brandName = branding.brandName || 'Cherry WMS';
  const logoSrc = branding.logoUrl || logoSVG;
  const initials = (userName || 'AD')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const groupedDomains = useMemo(() => {
    const groups: Array<{ key: string; items: RouteConfig[] }> = [];
    for (const key of RAIL_GROUP_ORDER) {
      const items = domains.filter((d) => (d.railGroup ?? 'core') === key);
      if (items.length > 0) groups.push({ key, items });
    }
    return groups;
  }, [domains]);

  const profileMenuItems: MenuProps['items'] = [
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
  ];

  return (
    <aside
      aria-label={tr('Primary Domain Rail', '主业务域导航栏')}
      className="v4-shell-panel hidden md:flex w-[78px] shrink-0 flex-col items-center justify-between py-4 px-1.5 select-none overflow-hidden"
    >
      {/* Top Brand Button + Collapse Indicator */}
      <div className="flex flex-col items-center gap-1.5 pb-2 shrink-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarCollapsed ? tr('Expand Sidebar', '展开侧边栏') : tr('Collapse Sidebar', '收起侧边栏')}
          aria-label={sidebarCollapsed ? tr('Expand Sidebar', '展开侧边栏') : tr('Collapse Sidebar', '收起侧边栏')}
          className="flex h-[44px] w-[44px] items-center justify-center rounded-[15px] border-0 bg-v4-elevated transition-transform hover:scale-105 cursor-pointer"
        >
          <img src={logoSrc} alt={brandName} className="h-8 w-8 object-contain" />
        </button>
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarCollapsed ? tr('Expand Sidebar', '展开侧边栏') : tr('Collapse Sidebar', '收起侧边栏')}
          aria-label={sidebarCollapsed ? tr('Expand Sidebar', '展开侧边栏') : tr('Collapse Sidebar', '收起侧边栏')}
          className="inline-flex h-5 items-center justify-center rounded-full border-0 bg-transparent px-2 text-v4-muted hover:text-v4-primary transition-colors cursor-pointer"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ transform: sidebarCollapsed ? 'rotate(0deg)' : 'rotate(180deg)', transition: 'transform 180ms ease' }}
          >
            <path d="M4 6h8M4 12h6M4 18h8" />
            <path d="m14 8 4 4-4 4" />
          </svg>
        </button>
      </div>

      {/* Scrollable Grouped Domain Icons with Short Labels */}
      <nav className="flex-1 min-h-0 w-full overflow-y-auto flex flex-col items-center gap-2 py-1">
        {groupedDomains.map((group) => (
          <div key={group.key} className="flex w-full flex-col items-center gap-1">
            <div className="flex w-full items-center gap-1 px-1.5 pt-1 pb-0.5">
              <span className="h-px flex-1 bg-v4-border" />
              <span className="text-[9.5px] font-bold tracking-wider text-v4-muted opacity-80 whitespace-nowrap">
                {railGroupLabel(group.key)}
              </span>
              <span className="h-px flex-1 bg-v4-border" />
            </div>

            {group.items.map((domain) => {
              const active = domain.path === activeDomainPath;
              const showDot =
                (domain.badgeKey === 'exceptions' && exceptionCount > 0) ||
                (domain.badgeKey === 'messages' && unreadMessagesCount > 0);
              const shortText = railLabel(domain.path, domain.name);
              const fullTitle = routeLabel(domain.path, domain.name);

              return (
                <button
                  key={domain.path}
                  type="button"
                  title={fullTitle}
                  aria-label={fullTitle}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onSelectDomain(domain)}
                  className="relative flex w-[62px] flex-col items-center justify-center gap-1 rounded-[14px] border-0 py-2 px-1 transition-all cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--primary)' : 'transparent',
                    color: active ? '#FFFFFF' : 'var(--text-secondary)',
                    boxShadow: active ? '0 8px 18px -6px var(--primary-glow)' : 'none',
                  }}
                >
                  <span className="inline-flex items-center justify-center leading-none">
                    {domain.icon}
                  </span>
                  <span className="w-full truncate text-center text-[10px] font-semibold leading-tight">
                    {shortText}
                  </span>
                  {showDot && (
                    <span
                      aria-hidden="true"
                      className="absolute right-2 top-1.5 h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: 'var(--status-red)',
                        border: active ? '1.5px solid var(--primary)' : '1.5px solid var(--bg-card)',
                      }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Bottom Operator Avatar with Profile Dropdown */}
      <div className="flex flex-col items-center gap-1 pt-2 border-t border-v4-border w-full shrink-0">
        <Dropdown menu={{ items: profileMenuItems }} trigger={['click']} placement="topRight">
          <button
            type="button"
            title={userName}
            aria-label={tr('Account Menu', '账号菜单')}
            className="flex flex-col items-center gap-1 rounded-xl border-0 bg-transparent px-1 py-0.5 hover:bg-v4-primary-tint transition-colors cursor-pointer"
          >
            <div
              className="relative flex h-9 w-9 items-center justify-center rounded-full text-[12px] font-bold"
              style={{
                backgroundColor: 'var(--primary-tint)',
                color: 'var(--primary)',
              }}
            >
              {initials}
              <span
                aria-hidden="true"
                className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full"
                style={{
                  backgroundColor: 'var(--status-green)',
                  border: '2px solid var(--bg-card)',
                }}
              />
            </div>
            <span className="max-w-[66px] truncate text-[10px] font-medium text-v4-muted">
              {userName || 'Admin'}
            </span>
          </button>
        </Dropdown>
      </div>
    </aside>
  );
};

export default V4IconRail;
