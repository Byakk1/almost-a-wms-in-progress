import React from 'react';
import {
  DownOutlined,
  RightOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  AppstoreOutlined,
} from '@ant-design/icons';
import { Tooltip } from 'antd';
import type { RouteConfig } from '../../router/routes';
import BrandLogo from '../../components/workbench/BrandLogo';

export interface ModernSidebarProps {
  readonly routes: readonly RouteConfig[];
  readonly collapsed: boolean;
  readonly activeLevel1Path: string | null;
  readonly activeLevel2Path: string | null;
  readonly expandedLevel1Paths: readonly string[];
  readonly exceptionCount?: number;
  readonly footerLabel?: string;
  readonly onToggleCollapse: () => void;
  readonly onToggleLevel1Group: (path: string) => void;
  readonly onSelectLevel1Leaf: (route: RouteConfig) => void;
  readonly onSelectLevel2: (route: RouteConfig) => void;
  readonly className?: string;
}

/**
 * Streamlined 2-level left sidebar (Level 1 groups + Level 2 modules ONLY).
 * Level 3 items are deliberately moved to the horizontal TertiaryNavBar on the right.
 */
export const ModernSidebar: React.FC<ModernSidebarProps> = ({
  routes,
  collapsed,
  activeLevel1Path,
  activeLevel2Path,
  expandedLevel1Paths,
  exceptionCount = 0,
  footerLabel = '实时连接',
  onToggleCollapse,
  onToggleLevel1Group,
  onSelectLevel1Leaf,
  onSelectLevel2,
  className = '',
}) => {
  return (
    <aside
      aria-label="主导航侧边栏"
      className={`flex flex-col shrink-0 h-full bg-wms-surface border-r border-wms-border-strong transition-[width] duration-150 select-none ${
        collapsed ? 'w-[68px]' : 'w-[220px]'
      } ${className}`}
    >
      {/* Top Brand Header: Preserved SVG Logo + "Cherry wms" */}
      <div className="h-[56px] shrink-0 px-3 flex items-center justify-between gap-1 border-b border-wms-border-strong bg-wms-surface">
        <BrandLogo collapsed={collapsed} />
        <Tooltip title={collapsed ? '展开侧边栏' : '收起侧边栏'} placement="right">
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            className="h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-[4px] border border-wms-border bg-wms-sunken text-wms-ink-secondary hover:text-wms-accent hover:border-wms-accent transition-colors cursor-pointer"
          >
            {collapsed ? (
              <MenuUnfoldOutlined className="text-[13px]" />
            ) : (
              <MenuFoldOutlined className="text-[13px]" />
            )}
          </button>
        </Tooltip>
      </div>

      {/* Strict 2-Level Navigation Menu */}
      <nav className="flex-1 overflow-y-auto overflow-x-hidden py-3 px-2 space-y-2">
        {routes.map((level1) => {
          const hasChildren = Boolean(level1.routes && level1.routes.length > 0);
          const isExpanded = expandedLevel1Paths.includes(level1.path);
          const isLeafActive = !hasChildren && activeLevel1Path === level1.path;

          if (!hasChildren) {
            const btn = (
              <button
                key={level1.path}
                type="button"
                onClick={() => onSelectLevel1Leaf(level1)}
                className={`relative w-full flex items-center gap-2.5 rounded-[4px] px-2.5 py-2 text-[13px] transition-colors cursor-pointer border ${
                  collapsed ? 'justify-center px-0' : ''
                } ${
                  isLeafActive
                    ? 'bg-wms-accent-tint text-wms-accent font-semibold border-wms-accent/35'
                    : 'bg-transparent text-wms-ink border-transparent hover:bg-wms-sunken hover:text-wms-accent font-medium'
                }`}
              >
                {isLeafActive && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1 bottom-1 w-[3px] rounded-r-[2px] bg-wms-accent"
                  />
                )}
                <span className="text-[15px] inline-flex items-center shrink-0">
                  {level1.icon ?? <AppstoreOutlined />}
                </span>
                {!collapsed && <span className="truncate">{level1.name}</span>}
              </button>
            );

            return collapsed ? (
              <Tooltip key={level1.path} title={level1.name} placement="right">
                {btn}
              </Tooltip>
            ) : (
              btn
            );
          }

          // Level 1 Group containing Level 2 modules
          const level2Items = (level1.routes ?? []).filter((item) => !item.hideInMenu);
          const isGroupContainsActive = activeLevel1Path === level1.path;

          return (
            <div key={level1.path} className="space-y-0.5">
              {!collapsed ? (
                <button
                  type="button"
                  onClick={() => onToggleLevel1Group(level1.path)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[4px] text-[11px] font-semibold uppercase tracking-[0.06em] transition-colors cursor-pointer border-0 bg-transparent ${
                    isGroupContainsActive
                      ? 'text-wms-ink'
                      : 'text-wms-ink-muted hover:text-wms-ink'
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[12px] opacity-80 inline-flex items-center">
                      {level1.icon}
                    </span>
                    <span className="truncate">{level1.name}</span>
                  </span>
                  <span className="text-[10px] opacity-75">
                    {isExpanded ? <DownOutlined /> : <RightOutlined />}
                  </span>
                </button>
              ) : (
                <div className="my-1.5 mx-2 border-t border-wms-border" />
              )}

              {(collapsed || isExpanded) && (
                <div className="space-y-0.5">
                  {level2Items.map((level2) => {
                    const isActive = activeLevel2Path === level2.path;
                    const showExceptionBadge =
                      level2.path === '/biz/exception' && exceptionCount > 0;

                    const itemButton = (
                      <button
                        key={level2.path}
                        type="button"
                        onClick={() => onSelectLevel2(level2)}
                        className={`relative w-full flex items-center justify-between gap-2 rounded-[4px] py-2 text-[13px] transition-colors cursor-pointer border ${
                          collapsed ? 'justify-center px-0' : 'pl-3.5 pr-2.5'
                        } ${
                          isActive
                            ? 'bg-wms-accent-tint text-wms-accent font-semibold border-wms-accent/40'
                            : 'bg-transparent text-wms-ink-secondary border-transparent hover:bg-wms-sunken hover:text-wms-ink font-medium'
                        }`}
                      >
                        {isActive && (
                          <span
                            aria-hidden="true"
                            className="absolute left-0 top-1 bottom-1 w-[4px] rounded-r-[2px] bg-wms-accent"
                          />
                        )}
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`text-[14px] inline-flex items-center shrink-0 ${
                              isActive ? 'text-wms-accent' : 'text-wms-ink-muted'
                            }`}
                          >
                            {level2.icon ?? <AppstoreOutlined />}
                          </span>
                          {!collapsed && (
                            <span className="truncate whitespace-nowrap">{level2.name}</span>
                          )}
                        </span>
                        {!collapsed && showExceptionBadge && (
                          <span className="wms-mono shrink-0 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-[3px] text-[11px] font-bold bg-wms-accent text-white">
                            {exceptionCount}
                          </span>
                        )}
                      </button>
                    );

                    return collapsed ? (
                      <Tooltip
                        key={level2.path}
                        title={`${level1.name} · ${level2.name}`}
                        placement="right"
                      >
                        {itemButton}
                      </Tooltip>
                    ) : (
                      itemButton
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Bottom Terminal & Shift Status Footer */}
      <div className="shrink-0 px-3 py-2.5 border-t border-wms-border-strong bg-wms-sunken">
        <div
          className={`flex items-center gap-2 text-[11px] text-wms-ink-secondary ${
            collapsed ? 'justify-center' : ''
          }`}
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-wms-outbound wms-led-pulse shrink-0"
          />
          {!collapsed && (
            <span className="wms-mono truncate">
              {footerLabel}
            </span>
          )}
        </div>
      </div>
    </aside>
  );
};

export default ModernSidebar;
