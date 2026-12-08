import React, { useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import { Button, Popconfirm, Space, Tag } from 'antd';
import { SyncOutlined, CheckOutlined, CloseOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useCan } from '../../../router/permissions';

interface ReplenishRow {
  id: string;
  taskNo: string;
  status: string;
  requestedQty: number;
  movedQty: number;
  triggerReason?: string;
  product?: { sku: string; name: string };
  fromLocation?: { code: string };
  toLocation?: { code: string; minQty: number; maxQty: number };
  createdAt: string;
}

const ReplenishmentPage: React.FC = () => {
  const actionRef = useRef<ActionType>(null);
  const [scanning, setScanning] = useState(false);
  const canCancel = useCan('replenishment.cancel');

  const handleScan = async () => {
    setScanning(true);
    try {
      const res: any = await request.post('/replenishment/scan-generate', {});
      const d = res?.data;
      message.success(`扫描 ${d?.scannedPickLocations ?? 0} 个拣货位，生成 ${d?.createdCount ?? 0} 条补货任务`);
      actionRef.current?.reload();
    } finally {
      setScanning(false);
    }
  };

  const handleExecute = async (id: string) => {
    await request.post(`/replenishment/${id}/execute`, {});
    message.success('补货转移已完成并写入双边库存台账');
    actionRef.current?.reload();
  };

  const handleCancel = async (id: string) => {
    await request.post(`/replenishment/${id}/cancel`, {});
    message.success('补货任务已取消');
    actionRef.current?.reload();
  };

  const columns: ProColumns<ReplenishRow>[] = [
    { title: '任务号', dataIndex: 'taskNo', width: 155, copyable: true, search: false },
    {
      title: 'SKU / 商品',
      search: false,
      render: (_, r) => `${r.product?.sku ?? '—'} · ${r.product?.name ?? ''}`,
    },
    {
      title: '移库路径（存储 → 拣货）',
      search: false,
      width: 210,
      render: (_, r) => (
        <Space size={4}>
          <Tag>{r.fromLocation?.code ?? '—'}</Tag>
          <span>→</span>
          <Tag color="blue">{r.toLocation?.code ?? '—'}</Tag>
        </Space>
      ),
    },
    {
      title: '需求 / 实移',
      search: false,
      width: 110,
      render: (_, r) => <span className="wms-mono font-semibold">{r.requestedQty} / {r.movedQty}</span>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      valueEnum: {
        PENDING: { text: '待执行', status: 'Warning' },
        IN_PROGRESS: { text: '执行中', status: 'Processing' },
        COMPLETED: { text: '已完成', status: 'Success' },
        CANCELLED: { text: '已取消', status: 'Default' },
      },
    },
    { title: '触发原因', dataIndex: 'triggerReason', ellipsis: true, search: false },
    {
      title: '操作',
      valueType: 'option',
      width: 150,
      render: (_, r) =>
        r.status === 'PENDING' || r.status === 'IN_PROGRESS'
          ? [
              <Popconfirm key="exec" title="确认从存储位整批移至拣货位？" onConfirm={() => handleExecute(r.id)}>
                <a className="text-wms-accent font-semibold"><CheckOutlined className="mr-1" />执行移库</a>
              </Popconfirm>,
              ...(canCancel
                ? [
                    <Popconfirm key="cancel" title="确认取消该补货任务？" onConfirm={() => handleCancel(r.id)}>
                      <a className="text-wms-exception"><CloseOutlined className="mr-1" />取消</a>
                    </Popconfirm>,
                  ]
                : []),
            ]
          : [],
    },
  ];

  return (
    <PageContainer
      header={{
        title: '动态补货任务',
        subTitle: '扫描拣货位（PICK）低于 minQty 的 SKU，自动从存储位（STORAGE）按 FEFO/FIFO 生成并执行移库补货',
        extra: [
          <Button key="scan" type="primary" icon={<SyncOutlined />} loading={scanning} onClick={handleScan}>
            一键扫描生成补货任务
          </Button>,
        ],
      }}
    >
      <ProTable<ReplenishRow>
        actionRef={actionRef}
        rowKey="id"
        columns={columns}
        search={{ labelWidth: 'auto' }}
        request={async (params) => {
          const res: any = await request.get('/replenishment', {
            params: { page: params.current ?? 1, pageSize: params.pageSize ?? 20, status: params.status || undefined },
          });
          return { data: res?.data ?? [], success: true, total: res?.pagination?.total ?? 0 };
        }}
      />
    </PageContainer>
  );
};

export default ReplenishmentPage;
