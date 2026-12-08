import React, { useState } from 'react';
import { ProLayout } from '@ant-design/pro-components';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/auth';
import { menuRoutes, findRouteNameByPath } from '../router/routes';
import { filterMenuByRole, canAccessPath, firstLeafPath } from '../router/permissions';
import { useTabStore } from '../store/tabs';
import { useUiStore } from '../store/ui';
import request from '../utils/request';
import logoSVG from '../assets/logo.svg';
import TabLayout from '../layouts/TabLayout';

export interface LegacyAppLayoutProps {
  readonly className?: string;
}

/**
 * Complete backup of the original Cherry wms ProLayout shell.
 * Restorable in one click from the global UI version switch.
 */
const LegacyAppLayout: React.FC<LegacyAppLayoutProps> = ({ className = '' }) => {
  const [pathname, setPathname] = useState('/dashboard');
  const token = useAuthStore((state) => state.token);
  const refreshToken = useAuthStore((state) => state.refreshToken);
  const user = useAuthStore((state) => state.userInfo);
  const setUserInfo = useAuthStore((state) => state.setUserInfo);
  const setWarehouseId = useAuthStore((state) => state.setWarehouseId);
  const logout = useAuthStore((state) => state.logout);
  const setUiVersion = useUiStore((state) => state.setUiVersion);
  const location = useLocation();
  const navigate = useNavigate();
  const addTab = useTabStore((state) => state.addTab);
  const role = user?.role;

  const visibleRoutes = React.useMemo(() => filterMenuByRole(menuRoutes, role), [role]);

  React.useEffect(() => {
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
        // 401 is handled globally by request.ts interceptor
      });
  }, [token, setUserInfo, setWarehouseId]);

  const handleLogout = async () => {
    try {
      await request.post('/auth/logout', { refreshToken: refreshToken ?? undefined });
    } catch {
      // Clear local session regardless
    } finally {
      logout();
      navigate('/login', { replace: true });
    }
  };

  React.useEffect(() => {
    setPathname(location.pathname);
  }, [location.pathname]);

  React.useEffect(() => {
    if (location.pathname === '/' || location.pathname === '/dashboard') {
      if (!canAccessPath('/dashboard', role)) {
        const first = firstLeafPath(visibleRoutes);
        if (first) {
          setPathname(first);
          navigate(first, { replace: true });
        }
      }
    }
  }, [role, location.pathname, visibleRoutes, navigate]);

  const handleMenuClick = (path: string, name?: string) => {
    setPathname(path);
    if (path !== '/' && path !== '/login') {
      const tabTitle = name || findRouteNameByPath(path) || '新标签页';
      addTab({ key: path, title: tabTitle, path, isModified: false });
    }
    navigate(path);
  };

  return (
    <div
      className={`console-shell ui-legacy ${className}`}
      style={{ height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
    >
      <ProLayout
        title={false}
        logo={
          <div className="flex items-center h-full -ml-[3px] mr-2 gap-2">
            <img
              src={logoSVG}
              alt="Cherry wms"
              className="!h-8 sm:!h-10 !w-auto shrink-0"
              style={{ filter: 'brightness(0) invert(1)' }}
            />
            <span className="text-white font-semibold tracking-tight text-base whitespace-nowrap">
              Cherry wms
            </span>
          </div>
        }
        layout="mix"
        contentWidth="Fluid"
        fixedHeader
        fixSiderbar
        colorPrimary="#E61B2B"
        location={{
          pathname,
        }}
        avatarProps={{
          src:
            user?.avatar ||
            'https://gw.alipayobjects.com/zos/antfincdn/efFD%24IOql2/weixintupian_20170331104822.jpg',
          title: user?.name || 'Admin',
          size: 'small',
        }}
        actionsRender={(props) => {
          if (props.isMobile) return [];
          return [
            <button
              key="switch-modern"
              type="button"
              onClick={() => setUiVersion('modern')}
              className="console-logout"
              style={{
                border: '1px solid rgba(255,255,255,0.45)',
                borderRadius: 4,
                padding: '3px 10px',
                fontSize: 12,
                background: 'rgba(255,255,255,0.14)',
              }}
              title="切换到新版高对比度机能风 UI"
            >
              切换新版机能风 UI
            </button>,
            <button key="logout" type="button" onClick={handleLogout} className="console-logout">
              退出登录
            </button>,
          ];
        }}
        token={{
          header: {
            colorBgHeader: '#E61B2B',
            colorHeaderTitle: '#FFFFFF',
            colorTextRightActionsItem: '#FFFFFF',
            colorTextMenu: '#FFFFFF',
            colorTextMenuSelected: '#FFFFFF',
            colorTextMenuActive: '#FFFFFF',
            colorBgMenuItemSelected: 'rgba(255,255,255,0.18)',
            colorBgMenuItemHover: 'rgba(255,255,255,0.12)',
          },
          sider: {
            colorBgMenuItemSelected: '#FEF3F4',
            colorTextMenuSelected: '#A2121C',
            colorTextMenuItemHover: '#C41522',
          },
        }}
        menuItemRender={(item, dom) => (
          <div
            onClick={() => handleMenuClick(item.path || '/dashboard', item.name)}
            className="cursor-pointer"
          >
            {dom}
          </div>
        )}
        route={{
          routes: visibleRoutes,
        }}
        contentStyle={{ padding: 0, margin: 0, height: 'calc(100vh - 56px)' }}
      >
        <TabLayout />
      </ProLayout>
    </div>
  );
};

export default LegacyAppLayout;
