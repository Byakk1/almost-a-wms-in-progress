import React, { useMemo } from 'react';
import ReactDOM from 'react-dom/client';
import { App as AntdApp, ConfigProvider, theme as antdTheme, unstableSetRender } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import App from './App.tsx';
import { FeedbackBridge } from './utils/feedback';
import { useUiStore } from './store/ui';
import { useThemeSync } from './hooks/useThemeSync';
import './index.css';

// antd 5's static APIs (message.*, Modal.confirm, notification.*) mount their own
// React tree through the legacy ReactDOM.render, which React 19 removed — without
// this they render nothing at all (every toast in the app was silent). Same code
// as @ant-design/v5-patch-for-react-19.
type ContainerWithRoot = (Element | DocumentFragment) & { _reactRoot?: ReactDOM.Root };
unstableSetRender((node, container: ContainerWithRoot) => {
  container._reactRoot ||= ReactDOM.createRoot(container);
  const root = container._reactRoot;
  root.render(node);
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    root.unmount();
  };
});

export interface ThemedAppRootProps {
  readonly children?: React.ReactNode;
}

const ThemedAppRoot: React.FC<ThemedAppRootProps> = () => {
  const uiVersion = useUiStore((s) => s.uiVersion);
  const themeMode = useUiStore((s) => s.themeMode);

  useThemeSync();

  const antdConfig = useMemo(() => {
    if (uiVersion === 'legacy') {
      return {
        algorithm: antdTheme.defaultAlgorithm,
        token: {
          colorPrimary: '#E61B2B',
          colorPrimaryHover: '#C41522',
          colorPrimaryActive: '#A2121C',
          colorLink: '#C41522',
          colorInfo: '#1677FF',
          colorSuccess: '#389E0D',
          colorWarning: '#D46B08',
          colorError: '#B42318',
          colorTextBase: '#1B1D21',
          colorBgLayout: '#F3F4F6',
          colorBorder: 'rgba(0,0,0,0.10)',
          colorBorderSecondary: 'rgba(0,0,0,0.06)',
          borderRadius: 8,
          borderRadiusLG: 12,
          borderRadiusSM: 8,
          wireframe: false,
          fontFamily: 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif',
          fontSize: 14,
          lineHeight: 1.625,
          boxShadow: '0 1px 3px rgba(16,24,40,0.06), 0 1px 2px rgba(16,24,40,0.04)',
          boxShadowSecondary:
            '0 4px 8px -2px rgba(16,24,40,0.08), 0 2px 4px -2px rgba(16,24,40,0.04)',
        },
        components: {
          Button: { primaryShadow: '0 1px 2px rgba(16,24,40,0.06)' },
          Layout: { headerBg: '#E61B2B', headerColor: '#FFFFFF', headerHeight: 56 },
          Table: {
            headerBg: '#F8FAFC',
            headerColor: '#43474E',
            rowHoverBg: '#FEF3F4',
            borderColor: 'rgba(0,0,0,0.06)',
          },
          Tag: { defaultBg: '#FEF3F4', defaultColor: '#A2121C' },
          Card: { borderRadiusLG: 12 },
          Modal: { borderRadiusLG: 12 },
          Drawer: { borderRadiusLG: 12 },
        },
      };
    }

    if (themeMode === 'dark') {
      return {
        algorithm: antdTheme.darkAlgorithm,
        token: {
          colorPrimary: '#E6397C',
          colorPrimaryHover: '#CF2B6B',
          colorPrimaryActive: '#B51E5A',
          colorLink: '#E6397C',
          colorInfo: '#22D3EE',
          colorSuccess: '#10B981',
          colorWarning: '#F59E0B',
          colorError: '#E6397C',
          colorTextBase: '#F4F4F6',
          colorBgBase: '#1A1A1D',
          colorBgLayout: '#1A1A1D',
          colorBgContainer: '#232327',
          colorBgElevated: '#232327',
          colorBorder: '#323238',
          colorBorderSecondary: '#323238',
          borderRadius: 4,
          borderRadiusLG: 6,
          borderRadiusSM: 4,
          wireframe: false,
          fontFamily:
            '"Geist", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
          fontSize: 13,
        },
        components: {
          Table: {
            headerBg: '#141417',
            headerColor: '#B4B4BE',
            rowHoverBg: 'rgba(230, 57, 124, 0.12)',
            borderColor: '#323238',
          },
          Card: { borderRadiusLG: 6 },
          Modal: { borderRadiusLG: 6, contentBg: '#232327', headerBg: '#232327' },
          Drawer: { borderRadiusLG: 6 },
        },
      };
    }

    // Modern Light Mode (Default: 污白 #F1DDDF + 茶花红 #E72D48)
    return {
      algorithm: antdTheme.defaultAlgorithm,
      token: {
        colorPrimary: '#E72D48',
        colorPrimaryHover: '#C91E38',
        colorPrimaryActive: '#A6152C',
        colorLink: '#E72D48',
        colorInfo: '#0284C7',
        colorSuccess: '#059669',
        colorWarning: '#D97706',
        colorError: '#E72D48',
        colorTextBase: '#1C191B',
        colorBgLayout: '#F1DDDF',
        colorBgContainer: '#FFFFFF',
        colorBorder: '#DFC3C7',
        colorBorderSecondary: '#EBD6D9',
        borderRadius: 4,
        borderRadiusLG: 6,
        borderRadiusSM: 4,
        wireframe: false,
        fontFamily:
          '"Geist", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
        fontSize: 13,
      },
      components: {
        Table: {
          headerBg: '#FAF0F1',
          headerColor: '#524649',
          rowHoverBg: 'rgba(231, 45, 72, 0.06)',
          borderColor: '#DFC3C7',
        },
        Card: { borderRadiusLG: 6 },
        Modal: { borderRadiusLG: 6 },
        Drawer: { borderRadiusLG: 6 },
      },
    };
  }, [uiVersion, themeMode]);

  return (
    <ConfigProvider locale={zhCN} theme={antdConfig}>
      <AntdApp>
        <FeedbackBridge />
        <App />
      </AntdApp>
    </ConfigProvider>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemedAppRoot />
  </React.StrictMode>
);
