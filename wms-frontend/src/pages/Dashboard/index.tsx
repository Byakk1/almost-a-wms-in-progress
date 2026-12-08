import React, { lazy, Suspense } from 'react';
import { Spin } from 'antd';
import { useUiStore } from '../../store/ui';

const ModernDashboard = lazy(() => import('./ModernDashboard'));
const LegacyDashboard = lazy(() => import('../../legacy-ui/LegacyDashboard'));

export interface DashboardProps {
  readonly className?: string;
}

const Dashboard: React.FC<DashboardProps> = () => {
  const uiVersion = useUiStore((state) => state.uiVersion);

  return (
    <Suspense fallback={<div className="p-8 text-center"><Spin /></div>}>
      {uiVersion === 'legacy' ? <LegacyDashboard /> : <ModernDashboard />}
    </Suspense>
  );
};

export default Dashboard;
