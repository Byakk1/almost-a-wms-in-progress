import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/auth';
import { useTabStore, type TabItem } from '../../store/tabs';
import { useUiStore } from '../../store/ui';
import {
  findRouteNameByPath,
  menuRoutes,
  routeElements,
} from '../../router/routes';
import {
  canAccessPath,
  filterMenuByRole,
  firstLeafPath,
} from '../../router/permissions';
import { useNavigationSync } from '../../hooks/useNavigationSync';
import request from '../../utils/request';
import NoPermission from '../../components/NoPermission';
import ModernSidebar from './ModernSidebar';
import ModernTopBar from './ModernTopBar';
import TertiaryNavBar from './TertiaryNavBar';
import ModernPageTabs from './ModernPageTabs';

interface WorkbenchSearchContextValue {
  readonly globalSearchQuery: string;
  readonly setGlobalSearchQuery: (value: string) => void;
}

const WorkbenchSearchContext = createContext<WorkbenchSearchContextValue>({
  globalSearchQuery: '',
  setGlobalSearchQuery: () => {},
});

export function useWorkbenchSearch(): WorkbenchSearchContextValue {
  return useContext(WorkbenchSearchContext);
}

export interface ModernAppLayoutProps {
  readonly className?: string;
}

/**
 * Modern high-contrast WMS application shell:
 * - Left: Strict 2-level collapsible Sidebar (preserving original SVG logo & "Cherry wms")
 * - Right Top Stack:
 *     0) Global Utility Top Bar (Search, UI Version Rollback Switch, Light/Dark Toggle, Warehouse, LED, User)
 *     1) Horizontal Tertiary Menu Bar (Level 3 items of active Level 2; auto-hides when none)
 *     2) Multi-Page Tabs Bar (recessed tray visually separated from Tertiary Bar & connected to canvas)
 * - Right Main Workspace: RBAC-guarded active tab content with three-way navigation sync.
 */
