import React from 'react';
import { V4Card } from './v4';
import { useI18n } from '../i18n';

const NoPermission: React.FC = () => {
  const { tr } = useI18n();
  return (
    <div className="mx-auto max-w-[520px] py-12">
      <V4Card className="py-10 text-center">
        <div className="text-[42px] font-bold text-v4-heading tabular-nums">403</div>
        <div className="mt-2 text-[15px] font-semibold text-v4-ink">
          {tr('Access Restricted', '无权限访问')}
        </div>
        <p className="mt-1.5 text-[13px] text-v4-muted">
          {tr(
            'Your current role does not have permission to view this page.',
            '抱歉，您当前的角色没有访问该页面的权限。'
          )}
        </p>
      </V4Card>
    </div>
  );
};

export default NoPermission;
