import React, { lazy, Suspense } from 'react';
import { Spin } from 'antd';
import { SystemModulesProvider } from '../contexts/SystemModulesProvider';

const V4AppLayout = lazy(() => import('./v4/V4AppLayout'));

const ShellFallback = (
  <div className="flex min-h-screen items-center justify-center bg-v4-canvas">
    <Spin size="large" />
  </div>
);

const AppLayout: React.FC = () => {
  return (
    <SystemModulesProvider>
      <Suspense fallback={ShellFallback}>
        <V4AppLayout />
      </Suspense>
    </SystemModulesProvider>
  );
};

export default AppLayout;