export const ModernAppLayout: React.FC<ModernAppLayoutProps> = ({
  className = '',
}) => {
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [liveExceptionCount, setLiveExceptionCount] = useState(0);
  const token = useAuthStore((s) => s.token);
  const refreshToken = useAuthStore((s) => s.refreshToken);
  const user = useAuthStore((s) => s.userInfo);
  const userWarehouseId = useAuthStore((s) => s.warehouseId);
  const setUserInfo = useAuthStore((s) => s.setUserInfo);
  const setWarehouseId = useAuthStore((s) => s.setWarehouseId);
  const logout = useAuthStore((s) => s.logout);

  const uiVersion = useUiStore((s) => s.uiVersion);
  const setUiVersion = useUiStore((s) => s.setUiVersion);
  const themeMode = useUiStore((s) => s.themeMode);
  const toggleThemeMode = useUiStore((s) => s.toggleThemeMode);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebarCollapsed = useUiStore((s) => s.toggleSidebarCollapsed);
  const selectedWarehouse = useUiStore((s) => s.selectedWarehouse);
  const setSelectedWarehouse = useUiStore((s) => s.setSelectedWarehouse);

  const {
    tabs,
    activeKey,
    addTab,
    removeTab,
    setActiveKey,
    closeAll,
    closeOthers,
    setTabs,
  } = useTabStore();

  const location = useLocation();
  const navigate = useNavigate();
  const role = user?.role;

  const visibleRoutes = useMemo(
    () => filterMenuByRole(menuRoutes, role),
    [role]
  );

  // Keep user role, warehouse list & exception badge synced with live backend
  useEffect(() => {
    if (!token) return;
    request
      .get('/auth/me')
      .then((res: any) => {
        const me = res?.data;
        if (!me?.id) return;
        setUserInfo({ id: me.id, name: me.name ?? '', role: me.role ?? '' });
        setWarehouseId(me.warehouseId ?? null);
      })
      .catch(() => {
        // 401 handled globally by request.ts interceptor
      });

    request
      .get('/warehouses')
      .then((res: any) => {
        const list = Array.isArray(res?.data) ? res.data : [];
        setWarehouses(list);
      })
      .catch(() => undefined);

    request
      .get('/dashboard/stats')
      .then((res: any) => {
        const cnt = Number(res?.data?.exceptionCount ?? 0);
        setLiveExceptionCount(Number.isFinite(cnt) ? cnt : 0);
      })
      .catch(() => undefined);
  }, [token, setUserInfo, setWarehouseId]);

  // Redirect root `/` or unauthorized `/dashboard` to first allowed leaf route
  useEffect(() => {
    if (location.pathname === '/' || location.pathname === '/dashboard') {
      if (location.pathname === '/' && canAccessPath('/dashboard', role)) {
        navigate('/dashboard', { replace: true });
        return;
      }
      if (!canAccessPath('/dashboard', role)) {
        const first = firstLeafPath(visibleRoutes);
        if (first) {
          navigate(first, { replace: true });
        }
      }
    }
  }, [role, location.pathname, visibleRoutes, navigate]);

  // Sync URL pathname -> Page Tabs
  useEffect(() => {
    const path = location.pathname;
    if (path === '/' || path === '/login') return;
    const currentTabs = useTabStore.getState().tabs;
    const currentActive = useTabStore.getState().activeKey;
    if (currentTabs.find((t) => t.key === path) && currentActive === path) return;
    const title = findRouteNameByPath(path) || '工作台';
    addTab({ key: path, title, path, isModified: false });
  }, [location.pathname, addTab]);

  // Three-way synchronized navigation controller
  const nav = useNavigationSync({
    visibleRoutes,
    pathname: location.pathname,
    navigate,
  });

  const handleLogout = async () => {
    try {
      await request.post('/auth/logout', {
        refreshToken: refreshToken ?? undefined,
      });
    } catch {
      // Clear local session regardless
    } finally {
      logout();
      navigate('/login', { replace: true });
    }
  };

  const handleSelectTab = (key: string) => {
    setActiveKey(key);
    if (key && key !== location.pathname) {
      navigate(key);
    }
  };

  const handleCloseTab = (targetKey: string) => {
    removeTab(targetKey);
    const next = useTabStore.getState();
    navigate(next.activeKey || '/dashboard');
  };

  const handleCloseOthers = (targetKey: string) => {
    closeOthers(targetKey);
    if (targetKey !== location.pathname) {
      navigate(targetKey);
    }
  };

  const handleCloseAll = () => {
    closeAll();
    navigate('/dashboard');
  };

  const handleReorderTabs = (nextTabs: TabItem[]) => {
    setTabs(nextTabs);
  };

  const handleGlobalSearchSubmit = (query: string) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    if (location.pathname !== '/dashboard') {
      nav.openRoute('/dashboard', '仪表盘');
    }
  };

  const activeTab = tabs.find((t) => t.key === activeKey);
  const activeRoutePath = activeTab?.path ?? location.pathname;

  const searchContextValue = useMemo(
    () => ({ globalSearchQuery, setGlobalSearchQuery }),
    [globalSearchQuery]
  );

  const boundWarehouse = useMemo(
    () => (userWarehouseId ? warehouses.find((w) => w.id === userWarehouseId) : undefined),
    [userWarehouseId, warehouses],
  );
  const selectedWhObj = useMemo(
    () => (selectedWarehouse ? warehouses.find((w) => w.code === selectedWarehouse) : undefined),
    [selectedWarehouse, warehouses],
  );
  const activeWarehouseLabel = boundWarehouse
    ? boundWarehouse.name
    : selectedWhObj
      ? selectedWhObj.name
      : warehouses.length > 0
        ? `全仓视图 (${warehouses.length}仓)`
        : '未分配仓库';
  const activeWarehouseCode = boundWarehouse?.code ?? selectedWhObj?.code;
  const sidebarFooterLabel = `${activeWarehouseCode ?? (warehouses.length > 0 ? 'ALL-WH' : 'NO-WH')} · ${role || 'STAFF'}`;

  return (
    <WorkbenchSearchContext.Provider value={searchContextValue}>
      <div
        className={`ui-modern flex h-[100dvh] w-full overflow-hidden bg-wms-canvas text-wms-ink ${className}`}
      >
        {/* Left: Strictly 2-Level Collapsible Sidebar */}
        <ModernSidebar
          routes={visibleRoutes}
          collapsed={sidebarCollapsed}
          activeLevel1Path={nav.activeLevel1?.path ?? null}
          activeLevel2Path={nav.activeLevel2?.path ?? null}
          expandedLevel1Paths={nav.expandedLevel1Paths}
          exceptionCount={liveExceptionCount}
          footerLabel={sidebarFooterLabel}
          onToggleCollapse={toggleSidebarCollapsed}
          onToggleLevel1Group={nav.toggleLevel1Group}
          onSelectLevel1Leaf={nav.handleSelectLevel1Leaf}
          onSelectLevel2={nav.handleSelectLevel2}
        />

        {/* Right: Global Top Bar + Layer 1 Tertiary Nav + Layer 2 Page Tabs + Content Canvas */}
        <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
          <ModernTopBar
            searchValue={globalSearchQuery}
            onSearchChange={setGlobalSearchQuery}
            onSearchSubmit={handleGlobalSearchSubmit}
            themeMode={themeMode}
            onToggleTheme={toggleThemeMode}
            uiVersion={uiVersion}
            onSwitchToLegacy={() => setUiVersion('legacy')}
            warehouses={boundWarehouse ? [boundWarehouse] : warehouses}
            activeWarehouseLabel={activeWarehouseLabel}
            activeWarehouseCode={activeWarehouseCode}
            onSelectWarehouse={boundWarehouse ? undefined : setSelectedWarehouse}
            userName={user?.name || 'Admin'}
            onLogout={handleLogout}
          />

          {/* Layer 1: Horizontal Tertiary Menu Bar (auto-hides when active Level 2 has no Level 3 children) */}
          <TertiaryNavBar
            parentLevel1Name={nav.activeLevel1?.name}
            parentLevel2Name={nav.activeLevel2?.name}
            items={nav.tertiaryItems}
            activePath={nav.activeTertiaryPath}
            onSelectItem={nav.handleSelectTertiary}
          />

          {/* Layer 2: Multi-Page Tabs Strip directly beneath Tertiary Nav */}
          <ModernPageTabs
            tabs={tabs}
            activeKey={activeKey}
            onSelectTab={handleSelectTab}
            onCloseTab={handleCloseTab}
            onCloseOthers={handleCloseOthers}
            onCloseAll={handleCloseAll}
            onReorderTabs={handleReorderTabs}
          />

          {/* Main Workspace Canvas — keeps mounted tabs alive cleanly */}
          <main className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden bg-wms-canvas">
            {tabs.length > 0 ? (
              tabs.map((tab) => {
                const isCurrent = tab.key === activeKey;
                return (
                  <div
                    key={tab.key}
                    className={isCurrent ? 'block min-h-full' : 'hidden'}
                  >
                    {!canAccessPath(tab.path, role) ? (
                      <NoPermission />
                    ) : (
                      routeElements[tab.path] || (
                        <div className="p-10 text-center text-wms-ink-muted">
                          页面未找到 404
                        </div>
                      )
                    )}
                  </div>
                );
              })
            ) : !canAccessPath(activeRoutePath, role) ? (
              <NoPermission />
            ) : (
              routeElements[activeRoutePath] || (
                <div className="p-10 text-center text-wms-ink-muted">
                  页面未找到 404
                </div>
              )
            )}
          </main>
        </div>
      </div>
    </WorkbenchSearchContext.Provider>
  );
};

export default ModernAppLayout;
