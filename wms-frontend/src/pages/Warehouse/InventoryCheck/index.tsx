import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
} from 'antd';
import {
  CheckCircleOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ProfileOutlined,
  RedoOutlined,
} from '@ant-design/icons';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';

interface StockCountRow {
  id: string;
  countNo: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  type: 'FULL' | 'CYCLE' | 'SPOT';
  blind: boolean;
  isOpening: boolean;
  status: 'DRAFT' | 'COUNTING' | 'REVIEW' | 'APPROVED' | 'CANCELLED';
  thresholdPct: number;
  scopeNote: string | null;
  lineCount: number;
  countedLines: number;
  varianceLines: number | null;
  locationIraPct: number | null;
  skuAccuracyPct: number | null;
  createdBy: string | null;
  approvedBy: string | null;
  createdAt: string;
}

interface StockCountLine {
  id: string;
  locationId: string;
  locationCode: string;
  zone: string | null;
  sku: string;
  productName: string;
  barcode: string | null;
  customerName: string;
  batchNo: string | null;
  snapshotQty: number | null;
  countedQty: number | null;
  recountQty: number | null;
  finalQty: number | null;
  movementSinceStart: number | null;
  varianceQty: number | null;
  status: 'PENDING' | 'COUNTED' | 'RECOUNT_REQUIRED' | 'RECOUNTED' | 'APPROVED';
  note: string | null;
}

interface StockCountDetail extends Omit<StockCountRow, 'lineCount' | 'countedLines' | 'varianceLines'> {
  startedAt: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  remark: string | null;
  accuracy: {
    totalLines: number;
    matchedLines: number;
    totalLocations: number;
    matchedLocations: number;
    locationIraPct: number;
    skuAccuracyPct: number;
  } | null;
  lines: StockCountLine[];
}

interface IraSummary {
  approvedCount: number;
  inProgressCount: number;
  reviewCount: number;
  locationIraPct: number | null;
  skuAccuracyPct: number | null;
}

const STATUS_TAG: Record<StockCountRow['status'], { color: string; text: string }> = {
  DRAFT: { color: 'default', text: '草稿' },
  COUNTING: { color: 'processing', text: '盘点中' },
  REVIEW: { color: 'warning', text: '待审批' },
  APPROVED: { color: 'success', text: '已审批' },
  CANCELLED: { color: 'default', text: '已取消' },
};

const TYPE_TEXT: Record<StockCountRow['type'], string> = {
  FULL: '全盘',
  CYCLE: '循环盘点',
  SPOT: '抽盘',
};

const LINE_STATUS_TAG: Record<StockCountLine['status'], { color: string; text: string }> = {
  PENDING: { color: 'default', text: '待盘点' },
  COUNTED: { color: 'processing', text: '已初盘' },
  RECOUNT_REQUIRED: { color: 'error', text: '需复盘' },
  RECOUNTED: { color: 'blue', text: '已复盘' },
  APPROVED: { color: 'success', text: '已确认' },
};

