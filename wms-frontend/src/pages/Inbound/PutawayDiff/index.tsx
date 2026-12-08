import React, { useEffect, useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import { Space, Tag, Modal, Input, Button, Tooltip } from 'antd';
import { ExceptionOutlined, EditOutlined, CheckCircleOutlined, ArrowLeftOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useCan } from '../../../router/permissions';

interface DiffItem {
  id: string;
  caseNo: string;
  taskId: string;
  taskNo: string | null;
  receiptNo: string | null;
  warehouseName: string | null;
  sku: string | null;
  productName: string | null;
  locationCode: string | null;
  expectedQty: number;
  actualPutawayQty: number;
  diffQty: number;
  reason: string;
  status: 'PENDING' | 'RESOLVED';
  exceptionStatus: string;
  resolution: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

const formatTime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
};

const PutawayDiff: React.FC = () => {
  const navigate = useNavigate();
  const canResolve = useCan('putawayDiff.resolve');
  const actionRef = useRef<ActionType>(null);
  const [resolveModal, setResolveModal] = useState<DiffItem | null>(null);
  const [remark, setRemark] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setRemark('');
  }, [resolveModal]);

  const fetchDiffs = async (params: any) => {
    try {
      const res: any = await request.get('/putaway-tasks/diffs', {
        params: {
          page: params.current ?? 1,
          pageSize: params.pageSize ?? 15,
          status: params.status || undefined,
          keyword: params.keyword || undefined,
        },
      });
      return {
        data: res?.data ?? [],
        success: true,
        total: res?.pagination?.total ?? (res?.data?.length ?? 0),
      };
    } catch {
      return { data: [], success: false, total: 0 };
    }
  };

  const handleResolve = async () => {
    if (!resolveModal) return;
    const trimmed = remark.trim();
    if (!trimmed) {
      message.warning('请输入平账核实结果与备注');
      return;
    }
    setSubmitting(true);
    try {
      await request.post(`/putaway-tasks/diffs/${resolveModal.id}/resolve`, {
        resolution: trimmed,
      });
      message.success(`差异工单 ${resolveModal.caseNo} 已核销平账`);
      setResolveModal(null);
      actionRef.current?.reload();
    } catch {
      // request.ts interceptor surfaces backend error message
    } finally {
      setSubmitting(false);
    }
  };

  const columns: ProColumns<DiffItem>[] = [
    {
      title: '关键词',
      dataIndex: 'keyword',
      hideInTable: true,
      fieldProps: { placeholder: '工单号 / 任务号 / 原因' },
    },
    {
      title: '异常工单号',
      dataIndex: 'caseNo',
      copyable: true,
      width: 155,
      search: false,
      render: (dom) => <span className="wms-mono font-semibold text-wms-ink">{dom}</span>,
    },
    {
      title: '上架任务 / 收货单',
      dataIndex: 'taskNo',
      width: 175,
      search: false,
      render: (_, r) => (
        <div className="leading-tight">
          <div className="wms-mono text-xs font-semibold text-wms-ink">{r.taskNo ?? '—'}</div>
          <div className="wms-mono text-[11px] text-wms-ink-muted">{r.receiptNo ?? '—'}</div>
        </div>
      ),
    },
    {
      title: 'SKU / 商品',
      dataIndex: 'sku',
      width: 160,
      search: false,
      render: (_, r) => (
        <div className="leading-tight">
          <div className="wms-mono font-medium text-wms-ink">{r.sku ?? '—'}</div>
          <div className="text-[11px] text-wms-ink-muted truncate max-w-[145px]">{r.productName ?? '—'}</div>
        </div>
      ),
    },
    {
      title: '上架库位',
      dataIndex: 'locationCode',
      width: 105,
      search: false,
      render: (v) => (v ? <Tag className="wms-mono">{v}</Tag> : <span className="text-wms-ink-muted">—</span>),
    },
    {
      title: '应上架',
      dataIndex: 'expectedQty',
      width: 80,
      search: false,
      render: (dom) => <span className="wms-mono">{dom}</span>,
    },
    {
      title: '实上架',
      dataIndex: 'actualPutawayQty',
      width: 80,
      search: false,
      render: (dom) => <span className="wms-mono font-semibold">{dom}</span>,
    },
    {
      title: '差异',
      dataIndex: 'diffQty',
      width: 80,
      search: false,
      render: (v) => {
        const n = Number(v ?? 0);
        return (
          <span className={`wms-mono font-bold ${n > 0 ? 'text-wms-inbound' : 'text-wms-exception'}`}>
            {n > 0 ? `+${n}` : n}
          </span>
        );
      },
    },
    {
      title: '差异说明',
      dataIndex: 'reason',
      ellipsis: true,
      search: false,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 95,
      valueEnum: {
        PENDING: { text: '待复核', status: 'Error' },
        RESOLVED: { text: '已平账', status: 'Success' },
      },
    },
    {
      title: '平账备注',
      dataIndex: 'resolution',
      width: 165,
      ellipsis: true,
      search: false,
      render: (_, r) =>
        r.resolution ? (
          <Tooltip title={`${r.resolution}${r.resolvedBy ? `（${r.resolvedBy}）` : ''}`}>
            <span className="text-xs text-wms-ink-secondary">{r.resolution}</span>
          </Tooltip>
        ) : (
          <span className="text-wms-ink-muted">—</span>
        ),
    },
    {
      title: '发生时间',
      dataIndex: 'createdAt',
      width: 155,
      search: false,
      render: (_, r) => <span className="wms-mono text-[12px] text-wms-ink-muted">{formatTime(r.createdAt)}</span>,
    },
    {
      title: '操作',
      valueType: 'option',
      width: 105,
      render: (_, record) =>
        record.status === 'PENDING' && canResolve
          ? [
              <a
                key="solve"
                className="text-wms-accent font-semibold"
                onClick={() => setResolveModal(record)}
              >
                <EditOutlined className="mr-1" />
                平账核销
              </a>,
            ]
          : [],
    },
  ];

  return (
    <PageContainer
      header={{
        title: '上架差异处理',
        subTitle: '复核差异上架自动生成的数量差异工单（与库存台账实时对齐），由仓管审核平账',
        extra: [
          <Button key="putaway" icon={<ArrowLeftOutlined />} onClick={() => navigate('/inbound/putaway')}>
            返回上架工作台
          </Button>,
        ],
      }}
    >
      <ProTable<DiffItem>
        columns={columns}
        actionRef={actionRef}
        cardBordered
        request={fetchDiffs}
        rowKey="id"
        search={{ labelWidth: 'auto', collapsed: false }}
        pagination={{ pageSize: 15 }}
        headerTitle={
          <Space>
            <ExceptionOutlined className="text-wms-exception" />
            <span>差异复核工单</span>
          </Space>
        }
        rowClassName={(r) => (r.status === 'PENDING' ? 'wms-row-danger' : '')}
      />

      <Modal
        title="上架差异平账核销"
        open={!!resolveModal}
        confirmLoading={submitting}
        onOk={handleResolve}
        onCancel={() => setResolveModal(null)}
        okText="确认核销"
        okButtonProps={{ icon: <CheckCircleOutlined /> }}
      >
        {resolveModal && (
          <div className="mt-4">
            <p className="mb-2">
              工单 <strong>{resolveModal.caseNo}</strong>（任务 <strong>{resolveModal.taskNo ?? '—'}</strong> / 收货单{' '}
              <strong>{resolveModal.receiptNo ?? '—'}</strong>）
            </p>
            <p className="mb-3 text-wms-ink-secondary">
              SKU <strong>{resolveModal.sku ?? '—'}</strong>：计划 {resolveModal.expectedQty}，实收{' '}
              {resolveModal.actualPutawayQty}
            </p>
            <p className="mb-4">
              差异数量：
              <Tag color={resolveModal.diffQty > 0 ? 'blue' : 'red'} className="text-base py-1">
                {resolveModal.diffQty > 0 ? `盘盈 +${resolveModal.diffQty}` : `盘亏 ${resolveModal.diffQty}`}
              </Tag>
            </p>
            <Input.TextArea
              rows={3}
              maxLength={500}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              placeholder="请输入复核结果及平账说明（如：已向客户确认短少并登记理赔）..."
            />
          </div>
        )}
      </Modal>
    </PageContainer>
  );
};

export default PutawayDiff;
