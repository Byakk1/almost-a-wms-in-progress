import React from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ProColumns } from '@ant-design/pro-components';
import { Tag } from 'antd';
import request from '../../../utils/request';

interface OperationLog {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  beforeData?: unknown;
  afterData?: unknown;
  description?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
  createdAt: string;
}

const ENTITY_TYPE_ENUM = {
  RECEIVING_ORDER: { text: '入库单 (RECEIVING_ORDER)' },
  PUTAWAY_TASK: { text: '上架任务 (PUTAWAY_TASK)' },
  OUTBOUND_ORDER: { text: '出库单 (OUTBOUND_ORDER)' },
  WAVE: { text: '波次 (WAVE)' },
  TRANSIT_ORDER: { text: '中转单 (TRANSIT_ORDER)' },
  BOX: { text: '箱子 (BOX)' },
  INVENTORY: { text: '库存 (INVENTORY)' },
  CUSTOMER: { text: '客户 (CUSTOMER)' },
  PRODUCT: { text: '商品 (PRODUCT)' },
  LOCATION: { text: '库位 (LOCATION)' },
  DICTIONARY: { text: '数据字典 (DICTIONARY)' },
  CustomerBill: { text: '月度账单 (CustomerBill)' },
  RateCard: { text: '价卡 (RateCard)' },
  TaxRate: { text: '税率 (TaxRate)' },
  Surcharge: { text: '附加费 (Surcharge)' },
  STORAGE_SNAPSHOT: { text: '仓储日快照 (STORAGE_SNAPSHOT)' },
  EXCEPTION_CASE: { text: '异常工单 (EXCEPTION_CASE)' },
  USER: { text: '用户与认证 (USER)' },
};

const AuditLog: React.FC = () => {
  const fetchList = async (params: any) => {
    const { current, pageSize, entityType, action, keyword } = params || {};
    const query: Record<string, any> = { page: current, pageSize };
    if (typeof entityType === 'string' && entityType.trim()) query.entityType = entityType.trim();
    if (typeof action === 'string' && action.trim()) query.action = action.trim();
    if (typeof keyword === 'string' && keyword.trim()) query.keyword = keyword.trim();

    const res: any = await request.get('/audit/operations', { params: query });
    return {
      data: res?.data ?? [],
      success: true,
      total: res?.pagination?.total ?? (res?.data?.length ?? 0),
    };
  };

  const columns: ProColumns<OperationLog>[] = [
    {
      title: '关键词',
      dataIndex: 'keyword',
      hideInTable: true,
      fieldProps: { placeholder: '描述 / 操作人邮箱 / 实体ID' },
    },
    { title: '时间', dataIndex: 'createdAt', valueType: 'dateTime', width: 170, hideInSearch: true },
    {
      title: '实体类型',
      dataIndex: 'entityType',
      width: 180,
      valueType: 'select',
      valueEnum: ENTITY_TYPE_ENUM,
    },
    {
      title: '实体 ID',
      dataIndex: 'entityId',
      width: 150,
      ellipsis: true,
      copyable: true,
      hideInSearch: true,
    },
    {
      title: '动作',
      dataIndex: 'action',
      width: 150,
      fieldProps: { placeholder: '如 CREATE / LOGIN / ADJUST' },
      render: (_, r) => <Tag color="geekblue">{r.action}</Tag>,
    },
    { title: '描述', dataIndex: 'description', ellipsis: true, hideInSearch: true, render: (_, r) => r.description || '—' },
    {
      title: '操作人',
      dataIndex: 'operatorName',
      width: 160,
      ellipsis: true,
      hideInSearch: true,
      render: (_, r) => r.operatorName || r.operatorId || '系统',
    },
  ];

  return (
    <PageContainer header={{ title: '操作日志', subTitle: '全局操作审计时间线（按时间倒序）；展开行查看变更前后快照' }}>
      <ProTable<OperationLog>
        columns={columns}
        cardBordered
        request={fetchList}
        rowKey="id"
        search={{ labelWidth: 'auto', defaultCollapsed: false }}
        options={{ reload: true, density: false, setting: false }}
        pagination={{ pageSize: 20, showSizeChanger: true }}
        dateFormatter="string"
        headerTitle="操作记录"
        expandable={{
          expandedRowRender: (record) => (
            <div className="text-xs">
              <div className="mb-1 font-medium text-wms-ink-muted">变更前</div>
              <pre className="wms-mono bg-wms-sunken border border-wms-border text-wms-ink p-2.5 rounded-[4px] overflow-auto max-h-40">
                {record.beforeData ? JSON.stringify(record.beforeData, null, 2) : '—'}
              </pre>
              <div className="mb-1 mt-2 font-medium text-wms-ink-muted">变更后</div>
              <pre className="wms-mono bg-wms-sunken border border-wms-border text-wms-ink p-2.5 rounded-[4px] overflow-auto max-h-40">
                {record.afterData ? JSON.stringify(record.afterData, null, 2) : '—'}
              </pre>
            </div>
          ),
        }}
      />
    </PageContainer>
  );
};

export default AuditLog;
