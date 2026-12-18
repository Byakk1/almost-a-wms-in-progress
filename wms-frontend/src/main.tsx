import React, { useMemo } from 'react';
import ReactDOM from 'react-dom/client';
import { App as AntdApp, ConfigProvider, theme as antdTheme, unstableSetRender } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import App from './App.tsx';
import { FeedbackBridge } from './utils/feedback';
import { useUiStore } from './store/ui';
import { useThemeSync } from './hooks/useThemeSync';
import './index.css';

// React 19 compatibility patch for antd 5 imperative feedback portals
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

const ThemedAppRoot: React.FC = () => {
  const themeMode = useUiStore((s) => s.themeMode);
  const locale = useUiStore((s) => s.locale);

  useThemeSync();

  const antdConfig = useMemo(() => {
    if (themeMode === 'dark') {
      return {
        algorithm: antdTheme.darkAlgorithm,
        token: {
          colorPrimary: '#E6397C',
          colorPrimaryHover: '#F24C8E',
          colorPrimaryActive: '#C92567',
          colorLink: '#E6397C',
          colorInfo: '#F08AB0',
          colorSuccess: '#45B890',
          colorWarning: '#E5A94C',
          colorError: '#E05E68',
          colorTextBase: '#F4F4F6',
          colorBgBase: '#1A1A1D',
          colorBgLayout: '#1A1A1D',
          colorBgContainer: '#242429',
          colorBgElevated: '#2B2B32',
          colorBorder: '#2F2F36',
          colorBorderSecondary: '#2F2F36',
          borderRadius: 12,
          borderRadiusLG: 22,
          borderRadiusSM: 8,
          wireframe: false,
          fontFamily:
            '"Plus Jakarta Sans", "Poppins", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
          fontSize: 13,
        },
        components: {
          Card: { borderRadiusLG: 22 },
          Modal: { borderRadiusLG: 22, contentBg: '#242429', headerBg: '#242429' },
          Drawer: { borderRadiusLG: 22 },
          Table: {
            headerBg: '#2B2B32',
            headerColor: '#9A9AA5',
            rowHoverBg: 'rgba(230, 57, 124, 0.10)',
            borderColor: '#2F2F36',
          },
        },
      };
    }

    // V4 Light Mode (Default: Warm Creamy Off-White #F5EFEA + Deep Navy #122E8A)
    return {
      algorithm: antdTheme.defaultAlgorithm,
      token: {
        colorPrimary: '#122E8A',
        colorPrimaryHover: '#0C226B',
        colorPrimaryActive: '#081850',
        colorLink: '#122E8A',
        colorInfo: '#5C73C4',
        colorSuccess: '#2FA37A',
        colorWarning: '#E8A33D',
        colorError: '#D64550',
        colorTextBase: '#1A2342',
        colorBgLayout: '#F5EFEA',
        colorBgContainer: '#FFFFFF',
        colorBgElevated: '#FFFFFF',
        colorBorder: '#EDE6DF',
        colorBorderSecondary: '#EDE6DF',
        borderRadius: 12,
        borderRadiusLG: 22,
        borderRadiusSM: 8,
        wireframe: false,
        fontFamily:
          '"Plus Jakarta Sans", "Poppins", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
        fontSize: 13,
      },
      components: {
        Card: { borderRadiusLG: 22 },
        Modal: { borderRadiusLG: 22 },
        Drawer: { borderRadiusLG: 22 },
        Table: {
          headerBg: '#FAF7F4',
          headerColor: '#8A8480',
          rowHoverBg: '#E6EAF6',
          borderColor: '#EDE6DF',
        },
      },
    };
  }, [themeMode]);

  return (
    <ConfigProvider locale={locale === 'en' ? enUS : zhCN} theme={antdConfig}>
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

// P0-4: Register lightweight native PWA Service Worker for offline PDA shell resilience
if (typeof window !== 'undefined' && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Non-fatal in non-HTTPS/restricted browser contexts
    });
  });
}
