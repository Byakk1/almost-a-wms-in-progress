import React, { useMemo } from 'react';
import { Dropdown, type MenuProps } from 'antd';
import { KeyOutlined, LogoutOutlined } from '@ant-design/icons';
import type { RouteConfig, SidebarDotTone } from '../../router/routes';
import BrandLogo from '../../components/workbench/BrandLogo';
import { IconChevronLeft, IconLogout } from '../../components/v4/V4Icons';
import { useI18n } from '../../i18n';

export interface V4SidebarProps {
  readonly collapsed: boolean;
  readonly activeDomain: RouteConfig | null;
  readonly activePath: string;
  readonly exceptionCount: number;
  readonly unreadMessagesCount: number;
  readonly userName: string;
  readonly userRole: string;
  readonly onCollapse: () => void;
  readonly onSelectItem: (route: RouteConfig) => void;
  readonly onOpenChangePassword: () => void;
  readonly onLogout: () => void;
}

const DOT_COLORS: Record<SidebarDotTone, string> = {
  primary: 'var(--primary)',
  green: 'var(--status-green)',
  amber: 'var(--status-amber-dot)',
  red: 'var(--status-red)',
  chart2: 'var(--chart-2)',
  neutral: 'var(--text-secondary)',
};

export const V4Sidebar: React.FC<V4SidebarProps> = ({
  collapsed,
  activeDomain,
  activePath,
  exceptionCount,
  unreadMessagesCount,
  userName,
  userRole,
  onCollapse,
  onSelectItem,
  onOpenChangePassword,
  onLogout,
}) => {
  const { routeLabel, sectionLabel, tr } = useI18n();

  const groupedSections = useMemo(() => {
    const visibleChildren = (activeDomain?.routes ?? []).filter((r) => !r.hideInMenu);
    const order: string[] = [];
    const map = new Map<string, RouteConfig[]>();

    for (const item of visibleChildren) {
      const secKey = item.sectionKey || 'analytics';
      if (!map.has(secKey)) {
        map.set(secKey, []);
        order.push(secKey);
      }
      map.get(secKey)!.push(item);
    }

    return order.map((key) => ({
      key,
      items: map.get(key)!,
    }));
  }, [activeDomain]);

  const initials = (userName || 'AD')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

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
      aria-label={tr('Module Navigation Sidebar', '模块导航侧边栏')}
      className={`v4-shell-panel flex shrink-0 flex-col justify-between overflow-hidden select-none transition-all duration-200 ${
        collapsed
          ? 'w-0 px-0 py-0 opacity-0 border-0 pointer-events-none -ml-4'
          : 'w-[240px] px-4 pt-5 pb-4 opacity-100'
      }`}
    >
      {/* Top Brand Lockup + Grouped Sub-Navigation */}
      <div className="min-h-0 flex-1 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-1.5 pb-4 border-b border-v4-border">
          <BrandLogo />
          <button
            type="button"
            onClick={onCollapse}
            title={tr('Collapse Sidebar', '收起侧边栏')}
            aria-label={tr('Collapse Sidebar', '收起侧边栏')}
            className="flex h-7 w-7 items-center justify-center rounded-[10px] border-0 bg-v4-elevated text-v4-muted hover:bg-v4-primary-tint hover:text-v4-primary transition-colors cursor-pointer"
          >
            <IconChevronLeft />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto pt-4 space-y-5 pr-0.5">
          {groupedSections.map((section, sIdx) => (
            <div
              key={section.key}
              className={sIdx > 0 ? 'pt-3.5 border-t border-v4-border' : undefined}
            >
              <div className="px-2.5 pb-2 text-[10.5px] font-bold uppercase tracking-[0.09em] text-v4-muted">
                {sectionLabel(section.key)}
              </div>
              <div className="space-y-1">
                {section.items.map((item) => {
                  const active = activePath === item.path;
                  const badgeCount =
                    item.badgeKey === 'exceptions'
                      ? exceptionCount
                      : item.badgeKey === 'messages'
                        ? unreadMessagesCount
                        : 0;
                  const dotColor = DOT_COLORS[item.dotTone ?? 'primary'];

                  return (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => onSelectItem(item)}
                      className="relative flex h-[40px] w-full items-center justify-between rounded-[12px] border-0 px-3 text-[13.5px] transition-all cursor-pointer"
                      style={{
                        backgroundColor: active ? 'var(--primary-tint)' : 'transparent',
                        color: active ? 'var(--primary)' : 'var(--text-primary)',
                        fontWeight: active ? 600 : 500,
                      }}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-2 bottom-2 w-[3.5px] rounded-r-full"
                          style={{ backgroundColor: 'var(--primary)' }}
                        />
                      )}
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span
                          aria-hidden="true"
                          className="h-[7px] w-[7px] rounded-full shrink-0"
                          style={{
                            backgroundColor: dotColor,
                            opacity: active ? 1 : 0.78,
                          }}
                        />
                        <span className="truncate">{routeLabel(item.path, item.name)}</span>
                      </span>
                      {badgeCount > 0 && (
                        <span
                          className="tabular-nums inline-flex h-5 min-w-[22px] items-center justify-center rounded-full px-1.5 text-[11px] font-bold"
                          style={{
                            backgroundColor: 'var(--status-red-bg)',
                            color: 'var(--status-red)',
                          }}
                        >
                          {badgeCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </div>

      {/* Clean Bottom Operator Footer with Profile Dropdown */}
      <div className="pt-3 shrink-0 border-t border-v4-border">
        <div className="flex items-center justify-between gap-2 px-1">
          <Dropdown
            menu={{ items: profileMenuItems }}
            trigger={['click']}
            placement="topLeft"
          >
            <button
              type="button"
              aria-label={tr('Account Menu', '账号菜单')}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl border-0 bg-transparent px-1 py-1 text-left hover:bg-v4-primary-tint transition-colors cursor-pointer"
            >
              <div
                className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[12px] font-bold"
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
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold text-v4-ink">
                  {userName || 'Admin'}
                </div>
                <div className="truncate text-[11px] text-v4-muted">
                  {userRole || 'STAFF'}
                </div>
              </div>
            </button>
          </Dropdown>

          <button
            type="button"
            onClick={onLogout}
            title={tr('Sign Out', '退出登录')}
            aria-label={tr('Sign Out', '退出登录')}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-v4-muted hover:bg-v4-primary-tint hover:text-v4-primary transition-colors cursor-pointer"
          >
            <IconLogout />
          </button>
        </div>
      </div>
    </aside>
  );
};

export default V4Sidebar;
