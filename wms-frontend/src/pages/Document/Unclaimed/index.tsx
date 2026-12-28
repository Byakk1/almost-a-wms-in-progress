import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';

interface UnclaimedRow {
  id: string;
  parcelNo: string;
  trackingNo: string;
  carrier?: string | null;
  weightKg?: number | string | null;
  tempLocationCode?: string | null;
  description?: string | null;
  status: string;
  claimedCustomerId?: string | null;
  claimedCustomer?: { code: string; name: string } | null;
  claimNote?: string | null;
  convertedDocType?: string | null;
  convertedDocNo?: string | null;
}

export const UnclaimedPoolPanel: React.FC = () => {
  const { tr } = useI18n();
  const [rows, setRows] = useState<UnclaimedRow[]>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; customerCode?: string; code?: string; name: string }>>([]);
  const [products, setProducts] = useState<Array<{ id: string; sku: string; name: string; customerId: string }>>([]);
  const [loading, setLoading] = useState(false);

  const [claimTarget, setClaimTarget] = useState<UnclaimedRow | null>(null);
  const [convertTarget, setConvertTarget] = useState<{ row: UnclaimedRow; mode: 'receiving' | 'return' } | null>(null);
  const [claimForm] = Form.useForm();
  const [convertForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, cRes, pRes]: any[] = await Promise.all([
        request.get('/unclaimed'),
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/products', { params: { pageSize: 500 } }),
      ]);
      setRows(Array.isArray(uRes?.data) ? uRes.data : []);
      setCustomers(Array.isArray(cRes?.data) ? cRes.data : []);
      setProducts(Array.isArray(pRes?.data) ? pRes.data : []);
    } catch {
      // interceptor handles errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleConfirmClaim = async () => {
    if (!claimTarget) return;
    const v = await claimForm.validateFields();
    await request.post(`/unclaimed/${claimTarget.id}/claim`, v);
    message.success(tr('Claim confirmed', '已确认无主件客户归属'));
    setClaimTarget(null);
    claimForm.resetFields();
    loadAll();
  };

  const handleReject = async (id: string) => {
    await request.post(`/unclaimed/${id}/reject-claim`);
    message.success(tr('Claim rejected, returned to pool', '已驳回认领申请'));
    loadAll();
  };

  const handleConvert = async () => {
    if (!convertTarget) return;
    const v = await convertForm.validateFields();
    const endpoint =
      convertTarget.mode === 'receiving'
        ? `/unclaimed/${convertTarget.row.id}/convert-receiving`
        : `/unclaimed/${convertTarget.row.id}/convert-return`;
    const res: any = await request.post(endpoint, {
      items: [{ productId: v.productId, qty: v.qty }],
      remark: v.remark,
    });
    const docNo =
      convertTarget.mode === 'receiving'
        ? res?.data?.receivingOrder?.receivingNo
        : res?.data?.returnOrder?.returnNo;
    message.success(tr(`Converted to ${docNo}`, `已成功转化为单据 ${docNo}`));
    setConvertTarget(null);
    convertForm.resetFields();
    loadAll();
  };

  const handleDispose = async (id: string) => {
    await request.post(`/unclaimed/${id}/dispose`, { reason: 'Expired unclaimed disposal' });
    message.success(tr('Marked as disposed', '已标记销毁处置'));
    loadAll();
  };

  const customerProducts = convertTarget?.row.claimedCustomerId
    ? products.filter((p) => p.customerId === convertTarget.row.claimedCustomerId)
    : [];

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="small" onClick={loadAll}>{tr('Refresh', '刷新')}</Button>
      </div>
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: tr('Parcel No', '无主单号'), dataIndex: 'parcelNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
          { title: tr('Tracking No', '运单号'), dataIndex: 'trackingNo', render: (v) => <span className="font-mono">{v}</span> },
          { title: tr('Temp Bin', '暂存位'), dataIndex: 'tempLocationCode', render: (v) => v || '—' },
          { title: tr('Description', '外观描述'), dataIndex: 'description', render: (v) => v || '—' },
          {
            title: tr('Claimed Customer', '认领客户'),
            render: (_, r) => r.claimedCustomer ? `${r.claimedCustomer.code} · ${r.claimedCustomer.name}` : '—',
          },
          {
            title: tr('Status', '状态'),
            dataIndex: 'status',
            render: (v: string, r) => (
              <Space size={4}>
                <Tag color={v === 'UNCLAIMED' ? 'orange' : v === 'CLAIM_REQUESTED' ? 'gold' : v === 'CLAIMED' ? 'blue' : v === 'DISPOSED' ? 'default' : 'green'}>
                  {v}
                </Tag>
                {r.convertedDocNo && <span className="font-mono text-[11px]">{r.convertedDocNo}</span>}
              </Space>
            ),
          },
          {
            title: tr('Actions', '操作'),
            render: (_, r) => (
              <Space size="small">
                {(r.status === 'UNCLAIMED' || r.status === 'CLAIM_REQUESTED') && (
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => {
                      setClaimTarget(r);
                      claimForm.setFieldsValue({ customerId: r.claimedCustomerId || undefined, claimNote: r.claimNote || '' });
                    }}
                  >
                    {r.status === 'CLAIM_REQUESTED' ? tr('Approve Claim', '审核通过') : tr('Assign Customer', '指定认领')}
                  </Button>
                )}
                {r.status === 'CLAIM_REQUESTED' && (
                  <Button size="small" onClick={() => handleReject(r.id)}>
                    {tr('Reject', '驳回')}
                  </Button>
                )}
                {r.status === 'CLAIMED' && (
                  <>
                    <Button size="small" type="primary" onClick={() => { setConvertTarget({ row: r, mode: 'receiving' }); convertForm.setFieldsValue({ qty: 1 }); }}>
                      {tr('→ Receiving', '转入库单')}
                    </Button>
                    <Button size="small" onClick={() => { setConvertTarget({ row: r, mode: 'return' }); convertForm.setFieldsValue({ qty: 1 }); }}>
                      {tr('→ Return RMA', '转退件单')}
                    </Button>
                  </>
                )}
                {['UNCLAIMED', 'CLAIM_REQUESTED', 'CLAIMED'].includes(r.status) && (
                  <Popconfirm
                    title={tr('Dispose unclaimed parcel?', '确认销毁该无主包裹？')}
                    description={tr('This action marks the parcel as DISPOSED and cannot be undone.', '确认后包裹将标记为已销毁，无法撤销。')}
                    okText={tr('Confirm Dispose', '确认销毁')}
                    okButtonProps={{ danger: true }}
                    cancelText={tr('Cancel', '取消')}
                    onConfirm={() => handleDispose(r.id)}
                  >
                    <Button size="small" danger>
                      {tr('Dispose', '销毁')}
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Modal
        open={!!claimTarget}
        title={tr(`Confirm Claim — ${claimTarget?.parcelNo ?? ''}`, `确认无主件认领 — ${claimTarget?.parcelNo ?? ''}`)}
        onCancel={() => setClaimTarget(null)}
        onOk={handleConfirmClaim}
      >
        <Form form={claimForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer', '归属客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))} />
          </Form.Item>
          <Form.Item name="claimNote" label={tr('Note', '审核备注')}><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal
        open={!!convertTarget}
        title={
          convertTarget?.mode === 'receiving'
            ? tr(`Convert to Receiving Order — ${convertTarget?.row.parcelNo}`, `转为入库单 — ${convertTarget?.row.parcelNo}`)
            : tr(`Convert to Return Order — ${convertTarget?.row.parcelNo}`, `转为退件单 — ${convertTarget?.row.parcelNo}`)
        }
        onCancel={() => setConvertTarget(null)}
        onOk={handleConvert}
      >
        <Form form={convertForm} layout="vertical">
          <Form.Item name="productId" label={tr('Customer SKU', '归属客户商品')} rules={[{ required: true }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={customerProducts.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))}
            />
          </Form.Item>
          <Form.Item name="qty" label={tr('Quantity', '数量')} rules={[{ required: true }]}>
            <InputNumber min={1} className="w-full" />
          </Form.Item>
          <Form.Item name="remark" label={tr('Remark', '备注')}><Input /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default UnclaimedPoolPanel;
