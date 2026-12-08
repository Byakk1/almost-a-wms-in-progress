import React, { useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import { Button, Dropdown, Popconfirm } from 'antd';
import { PlusOutlined, ScanOutlined, MoreOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request, { isStaleError } from '../../utils/request';
import Authorized from '../../components/Authorized';
import ReasonModal, { type ReasonValues } from '../../components/ReasonModal';
import { canDoAction, useRole } from '../../router/permissions';
import CreateReceivingModal from './components/CreateReceivingModal';
import { message } from '../../utils/feedback';

type ReceivingStatus =
  | 'PENDING'
  | 'ARRIVED'
  | 'CHECKING'
  | 'RECEIVING'
  | 'COMPLETED'
  | 'PUTAWAY_PENDING'
  | 'PUTAWAY_PARTIAL'
  | 'PUTAWAY_COMPLETED'
  | 'EXCEPTION'
  | 'EXCEPTION_CLOSED';

interface ReceivingItem {
  id: string;
  receivingNo: string;
  customerName: string;
  trackingNo: string;
  expectedQuantity: number;
  actualQuantity: number;
  status: ReceivingStatus;
  storageType?: string;
  createdAt: string;
}

interface RowAction {
  key: string;
  label: string;
  endpoint: string;
  perm?: string; // actionPermissions key; omitted = shown to everyone who sees the row
  danger?: boolean;
}

// Warehouse steps are OPERATOR work; the server refuses them from CUSTOMER_SERVICE,
// who can see this list and report an exception but not move the goods.
const RECEIVE = 'receiving.receive';
// Asks for a reason in a dialog instead of a Popconfirm.
const EXCEPTION: RowAction = { key: 'exception', label: '标记异常', endpoint: 'exception', danger: true };

// Mirrors backend RECEIVING_TRANSITIONS — the subset of actions invokable from the list page.
// Putaway transitions are owned by the putaway page and intentionally excluded here.
const ACTIONS: Partial<Record<ReceivingStatus, RowAction[]>> = {
  PENDING: [
    { key: 'arrive', label: '到货', endpoint: 'arrive', perm: RECEIVE },
    { key: 'check', label: '直接验货', endpoint: 'check', perm: RECEIVE },
    EXCEPTION,
  ],
  ARRIVED: [
    { key: 'check', label: '开始验货', endpoint: 'check', perm: RECEIVE },
    EXCEPTION,
  ],
  CHECKING: [
    // Scanning (POST /receive with {sku,qty}) belongs to the scan page at /inbound/receiving/add.
    // From the list we only expose the exception escape.
    EXCEPTION,
  ],
  RECEIVING: [
    { key: 'complete', label: '完成入库', endpoint: 'complete', perm: RECEIVE },
    EXCEPTION,
  ],
  EXCEPTION: [
    { key: 'check', label: '重新验货', endpoint: 'check', perm: RECEIVE },
    { key: 'close-exception', label: '关闭异常', endpoint: 'close-exception', perm: 'receiving.closeException' },
  ],
};

const ReceivingList: React.FC = () => {
  const actionRef = useRef<ActionType>(null);
  const navigate = useNavigate();
  const [createOpen, setCreateOpen] = useState(false);
  const [exceptionFor, setExceptionFor] = useState<ReceivingItem | null>(null);
  const role = useRole();

  const fetchReceivings = async (params: any) => {
    const { current, pageSize, ...rest } = params || {};
    const res: any = await request.get('/receiving-orders', {
      params: { page: current, pageSize, ...rest },
    });
    return {
      data: res?.data ?? [],
      success: true,
      total: res?.pagination?.total ?? (res?.data?.length ?? 0),
    };
  };

  const runAction = async (id: string, endpoint: string) => {
    try {
      await request.post(`/receiving-orders/${id}/${endpoint}`);
      message.success('操作成功');
      actionRef.current?.reload();
    } catch (err) {
      if (isStaleError(err)) actionRef.current?.reload(); // the interceptor already showed the reason
    }
  };

  const submitException = async ({ text }: ReasonValues) => {
    if (!exceptionFor) return true;
    try {
      await request.post(`/receiving-orders/${exceptionFor.id}/exception`, { reason: text });
      message.success(`${exceptionFor.receivingNo} 已标记异常`);
      actionRef.current?.reload();
      return true;
    } catch (err) {
      if (!isStaleError(err)) return false; // keep what was typed; the interceptor showed why
      actionRef.current?.reload();
      return true;
    }
  };

  const columns: ProColumns<ReceivingItem>[] = [
    {
      title: '收货单号',
      dataIndex: 'receivingNo',
      copyable: true,
      width: 160,
      render: (dom) => <span className="wms-mono font-semibold text-wms-ink">{dom}</span>,
    },
    {
      title: '客户名称',
      dataIndex: 'customerName',
      ellipsis: true,
    },
    {
      title: '物流单号',
      dataIndex: 'trackingNo',
      width: 160,
      render: (dom) => <span className="wms-mono text-wms-ink-secondary">{dom}</span>,
    },
    {
      title: '业务线',
      dataIndex: 'storageType',
      width: 96,
      search: false,
      render: (_, r) => (
        <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] bg-wms-sunken border border-wms-border text-[11px] font-medium text-wms-ink-secondary whitespace-nowrap">
          {r.storageType === 'FBA' ? 'FBA转运' : '一件代发'}
        </span>
      ),
    },
    {
      title: '预期数量',
      dataIndex: 'expectedQuantity',
      width: 100,
      search: false,
      render: (dom) => <span className="wms-mono font-medium">{dom}</span>,
    },
    {
      title: '实收数量',
      dataIndex: 'actualQuantity',
      width: 100,
      search: false,
      render: (dom, row) => (
        <span
          className={`wms-mono font-semibold ${
            row.actualQuantity < row.expectedQuantity ? 'text-wms-picking' : 'text-wms-outbound'
          }`}
        >
          {dom}
        </span>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 120,
      valueEnum: {
        PENDING:           { text: '待到货',     status: 'Default' },
        ARRIVED:           { text: '已到货',     status: 'Default' },
        CHECKING:          { text: '验货中',     status: 'Processing' },
        RECEIVING:         { text: '收货中',     status: 'Processing' },
        COMPLETED:         { text: '收货完成',   status: 'Success' },
        PUTAWAY_PENDING:   { text: '待上架',     status: 'Warning' },
        PUTAWAY_PARTIAL:   { text: '部分上架',   status: 'Warning' },
        PUTAWAY_COMPLETED: { text: '上架完成',   status: 'Success' },
        EXCEPTION:         { text: '异常',       status: 'Error' },
        EXCEPTION_CLOSED:  { text: '异常已关闭', status: 'Default' },
      },
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      valueType: 'dateTime',
      width: 165,
      search: false,
      render: (dom) => <span className="wms-mono text-[12px] text-wms-ink-muted">{dom}</span>,
    },
    {
      title: '操作',
      valueType: 'option',
      width: 220,
      render: (_, row) => {
        const actions = (ACTIONS[row.status] ?? []).filter((a) => !a.perm || canDoAction(a.perm, role));
        const nodes = actions.map((a) => a === EXCEPTION ? (
          <a key={a.key} className="text-wms-exception hover:opacity-80 font-semibold" onClick={() => setExceptionFor(row)}>
            {a.label}
          </a>
        ) : (
          <Popconfirm
            key={a.key}
            title={`确认执行「${a.label}」？`}
            onConfirm={() => runAction(row.id, a.endpoint)}
            okText="确认"
            cancelText="取消"
          >
            <a className={a.danger ? 'text-wms-exception hover:opacity-80 font-semibold' : 'text-wms-accent hover:text-wms-accent-hover font-semibold'}>
              {a.label}
            </a>
          </Popconfirm>
        ));
        nodes.push(
          <a key="view" className="text-wms-ink-secondary hover:text-wms-accent">详情</a>,
          <Dropdown
            key="more"
            menu={{
              items: [{ key: 'print', label: '打印条码' }],
            }}
          >
            <a onClick={(e) => e.preventDefault()} className="text-wms-ink-muted hover:text-wms-ink">
              <MoreOutlined />
            </a>
          </Dropdown>,
        );
        return nodes;
      },
    },
  ];

  return (
    <PageContainer 
      header={{
        title: '收货管理',
        subTitle: '管理入库收货单据，执行扫描入库操作',
      }}
    >
      <ProTable<ReceivingItem>
        columns={columns}
        actionRef={actionRef}
        cardBordered
        request={fetchReceivings}
        rowKey="id"
        rowClassName={(row) => (row.status === 'EXCEPTION' ? 'wms-row-danger' : '')}
        search={{
          labelWidth: 'auto',
          collapsed: false,
        }}
        pagination={{
          pageSize: 10,
          showSizeChanger: true,
        }}
        dateFormatter="string"
        headerTitle="收货单列表"
        toolBarRender={() => [
          <Authorized key="scan" action="receiving.receive">
            <Button icon={<ScanOutlined />} onClick={() => navigate('/inbound/receiving/add')} className="wms-action-outline">
              快速扫码收货
            </Button>
          </Authorized>,
          <Authorized key="create" action="receiving.create">
            <Button icon={<PlusOutlined />} type="primary" onClick={() => setCreateOpen(true)}>
              新建收货单
            </Button>
          </Authorized>,
        ]}
      />
      <CreateReceivingModal open={createOpen} onClose={() => setCreateOpen(false)} onSuccess={() => actionRef.current?.reload()} />
      <ReasonModal
        open={!!exceptionFor}
        title={exceptionFor ? `标记异常 ${exceptionFor.receivingNo}` : '标记异常'}
        label="异常原因"
        required
        onSubmit={submitException}
        onClose={() => setExceptionFor(null)}
      />
    </PageContainer>
  );
};

export default ReceivingList;
