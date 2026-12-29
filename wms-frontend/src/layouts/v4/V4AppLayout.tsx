import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { Spin } from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/auth';
import { clearCurrentUserPdaCache } from '../../pages/PDA/pdaOfflineDb';
import { useTabStore } from '../../store/tabs';
import { useUiStore } from '../../store/ui';
import {
  findModuleKeyForPath,
  findRouteNameByPath,
  menuRoutes,
  routeElements,
  type RouteConfig,
} from '../../router/routes';
import {
  canAccessPath,
  filterMenuByRole,
  firstLeafPath,
} from '../../router/permissions';
import request from '../../utils/request';
import NoPermission from '../../components/NoPermission';
import { ErrorBoundary } from '../../components/v4/ErrorBoundary';
import QuickOrderModal from '../../components/workbench/QuickOrderModal';
import { V4OrbitBackdrop } from '../../components/v4/V4Primitives';
import GlobalCommandSearch from '../../components/v4/GlobalCommandSearch';
import AsyncExportDrawer from '../../components/v4/AsyncExportDrawer';
import FirstLoginModeModal from '../../components/v4/FirstLoginModeModal';
import ChangePasswordModal from '../../components/v4/ChangePasswordModal';
import { ActiveTabProvider } from '../../contexts/ActiveTabContext';
import { useSystemModules } from '../../contexts/SystemModulesContext';
import { useI18n } from '../../i18n';
import V4IconRail from './V4IconRail';
import V4Sidebar from './V4Sidebar';
import V4TopBar, { type WarehouseOption } from './V4TopBar';
import V4PageTabs from './V4PageTabs';

function findDomainForPath(domains: readonly RouteConfig[], path: string): RouteConfig | null {
  for (const domain of domains) {
    if (domain.path === path) return domain;
    if (domain.routes?.some((child) => child.path === path)) {
      return domain;
    }
  }
  return domains[0] ?? null;
}

