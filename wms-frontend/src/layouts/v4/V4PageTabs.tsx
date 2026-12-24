import React from 'react';
import type { TabItem } from '../../store/tabs';
import { useI18n } from '../../i18n';

export interface V4PageTabsProps {
  readonly tabs: readonly TabItem[];
  readonly activeKey: string;
  readonly onSelectTab: (key: string) => void;
  readonly onCloseTab: (key: string) => void;
  readonly onCloseOthers: (key: string) => void;
  readonly onCloseAll: () => void;
}

export const V4PageTabs: React.FC<V4PageTabsProps> = ({
  tabs,
  activeKey,
  onSelectTab,
  onCloseTab,
  onCloseOthers,
  onCloseAll,
}) => {
  const { routeLabel, tr } = useI18n();

  if (tabs.length <= 1) return null;

  return (
    <div className="flex shrink-0 items-center justify-between gap-2 px-1">
      <div className="flex flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
        {tabs.map((tab) => {
          const active = tab.key === activeKey;
          const label = routeLabel(tab.path, tab.title);
          return (
            <div
              key={tab.key}
              onClick={() => onSelectTab(tab.key)}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onSelectTab(tab.key);
              }}
              className="group inline-flex h-8 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[12px] font-semibold transition-all cursor-pointer select-none"
              style={{
                backgroundColor: active ? 'var(--primary)' : 'var(--bg-card)',
                borderColor: active ? 'var(--primary)' : 'var(--card-border)',
                color: active ? '#FFFFFF' : 'var(--text-secondary)',
                boxShadow: active ? '0 8px 18px -8px var(--primary-glow)' : 'var(--card-shadow)',
              }}
            >
              <span className="max-w-[160px] truncate">{label}</span>
              {tabs.length > 1 && (
                <button
                  type="button"
                  aria-label={tr(`Close ${label}`, `关闭 ${label}`)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.key);
                  }}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent text-[13px] leading-none transition-opacity cursor-pointer opacity-75 hover:opacity-100"
                  style={{ color: active ? '#FFFFFF' : 'var(--text-secondary)' }}
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => onCloseOthers(activeKey)}
          className="rounded-full border-0 bg-transparent px-2.5 py-1 text-[11.5px] font-semibold text-v4-muted hover:text-v4-primary cursor-pointer whitespace-nowrap"
        >
          {tr('Close Others', '关闭其他')}
        </button>
        <button
          type="button"
          onClick={onCloseAll}
          className="rounded-full border-0 bg-transparent px-2.5 py-1 text-[11.5px] font-semibold text-v4-muted hover:text-v4-red cursor-pointer whitespace-nowrap"
        >
          {tr('Close All', '全部关闭')}
        </button>
      </div>
    </div>
  );
};

export default V4PageTabs;
