import React, { lazy, Suspense } from 'react';
import { Spin } from 'antd';
import { useUiStore } from '../store/ui';

const ModernAppLayout = lazy(() => import('./modern/ModernAppLayout'));
const LegacyAppLayout = lazy(() => import('../legacy-ui/LegacyAppLayout'));

export interface AppLayoutProps {
  readonly className?: string;
}

const ShellFallback = (
  <div className="flex min-h-screen items-center justify-center">
    <Spin size="large" />
  </div>
);

/**
 * Top-level shell switcher preserving instant rollback between modern and legacy UI,
 * with lazy chunk loading so unused shells cost zero bytes on initial load.
 */
const AppLayout: React.FC<AppLayoutProps> = ({ className = '' }) => {
  const uiVersion = useUiStore((state) => state.uiVersion);

  return (
    <Suspense fallback={ShellFallback}>
      {uiVersion === 'legacy' ? (
        <LegacyAppLayout className={className} />
      ) : (
        <ModernAppLayout className={className} />
      )}
    </Suspense>
  );
};

export default AppLayout;