export const V4AppLayout: React.FC = () => {
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [liveExceptionCount, setLiveExceptionCount] = useState(0);
  const [liveUnreadMessagesCount, setLiveUnreadMessagesCount] = useState(0);
  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [exportsOpen, setExportsOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);

  const token = useAuthStore((s) => s.token);
  const refreshToken = useAuthStore((s) => s.refreshToken);
  const user = useAuthStore((s) => s.userInfo);
  const userWarehouseId = useAuthStore((s) => s.warehouseId);
  const mustChangePassword = useAuthStore((s) => s.mustChangePassword);
  const setUserInfo = useAuthStore((s) => s.setUserInfo);
  const setWarehouseId = useAuthStore((s) => s.setWarehouseId);
  const setMustChangePassword = useAuthStore((s) => s.setMustChangePassword);
  const logout = useAuthStore((s) => s.logout);

  const themeMode = useUiStore((s) => s.themeMode);
  const setThemeMode = useUiStore((s) => s.setThemeMode);
  const workspaceMode = useUiStore((s) => s.workspaceMode);
  const setWorkspaceMode = useUiStore((s) => s.setWorkspaceMode);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const toggleSidebarCollapsed = useUiStore((s) => s.toggleSidebarCollapsed);
  const selectedWarehouse = useUiStore((s) => s.selectedWarehouse);
  const selectedWarehouseId = useUiStore((s) => s.selectedWarehouseId);
  const setSelectedWarehouse = useUiStore((s) => s.setSelectedWarehouse);

  const {
    tabs,
    activeKey,
    addTab,
    removeTab,
    setActiveKey,
    closeAll,
    closeOthers,
  } = useTabStore();

  const location = useLocation();
  const navigate = useNavigate();
  const { routeLabel, tr } = useI18n();
  const { isModuleEnabled, loaded: modulesLoaded, setupCompleted } = useSystemModules();
  const role = user?.role;

  const visibleDomains = useMemo(
    () => filterMenuByRole(menuRoutes, role, isModuleEnabled),
    [role, isModuleEnabled]
  );

  const activeDomain = useMemo(
    () => findDomainForPath(visibleDomains, location.pathname),
    [visibleDomains, location.pathname]
  );

  useEffect(() => {
    if (!token) return;
    request
      .get('/auth/me')
      .then((res: unknown) => {
        const me = (res as {
          data?: {
            id?: string;
            name?: string;
            role?: string;
            email?: string;
            warehouseId?: string | null;
            mustChangePassword?: boolean;
          };
        })?.data;
        if (!me?.id) return;
        setUserInfo({
          id: me.id,
          name: me.name ?? '',
          role: me.role ?? '',
          email: me.email ?? useAuthStore.getState().userInfo?.email,
        });
        setWarehouseId(me.warehouseId ?? null);
        setMustChangePassword(Boolean(me.mustChangePassword));
      })
      .catch(() => undefined);

    // Pause staff shell endpoints until mandatory password change completes.
    if (mustChangePassword) {
      return;
    }

    // CUSTOMER accounts are strictly isolated to /portal — never fire staff shell endpoints.
    if (role === 'CUSTOMER') {
      return;
    }

    const loadWarehouses = () => {
      request
        .get('/warehouses')
        .then((res: unknown) => {
          const payload = (res as { data?: WarehouseOption[] })?.data;
          const list = Array.isArray(payload) ? payload : [];
          setWarehouses(list);
          // Keep persisted selectedWarehouseId aligned with selectedWarehouse code
          const curCode = useUiStore.getState().selectedWarehouse;
          if (curCode) {
            const matched = list.find((w) => w.code === curCode);
            useUiStore.getState().setSelectedWarehouse(matched ? matched.code : '', matched ? matched.id : '');
          }
        })
        .catch(() => undefined);
    };

    const loadUnreadMessages = () => {
      request
        .get('/messages/unread-count')
        .then((res: unknown) => {
          const cnt = Number(
            (res as { data?: { unreadMessageCount?: number } })?.data?.unreadMessageCount ?? 0,
          );
          setLiveUnreadMessagesCount(Number.isFinite(cnt) ? cnt : 0);
        })
        .catch(() => undefined);
    };

    loadWarehouses();
    loadUnreadMessages();

    request
      .get('/dashboard/stats')
      .then((res: unknown) => {
        const cnt = Number((res as { data?: { exceptionCount?: number } })?.data?.exceptionCount ?? 0);
        setLiveExceptionCount(Number.isFinite(cnt) ? cnt : 0);
      })
      .catch(() => undefined);

    window.addEventListener('cherry-wms:messages-updated', loadUnreadMessages);
    window.addEventListener('cherry-wms:warehouses-updated', loadWarehouses);
    return () => {
      window.removeEventListener('cherry-wms:messages-updated', loadUnreadMessages);
      window.removeEventListener('cherry-wms:warehouses-updated', loadWarehouses);
    };
  }, [token, role, selectedWarehouseId, mustChangePassword, setUserInfo, setWarehouseId, setMustChangePassword]);

  // Global Ctrl+K / Cmd+K shortcut for alias quick-jump search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const isFloorRoute = location.pathname === '/floor' || location.pathname.startsWith('/floor/');
  const effectiveWorkspaceMode = isFloorRoute ? 'floor' : workspaceMode;

  const handleWorkspaceModeSwitch = (mode: 'floor' | 'ops') => {
    setWorkspaceMode(mode);
    if (mode === 'floor') {
      navigate('/floor');
    } else if (isFloorRoute) {
      navigate(firstLeafPath(visibleDomains) || '/dashboard');
    }
  };

  // Redirect root `/` or unauthorized `/dashboard` to role default landing route
  useEffect(() => {
    if (location.pathname === '/' || location.pathname === '/dashboard') {
      if (location.pathname === '/' && role === 'OPERATOR' && canAccessPath('/floor', role)) {
        setWorkspaceMode('floor');
        navigate('/floor', { replace: true });
        return;
      }
      if (location.pathname === '/' && canAccessPath('/dashboard', role)) {
        navigate('/dashboard', { replace: true });
        return;
      }
      if (!canAccessPath('/dashboard', role)) {
        const first = firstLeafPath(visibleDomains);
        if (first) {
          navigate(first, { replace: true });
        }
      }
    }
  }, [role, location.pathname, visibleDomains, navigate, setWorkspaceMode]);

  // Keep open tabs synchronized with URL
  useEffect(() => {
    const path = location.pathname;
    if (path === '/' || path === '/login') return;
    const currentTabs = useTabStore.getState().tabs;
    const currentActive = useTabStore.getState().activeKey;
    if (currentTabs.find((t) => t.key === path) && currentActive === path) return;
    const title = findRouteNameByPath(path) || 'Dashboard';
    addTab({ key: path, title, path, isModified: false });
  }, [location.pathname, addTab]);

  const openRoute = (targetPath: string, title?: string) => {
    if (!targetPath || targetPath === '/' || targetPath === '/login') return;
    const tabTitle = title || findRouteNameByPath(targetPath) || 'Dashboard';
    addTab({ key: targetPath, title: tabTitle, path: targetPath, isModified: false });
    navigate(targetPath);
  };

  const handleSelectDomain = (domain: RouteConfig) => {
    if (sidebarCollapsed) setSidebarCollapsed(false);
    const visibleLeaves = (domain.routes ?? []).filter((r) => !r.hideInMenu);
    if (visibleLeaves.length > 0 && !visibleLeaves.some((r) => r.path === location.pathname)) {
      openRoute(visibleLeaves[0].path, visibleLeaves[0].name);
    }
  };

  const handleLogout = async () => {
    const authState = useAuthStore.getState();
    try {
      await request.post('/auth/logout', {
        refreshToken: refreshToken ?? undefined,
      });
    } catch {
      // Clear local session regardless
    } finally {
      await clearCurrentUserPdaCache(authState.userInfo?.id, authState.warehouseId);
      logout();
      navigate('/login', { replace: true });
    }
  };

  const handleSelectTab = (key: string) => {
    setActiveKey(key);
    if (key && key !== location.pathname) navigate(key);
  };

  const handleCloseTab = (targetKey: string) => {
    removeTab(targetKey);
    const next = useTabStore.getState();
    navigate(next.activeKey || firstLeafPath(visibleDomains) || '/dashboard');
  };

  const handleCloseOthers = (targetKey: string) => {
    closeOthers(targetKey);
    if (targetKey !== location.pathname) navigate(targetKey);
  };

  const handleCloseAll = () => {
    closeAll();
    navigate(firstLeafPath(visibleDomains) || '/dashboard');
  };

  const boundWarehouse = useMemo(
    () => (userWarehouseId ? warehouses.find((w) => w.id === userWarehouseId) : undefined),
    [userWarehouseId, warehouses]
  );
  const selectedWhObj = useMemo(
    () => (selectedWarehouse ? warehouses.find((w) => w.code === selectedWarehouse) : undefined),
    [selectedWarehouse, warehouses]
  );

  const activeWarehouseLabel = boundWarehouse
    ? `${boundWarehouse.code} · ${boundWarehouse.name}`
    : selectedWhObj
      ? `${selectedWhObj.code} · ${selectedWhObj.name}`
      : warehouses.length > 0
        ? tr(`All Warehouses (${warehouses.length})`, `全仓视图 (${warehouses.length}仓)`)
        : tr('Unassigned Warehouse', '未分配仓库');
  const activeWarehouseCode = boundWarehouse?.code ?? selectedWhObj?.code;

  const activeTab = tabs.find((t) => t.key === activeKey);
  const activeRoutePath = activeTab?.path ?? location.pathname;
  const pageTitle = routeLabel(activeRoutePath, findRouteNameByPath(activeRoutePath) || 'Overview Dashboard');

  const handleSelectWarehouse = (code: string) => {
    const matched = code ? warehouses.find((w) => w.code === code) : undefined;
    setSelectedWarehouse(matched ? matched.code : '', matched ? matched.id : '');
  };

  const renderGuardedRoute = (routePath: string, tabTitle?: string) => {
    if (!canAccessPath(routePath, role)) {
      return <NoPermission />;
    }
    const modKey = findModuleKeyForPath(routePath);
    if (modulesLoaded && modKey && !isModuleEnabled(modKey)) {
      return (
        <div className="v4-card mx-auto mt-10 max-w-[520px] p-8 text-center space-y-3">
          <h2 className="m-0 text-[17px] font-bold text-v4-heading">
            {tr('Feature Module Disabled', '该功能模块已关闭')}
          </h2>
          <p className="m-0 text-[13px] text-v4-muted">
            {tr(
              `This page belongs to the "${modKey}" module which is currently disabled for this workspace.`,
              `当前页面隶属「${modKey}」功能模块，已在系统模块开关中停用。`,
            )}
          </p>
          <div className="pt-2 flex items-center justify-center gap-2.5">
            {role === 'SUPER_ADMIN' && (
              <button
                type="button"
                className="v4-btn-primary h-9 px-4"
                onClick={() => openRoute('/settings/modules', 'Feature Modules')}
              >
                {tr('Open Feature Modules', '前往功能模块开关')}
              </button>
            )}
            <button
              type="button"
              className="v4-btn-ghost h-9 px-4"
              onClick={() => openRoute('/dashboard', 'Overview Dashboard')}
            >
              {tr('Back to Dashboard', '返回运营看板')}
            </button>
          </div>
        </div>
      );
    }

    const element = routeElements[routePath];
    if (!element) {
      return (
        <div className="v4-card p-12 text-center text-v4-muted">
          {tr('Page not found (404)', '页面未找到 404')}
        </div>
      );
    }

    const whKey = boundWarehouse ? boundWarehouse.id : selectedWarehouseId || 'all';
    return (
      <ErrorBoundary scope="tab" tabTitle={tabTitle} resetKey={`${routePath}:${whKey}`}>
        <Suspense
          fallback={
            <div className="flex min-h-[260px] items-center justify-center">
              <Spin size="large" />
            </div>
          }
        >
          <React.Fragment key={whKey}>{element}</React.Fragment>
        </Suspense>
      </ErrorBoundary>
    );
  };

  return (
    <>
      <V4OrbitBackdrop />

      <div className="relative z-10 mx-auto flex h-[100dvh] w-full max-w-[1680px] gap-4 overflow-hidden p-3 lg:p-4">
        {!isFloorRoute && (
          <>
            {/* 78px Grouped Labeled Domain Rail */}
            <V4IconRail
              domains={visibleDomains}
              activeDomainPath={activeDomain?.path ?? null}
              sidebarCollapsed={sidebarCollapsed}
              exceptionCount={liveExceptionCount}
              unreadMessagesCount={liveUnreadMessagesCount}
              userName={user?.name || 'Admin'}
              onToggleSidebar={toggleSidebarCollapsed}
              onSelectDomain={handleSelectDomain}
              onOpenChangePassword={() => setChangePasswordOpen(true)}
              onLogout={handleLogout}
            />

            {/* 240px Collapsible Grouped Module Sidebar */}
            <V4Sidebar
              collapsed={sidebarCollapsed}
              activeDomain={activeDomain}
              activePath={activeRoutePath}
              exceptionCount={liveExceptionCount}
              unreadMessagesCount={liveUnreadMessagesCount}
              userName={user?.name || 'Admin'}
              userRole={role || 'STAFF'}
              onCollapse={toggleSidebarCollapsed}
              onSelectItem={(route) => openRoute(route.path, route.name)}
              onOpenChangePassword={() => setChangePasswordOpen(true)}
              onLogout={handleLogout}
            />
          </>
        )}

        {/* Main Floating Workspace Column */}
        <div className="flex min-w-0 flex-1 flex-col gap-3.5 overflow-hidden">
          <V4TopBar
            pageTitle={pageTitle}
            warehouses={boundWarehouse ? [boundWarehouse] : warehouses}
            activeWarehouseCode={activeWarehouseCode}
            activeWarehouseLabel={activeWarehouseLabel}
            onSelectWarehouse={boundWarehouse ? undefined : handleSelectWarehouse}
            themeMode={themeMode}
            onSetTheme={setThemeMode}
            workspaceMode={role !== 'CUSTOMER' ? effectiveWorkspaceMode : undefined}
            onSetWorkspaceMode={role !== 'CUSTOMER' ? handleWorkspaceModeSwitch : undefined}
            onOpenSearch={role !== 'CUSTOMER' ? () => setSearchOpen(true) : undefined}
            onOpenExports={() => setExportsOpen(true)}
            onOpenQuickModal={() => setQuickModalOpen(true)}
            userName={isFloorRoute ? user?.name || 'Admin' : undefined}
            onOpenChangePassword={isFloorRoute ? () => setChangePasswordOpen(true) : undefined}
            onLogout={isFloorRoute ? handleLogout : undefined}
          />

          {!isFloorRoute && (
            <V4PageTabs
              tabs={tabs}
              activeKey={activeKey}
              onSelectTab={handleSelectTab}
              onCloseTab={handleCloseTab}
              onCloseOthers={handleCloseOthers}
              onCloseAll={handleCloseAll}
            />
          )}

          <main className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden pr-0.5 pb-4">
            {tabs.length > 0 ? (
              tabs.map((tab) => {
                const isCurrent = tab.key === activeKey;
                return (
                  <div key={tab.key} className={isCurrent ? 'block min-h-full' : 'hidden'}>
                    <ActiveTabProvider isActive={isCurrent}>
                      {renderGuardedRoute(tab.path, tab.title)}
                    </ActiveTabProvider>
                  </div>
                );
              })
            ) : (
              <ActiveTabProvider isActive={true}>
                {renderGuardedRoute(activeRoutePath, pageTitle)}
              </ActiveTabProvider>
            )}
          </main>
        </div>
      </div>

      <QuickOrderModal
        open={quickModalOpen}
        onClose={() => setQuickModalOpen(false)}
        onNavigate={openRoute}
      />
      <GlobalCommandSearch
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectPath={(targetPath, title) => {
          if (targetPath.startsWith('/floor')) {
            setWorkspaceMode('floor');
            navigate(targetPath);
          } else {
            setWorkspaceMode('ops');
            openRoute(targetPath, title);
          }
        }}
        onOpenExports={() => setExportsOpen(true)}
      />
      <AsyncExportDrawer open={exportsOpen} onClose={() => setExportsOpen(false)} />
      <FirstLoginModeModal
        open={Boolean(token && !mustChangePassword && role === 'SUPER_ADMIN' && modulesLoaded && !setupCompleted)}
      />
      <ChangePasswordModal
        open={Boolean(token && (mustChangePassword || changePasswordOpen))}
        forced={mustChangePassword}
        onClose={() => setChangePasswordOpen(false)}
        onLogout={handleLogout}
      />
    </>
  );
};

export default V4AppLayout;