const InventoryCheckPage: React.FC = () => {
  const actionRef = useRef<ActionType>(null);
  const canCreate = useCan('stockCount.create');
  const canCount = useCan('stockCount.count');
  const canApprove = useCan('stockCount.approve');

  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [ira, setIra] = useState<IraSummary | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();

  const [detail, setDetail] = useState<StockCountDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [qtyEdits, setQtyEdits] = useState<Record<string, number | null>>({});
  const [dirtyLineIds, setDirtyLineIds] = useState<Set<string>>(new Set());
  const [selectedLineIds, setSelectedLineIds] = useState<string[]>([]);
  const [scanCode, setScanCode] = useState('');

  const loadIra = useCallback(async () => {
    try {
      const res: any = await request.get('/stock-counts/ira-summary');
      setIra(res?.data ?? null);
    } catch {
      // handled by request interceptor
    }
  }, []);

  useEffect(() => {
    loadIra();
    request
      .get('/warehouses')
      .then((res: any) => setWarehouses(res?.data ?? []))
      .catch(() => {});
  }, [loadIra]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const res: any = await request.get(`/stock-counts/${id}`);
      const d: StockCountDetail | undefined = res?.data;
      if (!d) return;
      setDetail(d);
      const map: Record<string, number | null> = {};
      for (const l of d.lines ?? []) {
        map[l.id] = l.status === 'RECOUNT_REQUIRED' ? null : (l.finalQty ?? null);
      }
      setQtyEdits(map);
      setDirtyLineIds(new Set());
      setSelectedLineIds([]);
    } catch {
      // handled by request interceptor
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const refreshAll = async (openDetailId?: string) => {
    actionRef.current?.reload();
    await loadIra();
    if (openDetailId) await loadDetail(openDetailId);
  };

  const handleCreate = async () => {
    try {
      const vals = await form.validateFields();
      setCreating(true);
      const res: any = await request.post('/stock-counts', {
        warehouseId: vals.warehouseId,
        type: vals.type,
        blind: vals.blind ?? true,
        isOpening: vals.isOpening ?? false,
        thresholdPct: vals.thresholdPct ?? 5,
        zone: vals.zone?.trim() || undefined,
        scopeNote: vals.scopeNote?.trim() || undefined,
        remark: vals.remark?.trim() || undefined,
      });
      message.success(`盘点单 ${res?.data?.countNo} 创建成功`);
      setCreateOpen(false);
      form.resetFields();
      await refreshAll(res?.data?.id);
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const runAction = async (id: string, action: 'start' | 'submit-review' | 'approve' | 'cancel', label: string) => {
    setSubmitting(true);
    try {
      await request.post(`/stock-counts/${id}/${action}`, {});
      message.success(`${label}成功`);
      await refreshAll(detail?.id === id ? id : undefined);
    } catch {
      // handled by request interceptor
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveCounts = async () => {
    if (!detail) return;
    const items = Object.entries(qtyEdits)
      .filter(
        ([lineId, q]) =>
          dirtyLineIds.has(lineId) &&
          q !== null &&
          q !== undefined &&
          Number.isInteger(Number(q)) &&
          Number(q) >= 0,
      )
      .map(([lineId, q]) => ({ lineId, countedQty: Number(q) }));
    if (items.length === 0) {
      message.warning('请先填写或修改至少 1 条实盘数量');
      return;
    }
    setSubmitting(true);
    try {
      await request.post(`/stock-counts/${detail.id}/count`, { items });
      message.success(`已保存 ${items.length} 条盘点结果`);
      await refreshAll(detail.id);
    } catch {
      // handled by request interceptor
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestRecount = async () => {
    if (!detail || selectedLineIds.length === 0) {
      message.warning('请先勾选需要退回复盘的明细行');
      return;
    }
    setSubmitting(true);
    try {
      await request.post(`/stock-counts/${detail.id}/request-recount`, {
        lineIds: selectedLineIds,
        reason: '差异复核要求复盘',
      });
      message.success(`已退回 ${selectedLineIds.length} 行复盘`);
      await refreshAll(detail.id);
    } catch {
      // handled by request interceptor
    } finally {
      setSubmitting(false);
    }
  };

  const handleScanEnter = () => {
    if (!detail || !scanCode.trim()) return;
    const kw = scanCode.trim().toLowerCase();
    const hit = detail.lines.find(
      (l) =>
        (l.barcode && l.barcode.toLowerCase() === kw) ||
        l.sku.toLowerCase() === kw ||
        l.locationCode.toLowerCase() === kw,
    );
    if (!hit) {
      message.warning(`当前盘点单中未匹配到「${scanCode.trim()}」`);
      return;
    }
    const current = qtyEdits[hit.id] ?? 0;
    setQtyEdits((prev) => ({ ...prev, [hit.id]: current + 1 }));
    setDirtyLineIds((prev) => {
      const next = new Set(prev);
      next.add(hit.id);
      return next;
    });
    message.success(`${hit.locationCode} / ${hit.sku} 实盘 +1（当前 ${current + 1}）`);
    setScanCode('');
  };

  const columns: ProColumns<StockCountRow>[] = [
    { title: '盘点单号', dataIndex: 'countNo', copyable: true, width: 160, search: false },
    {
      title: '仓库',
      dataIndex: 'warehouseId',
      width: 140,
      valueType: 'select',
      fieldProps: {
        options: warehouses.map((w) => ({ label: `${w.code} ${w.name}`, value: w.id })),
      },
      render: (_, r) => `${r.warehouseCode} · ${r.warehouseName}`,
    },
    {
      title: '盘点类型',
      dataIndex: 'type',
      width: 110,
      valueEnum: { FULL: { text: '全盘' }, CYCLE: { text: '循环盘点' }, SPOT: { text: '抽盘' } },
      render: (_, r) => (
        <Space size={4}>
          <span>{TYPE_TEXT[r.type] ?? r.type}</span>
          {r.isOpening && <Tag color="purple">期初</Tag>}
          {r.blind && <Tag>盲盘</Tag>}
        </Space>
      ),
    },
    { title: '范围说明', dataIndex: 'scopeNote', ellipsis: true, search: false, render: (v) => v || '全仓有库存行' },
    {
      title: '进度',
      dataIndex: 'countedLines',
      width: 100,
      search: false,
      render: (_, r) => `${r.countedLines}/${r.lineCount}`,
    },
    {
      title: '差异行数',
      dataIndex: 'varianceLines',
      width: 90,
      search: false,
      render: (_, r) =>
        r.varianceLines !== null && (r.status === 'APPROVED' || !r.blind) ? (
          <Tag color={r.varianceLines === 0 ? 'success' : 'error'}>{r.varianceLines}</Tag>
        ) : (
          '—'
        ),
    },
    {
      title: '库位 IRA',
      dataIndex: 'locationIraPct',
      width: 95,
      search: false,
      render: (_, r) => (r.locationIraPct !== null ? `${r.locationIraPct}%` : '—'),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 95,
      valueEnum: {
        DRAFT: { text: '草稿' },
        COUNTING: { text: '盘点中' },
        REVIEW: { text: '待审批' },
        APPROVED: { text: '已审批' },
        CANCELLED: { text: '已取消' },
      },
      render: (_, r) => {
        const meta = STATUS_TAG[r.status] ?? { color: 'default', text: r.status };
        return <Tag color={meta.color}>{meta.text}</Tag>;
      },
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      width: 165,
      search: false,
      render: (_, r) => new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false }),
    },
    {
      title: '操作',
      valueType: 'option',
      width: 210,
      fixed: 'right',
      render: (_, r) => [
        <a key="view" className="console-primary-action" onClick={() => loadDetail(r.id)}>
          <EyeOutlined /> {r.status === 'COUNTING' ? '录入/查看' : '详情'}
        </a>,
        canCreate && r.status === 'DRAFT' && (
          <a key="start" className="console-primary-action" onClick={() => runAction(r.id, 'start', '开始盘点')}>
            <PlayCircleOutlined /> 开始
          </a>
        ),
        canApprove && r.status === 'REVIEW' && (
          <Popconfirm
            key="approve"
            title="审批通过并更新库存账？"
            description="系统将按实盘结果扣减/调增库存并写入 COUNT 流水。"
            onConfirm={() => runAction(r.id, 'approve', '审批过账')}
          >
            <a className="console-primary-action">
              <CheckCircleOutlined /> 审批
            </a>
          </Popconfirm>
        ),
      ],
    },
  ];

  const lineColumns = [
    { title: '库位', dataIndex: 'locationCode', width: 105 },
    { title: 'SKU', dataIndex: 'sku', width: 130 },
    { title: '商品名称', dataIndex: 'productName', ellipsis: true, width: 160 },
    { title: '货主', dataIndex: 'customerName', width: 130, ellipsis: true },
    { title: '批次', dataIndex: 'batchNo', width: 110, render: (v: string | null) => v || '—' },
    {
      title: '快照数量',
      dataIndex: 'snapshotQty',
      width: 95,
      render: (v: number | null) => (v === null ? <Tag>盲盘隐藏</Tag> : v),
    },
    {
      title: '期间净变动',
      dataIndex: 'movementSinceStart',
      width: 95,
      render: (v: number | null) => (v === null ? '—' : v),
    },
    {
      title: '实盘录入',
      dataIndex: 'finalQty',
      width: 120,
      render: (_: any, row: StockCountLine) =>
        detail?.status === 'COUNTING' && canCount ? (
          <InputNumber
            size="small"
            min={0}
            precision={0}
            style={{ width: 95 }}
            value={qtyEdits[row.id] ?? undefined}
            onChange={(val) => {
              setQtyEdits((prev) => ({ ...prev, [row.id]: val }));
              setDirtyLineIds((prev) => {
                const next = new Set(prev);
                next.add(row.id);
                return next;
              });
            }}
            placeholder="实盘数"
          />
        ) : (
          row.finalQty ?? '—'
        ),
    },
    {
      title: '差异',
      dataIndex: 'varianceQty',
      width: 85,
      render: (v: number | null) => {
        if (v === null) return '—';
        if (v === 0) return <Tag color="success">0</Tag>;
        return <Tag color="error">{v > 0 ? `+${v}` : v}</Tag>;
      },
    },
    {
      title: '行状态',
      dataIndex: 'status',
      width: 90,
      render: (s: StockCountLine['status']) => {
        const m = LINE_STATUS_TAG[s] ?? { color: 'default', text: s };
        return <Tag color={m.color}>{m.text}</Tag>;
      },
    },
  ];

  return (
    <PageContainer
      header={{
        title: '盘点作业台',
        subTitle: '支持全盘 / 循环盘点 / 抽盘、盲盘隔离、期间流水对账、阈值审批与 IRA 统计',
      }}
    >
      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={6} md={5}>
          <Card size="small">
            <Statistic title="近 20 单库位 IRA" value={ira?.locationIraPct ?? '—'} suffix={ira?.locationIraPct !== null ? '%' : undefined} />
          </Card>
        </Col>
        <Col xs={12} sm={6} md={5}>
          <Card size="small">
            <Statistic title="近 20 单 SKU 准确率" value={ira?.skuAccuracyPct ?? '—'} suffix={ira?.skuAccuracyPct !== null ? '%' : undefined} />
          </Card>
        </Col>
        <Col xs={8} sm={4} md={4}>
          <Card size="small">
            <Statistic title="已审批盘点" value={ira?.approvedCount ?? 0} />
          </Card>
        </Col>
        <Col xs={8} sm={4} md={5}>
          <Card size="small">
            <Statistic title="盘点进行中" value={ira?.inProgressCount ?? 0} />
          </Card>
        </Col>
        <Col xs={8} sm={4} md={5}>
          <Card size="small">
            <Statistic title="待主管审批" value={ira?.reviewCount ?? 0} />
          </Card>
        </Col>
      </Row>

      <ProTable<StockCountRow>
        columns={columns}
        actionRef={actionRef}
        cardBordered
        rowKey="id"
        request={async (params) => {
          const res: any = await request.get('/stock-counts', {
            params: {
              page: params.current,
              pageSize: params.pageSize,
              status: params.status,
              type: params.type,
              warehouseId: params.warehouseId,
            },
          });
          return { data: res?.data ?? [], success: true, total: res?.pagination?.total ?? 0 };
        }}
        search={{ labelWidth: 'auto' }}
        scroll={{ x: 1150 }}
        pagination={{ defaultPageSize: 15, showSizeChanger: true }}
        headerTitle={
          <Space>
            <ProfileOutlined />
            <span>盘点任务清单</span>
          </Space>
        }
        toolBarRender={() => [
          canCreate && (
            <Button key="add" type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              新建盘点单
            </Button>
          ),
        ]}
      />

      <Modal
        title="新建盘点单"
        open={createOpen}
        onOk={handleCreate}
        onCancel={() => {
          setCreateOpen(false);
          form.resetFields();
        }}
        confirmLoading={creating}
        okText="创建草稿"
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ type: 'CYCLE', blind: true, isOpening: false, thresholdPct: 5 }}
        >
          <Form.Item name="warehouseId" label="所属仓库" rules={[{ required: true, message: '请选择仓库' }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={warehouses.map((w) => ({ label: `${w.code} ${w.name}`, value: w.id }))}
              placeholder="请选择仓库"
            />
          </Form.Item>
          <Form.Item name="type" label="盘点类型" rules={[{ required: true }]}>
            <Select
              options={[
                { label: '循环盘点 (CYCLE)', value: 'CYCLE' },
                { label: '全盘 (FULL)', value: 'FULL' },
                { label: '动碰抽盘 (SPOT)', value: 'SPOT' },
              ]}
            />
          </Form.Item>
          <Form.Item name="zone" label="限定库区（选填，留空=全仓）">
            <Input placeholder="例如 A" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item name="blind" label="盲盘模式" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="isOpening" label="期初建账盘点" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="thresholdPct" label="审批阈值 (%)" rules={[{ required: true }]}>
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="scopeNote" label="范围备注">
            <Input placeholder="例如：A 类高动销 SKU 周盘" />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        open={!!detail}
        width={1020}
        title={detail ? `盘点单 ${detail.countNo}` : '盘点详情'}
        onClose={() => setDetail(null)}
        loading={detailLoading}
        extra={
          detail && (
            <Space>
              {canCreate && detail.status === 'DRAFT' && (
                <Button type="primary" loading={submitting} onClick={() => runAction(detail.id, 'start', '开始盘点')}>
                  开始盘点
                </Button>
              )}
              {canCount && detail.status === 'COUNTING' && (
                <>
                  <Button loading={submitting} onClick={handleSaveCounts}>
                    保存实盘录入
                  </Button>
                  <Button type="primary" loading={submitting} onClick={() => runAction(detail.id, 'submit-review', '提交审批')}>
                    提交审批
                  </Button>
                </>
              )}
              {canApprove && detail.status === 'REVIEW' && (
                <>
                  <Button icon={<RedoOutlined />} loading={submitting} onClick={handleRequestRecount} disabled={selectedLineIds.length === 0}>
                    退回复盘
                  </Button>
                  <Popconfirm title="确认审批过账？将生成 COUNT 库存流水。" onConfirm={() => runAction(detail.id, 'approve', '审批过账')}>
                    <Button type="primary" loading={submitting}>
                      审批通过
                    </Button>
                  </Popconfirm>
                </>
              )}
              {canApprove && ['DRAFT', 'COUNTING', 'REVIEW'].includes(detail.status) && (
                <Popconfirm title="确认取消该盘点单？" onConfirm={() => runAction(detail.id, 'cancel', '取消盘点单')}>
                  <Button danger loading={submitting}>取消</Button>
                </Popconfirm>
              )}
            </Space>
          )
        }
      >
        {detail && (
          <>
            <Descriptions bordered size="small" column={3} style={{ marginBottom: 16 }}>
              <Descriptions.Item label="仓库">{detail.warehouseCode} {detail.warehouseName}</Descriptions.Item>
              <Descriptions.Item label="类型">{TYPE_TEXT[detail.type]}</Descriptions.Item>
              <Descriptions.Item label="状态">
                <Tag color={STATUS_TAG[detail.status]?.color}>{STATUS_TAG[detail.status]?.text}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="盲盘">{detail.blind ? '是（操作员不可见系统账数）' : '否'}</Descriptions.Item>
              <Descriptions.Item label="期初建账">{detail.isOpening ? '是' : '否'}</Descriptions.Item>
              <Descriptions.Item label="超阈值需超管">{`>${detail.thresholdPct}%`}</Descriptions.Item>
              {detail.accuracy && (
                <>
                  <Descriptions.Item label="库位 IRA">{`${detail.accuracy.locationIraPct}% (${detail.accuracy.matchedLocations}/${detail.accuracy.totalLocations})`}</Descriptions.Item>
                  <Descriptions.Item label="SKU 准确率">{`${detail.accuracy.skuAccuracyPct}%`}</Descriptions.Item>
                  <Descriptions.Item label="审批人">{detail.approvedBy || '—'}</Descriptions.Item>
                </>
              )}
            </Descriptions>

            {detail.status === 'COUNTING' && canCount && (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                message={
                  <Space>
                    <span>扫码快速累加 (+1)：</span>
                    <Input
                      size="small"
                      style={{ width: 260 }}
                      value={scanCode}
                      onChange={(e) => setScanCode(e.target.value)}
                      onPressEnter={handleScanEnter}
                      placeholder="扫条码 / SKU / 库位编码回车"
                    />
                  </Space>
                }
              />
            )}

            <Table<StockCountLine>
              size="small"
              rowKey="id"
              dataSource={detail.lines}
              columns={lineColumns as any}
              pagination={{ pageSize: 20 }}
              scroll={{ x: 960 }}
              rowSelection={
                detail.status === 'REVIEW' && canApprove
                  ? { selectedRowKeys: selectedLineIds, onChange: (keys) => setSelectedLineIds(keys as string[]) }
                  : undefined
              }
            />
          </>
        )}
      </Drawer>
    </PageContainer>
  );
};

export default InventoryCheckPage;
