import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
} from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  EyeOutlined,
  InboxOutlined,
  MinusCircleOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import UnclaimedPoolPanel from '../Unclaimed';
import {
  IconPlus,
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

type ReturnStatus = 'EXPECTED' | 'RECEIVED' | 'INSPECTING' | 'COMPLETED' | 'CANCELLED';

interface ReturnRow {
  id: string;
  returnNo: string;
  warehouseId: string;
  warehouseCode?: string | null;
  warehouseName?: string | null;
  customerId: string;
  customerName: string;
  outboundOrderId?: string | null;
  originalOrderNo?: string | null;
  carrier?: string | null;
  trackingNo?: string | null;
  reason?: string | null;
  status: ReturnStatus;
  expectedQty: number;
  receivedQty: number;
  totalWeightKg?: number | null;
  receivedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
}

const STATUS_TONE: Record<ReturnStatus, V4Tone> = {
  EXPECTED: 'primary',
  RECEIVED: 'amber',
  INSPECTING: 'amber',
  COMPLETED: 'green',
  CANCELLED: 'neutral',
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const ReturnManage: React.FC = () => {
  const { tr } = useI18n();
  const canCreate = useCan('return.create');
  const canOperate = useCan('return.operate');
  const canCancel = useCan('return.cancel');

  const [rows, setRows] = useState<ReturnRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [total, setTotal] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sectionTab, setSectionTab] = useState<'rma' | 'unclaimed'>('rma');

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm();
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [customers, setCustomers] = useState<
    Array<{ id: string; customerCode?: string; code?: string; name: string }>
  >([]);
  const [products, setProducts] = useState<
    Array<{ id: string; sku: string; name: string; customerId: string }>
  >([]);
  const [carriers, setCarriers] = useState<string[]>([]);
  const selectedCustomerId = Form.useWatch('customerId', createForm);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailData, setDetailData] = useState<any>(null);

  const [receiveTarget, setReceiveTarget] = useState<any>(null);
  const [receiveForm] = Form.useForm();
  const [receiving, setReceiving] = useState(false);

  const [completeTarget, setCompleteTarget] = useState<any>(null);
  const [completeForm] = Form.useForm();
  const [completing, setCompleting] = useState(false);
  const [locations, setLocations] = useState<
    Array<{ id: string; code: string; zone?: string; status: string }>
  >([]);

  const statusLabel = useCallback(
    (status: ReturnStatus) => {
      switch (status) {
        case 'EXPECTED':
          return tr('Expected', '预报中');
        case 'RECEIVED':
          return tr('Received', '已收货');
        case 'INSPECTING':
          return tr('Inspecting', '质检中');
        case 'COMPLETED':
          return tr('Completed', '已完成');
        case 'CANCELLED':
          return tr('Cancelled', '已取消');
        default:
          return status;
      }
    },
    [tr]
  );

  const copyText = (text: string) => {
    navigator.clipboard?.writeText(text);
    message.success(tr(`Copied ${text}`, `已复制 ${text}`));
  };

  const fetchReturns = useCallback(
    async (p = page, ps = pageSize, st = statusFilter, kw = appliedKeyword) => {
      setLoading(true);
      try {
        const res: any = await request.get('/returns', {
          params: {
            page: p,
            pageSize: ps,
            status: st !== 'ALL' ? st : undefined,
            keyword: kw.trim() || undefined,
          },
        });
        const list: ReturnRow[] = Array.isArray(res?.data) ? res.data : [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        // request.ts interceptor surfaces errors
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, statusFilter, appliedKeyword]
  );

  useEffect(() => {
    void fetchReturns(page, pageSize, statusFilter, appliedKeyword);
  }, [fetchReturns, page, pageSize, statusFilter, appliedKeyword]);

  const reload = () => {
    void fetchReturns(page, pageSize, statusFilter, appliedKeyword);
  };

  const openCreate = async () => {
    setCreateOpen(true);
    try {
      const [whRes, custRes, prodRes, carRes]: any[] = await Promise.all([
        request.get('/warehouses'),
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/products', { params: { pageSize: 200 } }),
        request.get('/outbound-orders/carriers'),
      ]);
      setWarehouses((whRes?.data ?? []).filter((w: any) => w.isActive !== false));
      setCustomers(custRes?.data ?? []);
      setProducts(prodRes?.data ?? []);
      setCarriers(carRes?.data ?? []);
    } catch {
      // request interceptor surfaces errors
    }
  };

  const submitCreate = async () => {
    try {
      const vals = await createForm.validateFields();
      setCreating(true);
      await request.post('/returns', {
        warehouseId: vals.warehouseId,
        customerId: vals.customerId,
        originalOrderNo: vals.originalOrderNo || undefined,
        carrier: vals.carrier || undefined,
        trackingNo: vals.trackingNo || undefined,
        reason: vals.reason || undefined,
        remark: vals.remark || undefined,
        items: (vals.items ?? []).map((it: any) => ({
          productId: it.productId,
          expectedQty: Number(it.expectedQty),
        })),
      });
      message.success(tr('Return forecast created', '退货预报已创建'));
      setCreateOpen(false);
      createForm.resetFields();
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const openDetail = async (id: string) => {
    setDetailOpen(true);
    try {
      const res: any = await request.get(`/returns/${id}`);
      setDetailData(res?.data ?? null);
    } catch {
      setDetailData(null);
    }
  };

  const openReceive = async (row: ReturnRow) => {
    try {
      const res: any = await request.get(`/returns/${row.id}`);
      const d = res?.data;
      if (!d) return;
      setReceiveTarget(d);
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  useEffect(() => {
    if (!receiveTarget) return;
    receiveForm.setFieldsValue({
      totalWeightKg: receiveTarget.totalWeightKg ?? undefined,
      remark: receiveTarget.remark ?? undefined,
      items: (receiveTarget.items ?? []).map((it: any) => ({
        itemId: it.id,
        sku: it.product?.sku,
        productName: it.product?.name,
        expectedQty: it.expectedQty,
        receivedQty: it.expectedQty,
      })),
    });
  }, [receiveTarget, receiveForm]);

  const submitReceive = async () => {
    if (!receiveTarget) return;
    try {
      const vals = await receiveForm.validateFields();
      setReceiving(true);
      await request.post(`/returns/${receiveTarget.id}/receive`, {
        totalWeightKg: vals.totalWeightKg ? Number(vals.totalWeightKg) : undefined,
        remark: vals.remark || undefined,
        items: (vals.items ?? []).map((it: any) => ({
          itemId: it.itemId,
          receivedQty: Number(it.receivedQty),
        })),
      });
      message.success(
        tr(
          `Return order ${receiveTarget.returnNo} received`,
          `退货单 ${receiveTarget.returnNo} 已完成收货`
        )
      );
      setReceiveTarget(null);
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
      if (isStaleError(err)) {
        setReceiveTarget(null);
        reload();
      }
    } finally {
      setReceiving(false);
    }
  };

  const openComplete = async (row: ReturnRow) => {
    try {
      const [retRes, locRes]: any[] = await Promise.all([
        request.get(`/returns/${row.id}`),
        request.get('/locations', { params: { warehouseId: row.warehouseId, pageSize: 200 } }),
      ]);
      const d = retRes?.data;
      if (!d) return;
      setLocations(
        (locRes?.data ?? []).filter((l: any) => l.status !== 'DISABLED' && l.status !== 'RESERVED')
      );
      setCompleteTarget(d);
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  useEffect(() => {
    if (!completeTarget) return;
    completeForm.setFieldsValue({
      remark: completeTarget.remark ?? undefined,
      requireDamagedPhoto: true,
      items: (completeTarget.items ?? [])
        .filter((it: any) => it.receivedQty > 0)
        .map((it: any) => {
          let existingUrls: string[] = [];
          if (typeof it.photoUrlsJson === 'string' && it.photoUrlsJson.trim()) {
            try {
              const parsed = JSON.parse(it.photoUrlsJson);
              if (Array.isArray(parsed)) existingUrls = parsed.map(String);
            } catch {
              existingUrls = [];
            }
          }
          return {
            itemId: it.id,
            sku: it.product?.sku,
            productName: it.product?.name,
            receivedQty: it.receivedQty,
            goodQty: it.goodQty || it.damagedQty || it.scrapQty ? it.goodQty : it.receivedQty,
            damagedQty: it.damagedQty ?? 0,
            scrapQty: it.scrapQty ?? 0,
            goodLocationId: it.goodLocationId ?? undefined,
            damagedLocationId: it.damagedLocationId ?? undefined,
            gradeNote: it.gradeNote ?? undefined,
            photoUrlsText: existingUrls.join('\n'),
          };
        }),
    });
  }, [completeTarget, completeForm]);

  const submitComplete = async () => {
    if (!completeTarget) return;
    try {
      const vals = await completeForm.validateFields();
      for (const it of vals.items ?? []) {
        const sum =
          Number(it.goodQty ?? 0) + Number(it.damagedQty ?? 0) + Number(it.scrapQty ?? 0);
        if (sum !== Number(it.receivedQty)) {
          message.error(
            tr(
              `SKU ${it.sku}: Good + Damaged + Scrap (${sum}) must equal Received Qty (${it.receivedQty})`,
              `SKU ${it.sku} 良品+残品+报废之和（${sum}）必须等于实收数量（${it.receivedQty}）`
            )
          );
          return;
        }
        if (Number(it.goodQty) > 0 && !it.goodLocationId) {
          message.error(
            tr(
              `SKU ${it.sku} has good stock — select a good restock bin`,
              `SKU ${it.sku} 存在良品，请选择良品回库库位`
            )
          );
          return;
        }
        if (Number(it.damagedQty) > 0 && !it.damagedLocationId) {
          message.error(
            tr(
              `SKU ${it.sku} has damaged stock — select a quarantine bin`,
              `SKU ${it.sku} 存在残品，请选择残品隔离库位`
            )
          );
          return;
        }
        const photoUrls = String(it.photoUrlsText ?? '')
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (vals.requireDamagedPhoto && Number(it.damagedQty) > 0 && photoUrls.length === 0) {
          message.error(
            tr(
              `SKU ${it.sku} has damaged stock — at least 1 photo URL is required`,
              `SKU ${it.sku} 存在残品，已开启残品强制留证，请至少填写 1 张破损照片链接`
            )
          );
          return;
        }
      }
      setCompleting(true);
      await request.post(`/returns/${completeTarget.id}/complete`, {
        remark: vals.remark || undefined,
        requireDamagedPhoto: Boolean(vals.requireDamagedPhoto),
        items: (vals.items ?? []).map((it: any) => ({
          itemId: it.itemId,
          goodQty: Number(it.goodQty ?? 0),
          damagedQty: Number(it.damagedQty ?? 0),
          scrapQty: Number(it.scrapQty ?? 0),
          goodLocationId: it.goodLocationId || undefined,
          damagedLocationId: it.damagedLocationId || undefined,
          gradeNote: it.gradeNote || undefined,
          photoUrls: String(it.photoUrlsText ?? '')
            .split(/[\n,]/)
            .map((s: string) => s.trim())
            .filter(Boolean),
        })),
      });
      message.success(
        tr(
          `Return order ${completeTarget.returnNo} QC & restock completed`,
          `退货单 ${completeTarget.returnNo} 已完成质检回库`
        )
      );
      setCompleteTarget(null);
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
      if (isStaleError(err)) {
        setCompleteTarget(null);
        reload();
      }
    } finally {
      setCompleting(false);
    }
  };

  const cancelReturn = async (id: string) => {
    try {
      await request.post(`/returns/${id}/cancel`);
      message.success(tr('Return order cancelled', '退货单已取消'));
      reload();
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  const customerProducts = selectedCustomerId
    ? products.filter((p) => p.customerId === selectedCustomerId)
    : products;

  const columns: V4Column<ReturnRow>[] = [
    {
      key: 'returnNo',
      title: tr('Return #', '退货单号'),
      dataIndex: 'returnNo',
      sortable: true,
      render: (r) => (
        <span className="inline-flex items-center gap-1.5 v4-mono text-[12.5px] font-semibold text-v4-ink">
          <span>{r.returnNo}</span>
          <button
            type="button"
            aria-label={tr('Copy return number', '复制退货单号')}
            onClick={(e) => {
              e.stopPropagation();
              copyText(r.returnNo);
            }}
            className="border-0 bg-transparent p-0.5 text-v4-muted hover:text-v4-primary cursor-pointer"
          >
            <CopyOutlined className="text-[11px]" />
          </button>
        </span>
      ),
    },
    {
      key: 'warehouse',
      title: tr('Warehouse', '仓库'),
      render: (r) => r.warehouseCode || r.warehouseName || '—',
    },
    {
      key: 'customerName',
      title: tr('Customer', '客户'),
      dataIndex: 'customerName',
      sortable: true,
    },
    {
      key: 'originalOrderNo',
      title: tr('Original Order #', '原出库单'),
      dataIndex: 'originalOrderNo',
      render: (r) =>
        r.originalOrderNo ? (
          <span className="inline-flex items-center gap-1.5 v4-mono text-[12.5px] text-v4-ink">
            <span>{r.originalOrderNo}</span>
            <button
              type="button"
              aria-label={tr('Copy original order number', '复制原出库单号')}
              onClick={(e) => {
                e.stopPropagation();
                copyText(r.originalOrderNo!);
              }}
              className="border-0 bg-transparent p-0.5 text-v4-muted hover:text-v4-primary cursor-pointer"
            >
              <CopyOutlined className="text-[11px]" />
            </button>
          </span>
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
    {
      key: 'trackingNo',
      title: tr('Return Tracking #', '退回跟踪号'),
      mono: true,
      render: (r) => (r.trackingNo ? `${r.carrier ?? ''} ${r.trackingNo}`.trim() : '—'),
    },
    {
      key: 'qty',
      title: tr('Qty (Rcv / Exp)', '数量(实收/预报)'),
      align: 'right',
      mono: true,
      render: (r) => `${r.receivedQty} / ${r.expectedQty}`,
    },
    {
      key: 'totalWeightKg',
      title: tr('Weight (kg)', '重量(kg)'),
      align: 'right',
      mono: true,
      render: (r) => (r.totalWeightKg !== null && r.totalWeightKg !== undefined ? r.totalWeightKg : '—'),
    },
    {
      key: 'reason',
      title: tr('Reason', '退货原因'),
      render: (r) => (
        <span className="block max-w-[180px] truncate text-v4-muted" title={r.reason || undefined}>
          {r.reason || '—'}
        </span>
      ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      render: (r) => (
        <V4StatusPill label={statusLabel(r.status)} tone={STATUS_TONE[r.status] ?? 'neutral'} />
      ),
    },
    {
      key: 'createdAt',
      title: tr('Created At', '创建时间'),
      dataIndex: 'createdAt',
      mono: true,
      sortable: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{fmtDate(r.createdAt)}</span>,
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      align: 'right',
      render: (r) => (
        <div
          className="inline-flex flex-wrap items-center justify-end gap-2.5"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => void openDetail(r.id)}
            className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
          >
            <EyeOutlined />
            <span>{tr('Details', '详情')}</span>
          </button>
          {canOperate && r.status === 'EXPECTED' && (
            <button
              type="button"
              onClick={() => void openReceive(r)}
              className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
            >
              <InboxOutlined />
              <span>{tr('Receive', '收货登记')}</span>
            </button>
          )}
          {canOperate && (r.status === 'RECEIVED' || r.status === 'INSPECTING') && (
            <button
              type="button"
              onClick={() => void openComplete(r)}
              className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-green hover:underline cursor-pointer"
            >
              <CheckOutlined />
              <span>{tr('QC & Restock', '质检回库')}</span>
            </button>
          )}
          {canCancel && ['EXPECTED', 'RECEIVED', 'INSPECTING'].includes(r.status) && (
            <Popconfirm
              title={tr(`Cancel return order ${r.returnNo}?`, `确认取消退货单 ${r.returnNo}？`)}
              okText={tr('Confirm', '确认')}
              cancelText={tr('Cancel', '取消')}
              onConfirm={() => void cancelReturn(r.id)}
            >
              <button
                type="button"
                className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-red hover:underline cursor-pointer"
              >
                {tr('Cancel', '取消')}
              </button>
            </Popconfirm>
          )}
        </div>
      ),
    },
  ];

  const detailItemColumns: V4Column<any>[] = [
    { key: 'sku', title: 'SKU', mono: true, render: (it) => it.product?.sku ?? '—' },
    { key: 'name', title: tr('Product', '品名'), render: (it) => it.product?.name ?? '—' },
    { key: 'expectedQty', title: tr('Expected', '预报'), dataIndex: 'expectedQty', align: 'right', mono: true },
    { key: 'receivedQty', title: tr('Received', '实收'), dataIndex: 'receivedQty', align: 'right', mono: true },
    { key: 'goodQty', title: tr('Good', '良品'), dataIndex: 'goodQty', align: 'right', mono: true },
    { key: 'damagedQty', title: tr('Damaged', '残品'), dataIndex: 'damagedQty', align: 'right', mono: true },
    { key: 'scrapQty', title: tr('Scrap', '报废'), dataIndex: 'scrapQty', align: 'right', mono: true },
    { key: 'goodLoc', title: tr('Good Bin', '良品库位'), mono: true, render: (it) => it.goodLocation?.code || '—' },
    { key: 'damagedLoc', title: tr('Damaged Bin', '残品库位'), mono: true, render: (it) => it.damagedLocation?.code || '—' },
    {
      key: 'photos',
      title: tr('Evidence Photos', '留证照片'),
      render: (it) => {
        let urls: string[] = [];
        if (typeof it.photoUrlsJson === 'string' && it.photoUrlsJson.trim()) {
          try {
            const parsed = JSON.parse(it.photoUrlsJson);
            if (Array.isArray(parsed)) urls = parsed.map(String);
          } catch {
            urls = [];
          }
        }
        if (urls.length === 0) return <span className="text-v4-muted">—</span>;
        return (
          <Space size={4} wrap>
            {urls.map((u, idx) => (
              <a
                key={`${u}-${idx}`}
                href={u}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-v4-primary underline"
              >
                {tr(`Photo #${idx + 1}`, `照片#${idx + 1}`)}
              </a>
            ))}
          </Space>
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Returns & Unclaimed Claims', '退件与无主认领中心')}
        subtitle={tr(
          'RMA return grading & restock + Unclaimed parcel pool with dual conversion (Receiving / Return)',
          'RMA 退货质检分级回库 + 无主包裹认领池（支持一键转入库单 / 退件单 / 销毁）'
        )}
        extra={
          <Space>
            <V4Segmented
              value={sectionTab}
              onChange={(v) => setSectionTab(v as 'rma' | 'unclaimed')}
              options={[
                { value: 'rma', label: tr('RMA Returns', 'RMA 退件管理') },
                { value: 'unclaimed', label: tr('Unclaimed Pool', '无主件认领池') },
              ]}
            />
            {canCreate && sectionTab === 'rma' && (
              <button type="button" onClick={() => void openCreate()} className="v4-btn-primary">
                <IconPlus />
                <span>{tr('New Return Forecast', '新建退货预报')}</span>
              </button>
            )}
          </Space>
        }
      />

      {sectionTab === 'unclaimed' ? (
        <V4Card title={tr('Unclaimed Parcels Pool', '无主包裹认领池')}>
          <UnclaimedPoolPanel />
        </V4Card>
      ) : (
      <V4Card
        title={tr('Return Orders', '退货单列表')}
        extra={
          <V4Segmented
            value={statusFilter}
            onChange={(val) => {
              setPage(1);
              setStatusFilter(val);
            }}
            options={[
              { value: 'ALL', label: tr('All', '全部') },
              { value: 'EXPECTED', label: tr('Expected', '预报中') },
              { value: 'RECEIVED', label: tr('Received', '已收货') },
              { value: 'INSPECTING', label: tr('Inspecting', '质检中') },
              { value: 'COMPLETED', label: tr('Completed', '已完成') },
              { value: 'CANCELLED', label: tr('Cancelled', '已取消') },
            ]}
          />
        }
      >
        <V4DataTable
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          onRowClick={(r) => void openDetail(r.id)}
          emptyText={tr('No return orders found', '暂无退货单数据')}
          toolbar={
            <V4FilterBar
              searchValue={keyword}
              onSearchChange={setKeyword}
              onSearchSubmit={() => {
                setPage(1);
                setAppliedKeyword(keyword);
              }}
              searchPlaceholder={tr(
                'Search return #, original order #, tracking #...',
                '搜索退货单号、原出库单号、退回跟踪号…'
              )}
              onReset={() => {
                setKeyword('');
                setAppliedKeyword('');
                setStatusFilter('ALL');
                setPage(1);
              }}
              onRefresh={reload}
              loading={loading}
            />
          }
          pagination={{
            current: page,
            pageSize,
            total,
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
          }}
        />
      </V4Card>
      )}

      <Modal
        title={tr('New Return Forecast', '新建退货预报')}
        open={createOpen}
        onOk={submitCreate}
        okText={tr('Create', '确认创建')}
        cancelText={tr('Cancel', '取消')}
        confirmLoading={creating}
        onCancel={() => setCreateOpen(false)}
        width={680}
        destroyOnHidden
      >
        <Form
          form={createForm}
          layout="vertical"
          preserve={false}
          initialValues={{ items: [{ expectedQty: 1 }] }}
        >
          <Space style={{ width: '100%' }} size={12}>
            <Form.Item
              name="warehouseId"
              label={tr('Receiving Warehouse', '收货仓库')}
              rules={[{ required: true, message: tr('Please select a warehouse', '请选择仓库') }]}
              style={{ width: 220 }}
            >
              <Select
                placeholder={tr('Select warehouse', '选择仓库')}
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
              />
            </Form.Item>
            <Form.Item
              name="customerId"
              label={tr('Customer', '客户')}
              rules={[{ required: true, message: tr('Please select a customer', '请选择客户') }]}
              style={{ width: 240 }}
            >
              <Select
                showSearch
                optionFilterProp="label"
                placeholder={tr('Select customer', '选择客户')}
                options={customers.map((c) => ({
                  value: c.id,
                  label: `${c.customerCode || c.code || ''} · ${c.name}`,
                }))}
                onChange={() => createForm.setFieldValue('items', [{ expectedQty: 1 }])}
              />
            </Form.Item>
            <Form.Item
              name="originalOrderNo"
              label={tr('Original Order #', '原出库单号')}
              style={{ width: 160 }}
            >
              <Input placeholder={tr('Optional', '选填')} />
            </Form.Item>
          </Space>
          <Space style={{ width: '100%' }} size={12}>
            <Form.Item
              name="carrier"
              label={tr('Return Carrier', '退回承运商')}
              style={{ width: 200 }}
            >
              <Select
                allowClear
                showSearch
                placeholder={tr('Select carrier', '选择承运商')}
                options={carriers.map((c) => ({ value: c, label: c }))}
              />
            </Form.Item>
            <Form.Item
              name="trackingNo"
              label={tr('Return Tracking #', '退回跟踪号')}
              style={{ width: 220 }}
            >
              <Input placeholder={tr('Scan or enter tracking #', '扫码或录入跟踪号')} />
            </Form.Item>
            <Form.Item name="reason" label={tr('Return Reason', '退货原因')} style={{ width: 200 }}>
              <Input placeholder={tr('Refused / Invalid address, etc.', '买家拒签/地址错误等')} />
            </Form.Item>
          </Space>
          <Form.List name="items">
            {(fields, { add, remove }) => (
              <div>
                <div className="font-semibold text-[13px] text-v4-heading mb-2">
                  {tr('Return Line Items', '退货商品明细')}
                </div>
                {fields.map(({ key, name, ...rest }) => (
                  <Space key={key} align="baseline" className="flex mb-2">
                    <Form.Item
                      {...rest}
                      name={[name, 'productId']}
                      rules={[{ required: true, message: tr('Please select SKU', '请选择 SKU') }]}
                      style={{ width: 380 }}
                    >
                      <Select
                        showSearch
                        optionFilterProp="label"
                        placeholder={tr('Select SKU', '选择 SKU')}
                        options={customerProducts.map((p) => ({
                          value: p.id,
                          label: `${p.sku} · ${p.name}`,
                        }))}
                      />
                    </Form.Item>
                    <Form.Item
                      {...rest}
                      name={[name, 'expectedQty']}
                      rules={[{ required: true, message: tr('Required', '必填') }]}
                    >
                      <InputNumber min={1} precision={0} placeholder={tr('Qty', '数量')} />
                    </Form.Item>
                    {fields.length > 1 && (
                      <MinusCircleOutlined
                        className="text-v4-red cursor-pointer"
                        onClick={() => remove(name)}
                      />
                    )}
                  </Space>
                ))}
                <Button type="dashed" onClick={() => add({ expectedQty: 1 })} icon={<PlusOutlined />}>
                  {tr('Add Product', '添加商品')}
                </Button>
              </div>
            )}
          </Form.List>
          <Form.Item name="remark" label={tr('Remark', '备注')} className="mt-3">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={
          receiveTarget
            ? tr(`Return Check-in · ${receiveTarget.returnNo}`, `退货收货登记 · ${receiveTarget.returnNo}`)
            : tr('Return Check-in', '退货收货')
        }
        open={!!receiveTarget}
        onOk={submitReceive}
        okText={tr('Confirm Receipt', '确认收货')}
        cancelText={tr('Cancel', '取消')}
        confirmLoading={receiving}
        onCancel={() => setReceiveTarget(null)}
        width={640}
        destroyOnHidden
      >
        <Form form={receiveForm} layout="vertical">
          <Form.Item
            name="totalWeightKg"
            label={tr(
              'Actual Return Package Weight (kg, leave blank to estimate from SKU weight)',
              '退回包裹实际总重 (kg，留空则按商品重量推算)'
            )}
          >
            <InputNumber
              min={0.001}
              precision={3}
              style={{ width: 240 }}
              placeholder={tr('e.g. 1.500', '例如 1.500')}
            />
          </Form.Item>
          <Form.List name="items">
            {(fields) => (
              <Table
                rowKey="name"
                pagination={false}
                size="small"
                dataSource={fields}
                columns={[
                  {
                    title: tr('SKU / Product', 'SKU / 商品'),
                    render: (_: any, field: any) => {
                      const row = receiveForm.getFieldValue(['items', field.name]);
                      return `${row?.sku ?? ''} · ${row?.productName ?? ''}`;
                    },
                  },
                  {
                    title: tr('Expected', '预报数量'),
                    width: 90,
                    render: (_: any, field: any) =>
                      receiveForm.getFieldValue(['items', field.name])?.expectedQty,
                  },
                  {
                    title: tr('Received', '实收数量'),
                    width: 140,
                    render: (_: any, field: any) => {
                      const row = receiveForm.getFieldValue(['items', field.name]);
                      return (
                        <Form.Item
                          name={[field.name, 'receivedQty']}
                          noStyle
                          rules={[{ required: true }]}
                        >
                          <InputNumber min={0} max={row?.expectedQty} precision={0} />
                        </Form.Item>
                      );
                    },
                  },
                ]}
              />
            )}
          </Form.List>
          <Form.Item name="remark" label={tr('Receipt Remark', '收货备注')} className="mt-3">
            <Input maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={
          completeTarget
            ? tr(
                `QC Grading & Restock · ${completeTarget.returnNo}`,
                `质检分级与回库 · ${completeTarget.returnNo}`
              )
            : tr('QC & Restock', '质检回库')
        }
        open={!!completeTarget}
        onOk={submitComplete}
        okText={tr('Complete QC', '确认回库')}
        cancelText={tr('Cancel', '取消')}
        confirmLoading={completing}
        onCancel={() => setCompleteTarget(null)}
        width={1020}
        destroyOnHidden
      >
        <Form form={completeForm} layout="vertical">
          <div className="mb-3 flex items-center justify-between rounded-[12px] bg-v4-elevated border border-v4-border px-3 py-2">
            <div>
              <div className="text-[12px] font-medium text-v4-heading">
                {tr('Require Photo Evidence for Damaged Items', '残品强制拍照留证校验')}
              </div>
              <div className="text-[11px] text-v4-muted">
                {tr(
                  'Blocks QC completion if damagedQty > 0 without at least one photo URL (eliminates claim disputes)',
                  '开启后，残品数量 > 0 时必须上传至少 1 条照片链接，杜绝货主扯皮争议',
                )}
              </div>
            </div>
            <Form.Item name="requireDamagedPhoto" valuePropName="checked" noStyle>
              <Switch />
            </Form.Item>
          </div>
          <Form.List name="items">
            {(fields) => (
              <Table
                rowKey="name"
                pagination={false}
                size="small"
                scroll={{ x: 960 }}
                dataSource={fields}
                columns={[
                  {
                    title: 'SKU',
                    width: 160,
                    render: (_: any, field: any) => {
                      const row = completeForm.getFieldValue(['items', field.name]);
                      return (
                        <div>
                          <div className="v4-mono text-xs font-semibold text-v4-ink">{row?.sku}</div>
                          <div className="text-xs text-v4-muted v4-mono">
                            {tr(`Received ${row?.receivedQty}`, `实收 ${row?.receivedQty} 件`)}
                          </div>
                        </div>
                      );
                    },
                  },
                  {
                    title: tr('Good', '良品'),
                    width: 80,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'goodQty']} noStyle>
                        <InputNumber min={0} precision={0} style={{ width: 65 }} />
                      </Form.Item>
                    ),
                  },
                  {
                    title: tr('Damaged', '残品'),
                    width: 80,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'damagedQty']} noStyle>
                        <InputNumber min={0} precision={0} style={{ width: 65 }} />
                      </Form.Item>
                    ),
                  },
                  {
                    title: tr('Scrap', '报废'),
                    width: 80,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'scrapQty']} noStyle>
                        <InputNumber min={0} precision={0} style={{ width: 65 }} />
                      </Form.Item>
                    ),
                  },
                  {
                    title: tr('Good Restock Bin', '良品回库库位'),
                    width: 170,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'goodLocationId']} noStyle>
                        <Select
                          allowClear
                          showSearch
                          optionFilterProp="label"
                          placeholder={tr('Good bin', '良品库位')}
                          style={{ width: 155 }}
                          options={locations.map((l) => ({
                            value: l.id,
                            label: `${l.code} (${l.status})`,
                          }))}
                        />
                      </Form.Item>
                    ),
                  },
                  {
                    title: tr('Quarantine Bin', '残品隔离库位'),
                    width: 170,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'damagedLocationId']} noStyle>
                        <Select
                          allowClear
                          showSearch
                          optionFilterProp="label"
                          placeholder={tr('Damaged bin', '残品库位')}
                          style={{ width: 155 }}
                          options={locations.map((l) => ({
                            value: l.id,
                            label: `${l.code} (${l.status})`,
                          }))}
                        />
                      </Form.Item>
                    ),
                  },
                  {
                    title: tr('Photo URLs (comma / newline)', '留证照片 URL（换行或逗号分隔）'),
                    width: 210,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'photoUrlsText']} noStyle>
                        <Input.TextArea
                          rows={2}
                          placeholder="https://cdn.example.com/dmg-1.jpg"
                          style={{ width: 195 }}
                        />
                      </Form.Item>
                    ),
                  },
                ]}
              />
            )}
          </Form.List>
          <Form.Item name="remark" label={tr('QC Remark', '质检备注')} className="mt-3">
            <Input maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={
          detailData
            ? tr(`Return Order ${detailData.returnNo}`, `退货单 ${detailData.returnNo}`)
            : tr('Return Order Details', '退货单详情')
        }
        width="min(760px, 100vw)"
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
      >
        {detailData && (
          <div className="flex flex-col gap-5">
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label={tr('Return #', '退货单号')}>
                <span className="v4-mono font-semibold">{detailData.returnNo}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Status', '状态')}>
                <V4StatusPill
                  label={statusLabel(detailData.status)}
                  tone={STATUS_TONE[detailData.status as ReturnStatus] ?? 'neutral'}
                />
              </Descriptions.Item>
              <Descriptions.Item label={tr('Warehouse', '仓库')}>
                {detailData.warehouseCode || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Customer', '客户')}>
                {detailData.customerName}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Original Order #', '原出库单')}>
                <span className="v4-mono">{detailData.originalOrderNo || '—'}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Carrier / Tracking #', '承运/跟踪号')}>
                <span className="v4-mono">
                  {detailData.trackingNo ? `${detailData.carrier ?? ''} ${detailData.trackingNo}` : '—'}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Total Weight (kg)', '总重量(kg)')}>
                {detailData.totalWeightKg ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Return Reason', '退货原因')}>
                {detailData.reason || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Received At', '收货时间')}>
                <span className="v4-mono">{fmtDate(detailData.receivedAt)}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Completed At', '完成时间')}>
                <span className="v4-mono">{fmtDate(detailData.completedAt)}</span>
              </Descriptions.Item>
            </Descriptions>

            <V4DataTable
              rowKey="id"
              dataSource={detailData.items ?? []}
              columns={detailItemColumns}
              emptyText={tr('No return items', '无退货明细')}
            />
          </div>
        )}
      </Drawer>
    </div>
  );
};

export default ReturnManage;
