import React, { useMemo, useState } from 'react';
import { Modal } from 'antd';
import { IconSearch } from './V4Icons';
import { useI18n } from '../../i18n';
import { canAccessPath, useRole } from '../../router/permissions';
import { menuRoutes, type RouteModuleKey } from '../../router/routes';
import { useSystemModules } from '../../contexts/SystemModulesContext';
import { COMMAND_ENTRIES } from './commandEntries';

const PATH_MODULE_MAP = (() => {
  const map = new Map<string, RouteModuleKey>();
  const walk = (routes: typeof menuRoutes, inherited?: RouteModuleKey) => {
    for (const r of routes) {
      const mod = r.moduleKey ?? inherited;
      if (mod && r.path) map.set(r.path, mod);
      if (r.routes) walk(r.routes, mod);
    }
  };
  walk(menuRoutes);
  return map;
})();

export interface GlobalCommandSearchProps {
  open: boolean;
  onClose: () => void;
  onSelectPath: (path: string, title?: string) => void;
  onOpenExports: () => void;
}

export const GlobalCommandSearch: React.FC<GlobalCommandSearchProps> = ({
  open,
  onClose,
  onSelectPath,
  onOpenExports,
}) => {
  const { tr, locale } = useI18n();
  const role = useRole();
  const { isModuleEnabled } = useSystemModules();
  const [query, setQuery] = useState('');

  const handleClose = () => {
    setQuery('');
    onClose();
  };

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return COMMAND_ENTRIES.filter((entry) => {
      if (entry.path.startsWith('/')) {
        if (!canAccessPath(entry.path, role)) return false;
        const mod = PATH_MODULE_MAP.get(entry.path);
        if (mod && !isModuleEnabled(mod)) return false;
      }
      if (!q) return true;
      return (
        entry.titleZh.toLowerCase().includes(q) ||
        entry.titleEn.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q) ||
        entry.path.toLowerCase().includes(q) ||
        entry.aliases.some((a) => a.toLowerCase().includes(q))
      );
    }).slice(0, 18);
  }, [query, role, isModuleEnabled]);

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      afterClose={() => setQuery('')}
      footer={null}
      width={620}
      destroyOnHidden
      title={tr('Quick Jump & Legacy Menu Search (Ctrl+K)', '全局直达搜索（支持旧菜单别名 · Ctrl+K）')}
    >
      <div className="space-y-3">
        <div className="relative">
          <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-v4-muted" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr(
              'Search screen, station, or legacy menu name (e.g. Scan Form, 拦截管理, 按SKU打包)...',
              '输入页面名、工位名或老系统菜单别名（如：按SKU打包、二次分拣、批量更改签出重、Scan Form）…',
            )}
            className="v4-input w-full pl-10"
          />
        </div>

        <div className="max-h-[380px] overflow-y-auto divide-y divide-v4-border">
          {results.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-v4-muted">
              {tr('No matching screens or aliases found.', '未找到匹配的页面或菜单别名')}
            </div>
          ) : (
            results.map((item) => (
              <button
                key={`${item.path}-${item.titleEn}`}
                type="button"
                onClick={() => {
                  handleClose();
                  if (item.action === 'OPEN_EXPORTS') {
                    onOpenExports();
                  } else {
                    onSelectPath(item.path, locale === 'en' ? item.titleEn : item.titleZh);
                  }
                }}
                className="flex w-full items-center justify-between gap-3 border-0 bg-transparent px-3 py-2.5 text-left hover:bg-v4-primary-tint rounded-lg transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-v4-ink truncate">
                    {locale === 'en' ? item.titleEn : item.titleZh}
                  </div>
                  <div className="text-[11.5px] text-v4-muted truncate">
                    {item.aliases.slice(0, 4).join(' · ')}
                  </div>
                </div>
                <span
                  className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  {item.category}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
};

export default GlobalCommandSearch;
