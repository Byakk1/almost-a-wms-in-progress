import React, { lazy, Suspense } from 'react';
import { Spin } from 'antd';

const V4AppLayout = lazy(() => import('./v4/V4AppLayout'));

const ShellFallback = (
  <div className="flex min-h-screen items-center justify-center bg-v4-canvas">
    <Spin size="large" />
  </div>
);

const AppLayout: React.FC = () => {
  return (
    <Suspense fallback={ShellFallback}>
      <V4AppLayout />
    </Suspense>
  );
};

export default AppLayout;
