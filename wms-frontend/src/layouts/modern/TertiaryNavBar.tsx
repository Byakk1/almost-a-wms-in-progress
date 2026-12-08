import React from 'react';
import { RightOutlined } from '@ant-design/icons';
import type { RouteConfig } from '../../router/routes';

export interface TertiaryNavBarProps {
  readonly parentLevel1Name?: string;
  readonly parentLevel2Name?: string;
  readonly items: readonly RouteConfig[];
  readonly activePath: string;
  readonly onSelectItem: (item: RouteConfig) => void;
  readonly className?: string;
}

/**
 * Layer 1 (Top of right main workspace): Horizontal Tertiary Menu Bar.
 * Displays all Level 3 routes belonging to the currently active Level 2 menu.
 * Automatically hides when the active Level 2 menu has no Level 3 children.
 */
export const TertiaryNavBar: React.FC<TertiaryNavBarProps> = ({
  parentLevel1Name,
  parentLevel2Name,
  items,
  activePath,
  onSelectItem,
  className = '',
}) => {
  if (!items.length) {
    return null;
  }

  return (
    <div
      role="navigation"
      aria-label="三级功能导航栏"
      className={`h-[44px] shrink-0 px-4 flex items-center gap-3 bg-wms-tertiary border-b border-wms-border-strong overflow-x-auto ${className}`}
    >
      {/* Parent Module Breadcrumb Pill — visually anchors what module these Level 3 items belong to */}
      <div className="flex items-center gap-1.5 shrink-0 pr-3 border-r border-wms-border-strong">
        {parentLevel1Name && (
          <span className="text-[11px] font-medium text-wms-ink-muted whitespace-nowrap">
            {parentLevel1Name}
          </span>
        )}
        {parentLevel1Name && parentLevel2Name && (
          <RightOutlined className="text-[9px] text-wms-ink-muted" />
        )}
        {parentLevel2Name && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] bg-wms-surface border border-wms-border-strong text-[12px] font-semibold text-wms-ink whitespace-nowrap">
            {parentLevel2Name}
          </span>
        )}
      </div>

      {/* Horizontal Flat Level 3 Navigation Items */}
      <div className="flex items-center gap-1.5 h-full">
        {items.map((item) => {
          const isActive = item.path === activePath;
          return (
            <button
              key={item.path}
              type="button"
              onClick={() => onSelectItem(item)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative h-full px-3 inline-flex items-center text-[13px] whitespace-nowrap transition-colors cursor-pointer border-0 bg-transparent ${
                isActive
                  ? 'text-wms-accent font-semibold'
                  : 'text-wms-ink-secondary hover:text-wms-ink font-medium'
              }`}
            >
              <span
                className={`px-2.5 py-1 rounded-[4px] transition-colors ${
                  isActive
                    ? 'bg-wms-accent-tint border border-wms-accent/35'
                    : 'hover:bg-wms-surface/70 border border-transparent'
                }`}
              >
                {item.name}
              </span>
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-2 right-2 bottom-0 h-[3px] rounded-t-[2px] bg-wms-accent"
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default TertiaryNavBar;
