import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, Modal, Select, Space, Switch, Table, Tabs, Tag } from 'antd';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { V4Card, V4PageHeader, IconPlus, IconRefresh } from '../../../components/v4';
import { useI18n } from '../../../i18n';
import { useCan } from '../../../router/permissions';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';

interface PrintLogRow {
  id: string;
  docType: string;
  entityType: string;
  entityNo?: string | null;
  trackingNo?: string | null;
  printerName?: string | null;
  format: string;
  reprintCount: number;
  reason?: string | null;
  createdAt: string;
}

interface PrinterRow {
  id: string;
  name: string;
  printerType: string;
  paperSize: string;
  endpoint?: string | null;
  isDefault: boolean;
  isActive: boolean;
  warehouse?: { code: string; name: string };
}

const PrintLogsPage: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const canWritePrinter = useCan('printer.write');

  const [logs, setLogs] = useState<PrintLogRow[]>([]);
  const [printers, setPrinters] = useState<PrinterRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [docType, setDocType] = useState('');
  const [printerModalOpen, setPrinterModalOpen] = useState(false);
  const [editingPrinter, setEditingPrinter] = useState<PrinterRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [logsRes, printersRes] = await Promise.all([
        request.get('/printing/logs', {
          params: { q: q.trim() || undefined, docType: docType || undefined, pageSize: 50 },
        }),
        request.get('/printing/printers', { params: { includeInactive: 'true' } }),
      ]);
      setLogs(Array.isArray((logsRes as any)?.data) ? (logsRes as any).data : []);
      setPrinters(Array.isArray((printersRes as any)?.data) ? (printersRes as any).data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, [q, docType]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSavePrinter = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      if (editingPrinter) {
        await request.put(`/printing/printers/${editingPrinter.id}`, values);
        message.success(tr('Printer updated', '打印机配置已更新'));
      } else {
        await request.post('/printing/printers', values);
        message.success(tr('Printer added', '打印机已新增'));
      }
      setPrinterModalOpen(false);
      await loadAll();
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Print Logs & Printer Settings', '单据与重打日志 · 打印机设置')}
        subtitle={tr(
          'Audit every shipping label & manifest print/reprint and configure warehouse thermal/PDF printers',
          '查看所有面单与交接单打印/重打留痕，配置各仓热敏 ZPL 与浏览器 PDF 打印机',
        )}
        extra={
          <Space>
            <button type="button" onClick={() => navigate('/floor/print')} className="v4-btn-primary">
              {tr('Open Print Station (S11)', '打开打印/补打台 (S11)')}
            </button>
            <button type="button" onClick={loadAll} disabled={loading} className="v4-btn-ghost">
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
          </Space>
        }
      />

      <V4Card>
        <Tabs
          items={[
            {
              key: 'logs',
              label: tr('Reprint Audit Log', '重打单据日志'),
              children: (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-3">
                    <Input
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      onPressEnter={loadAll}
                      placeholder={tr('Search order no / tracking no / printer...', '搜索单号 / 跟踪号 / 打印机…')}
                      style={{ width: 260 }}
                    />
                    <Select
                      value={docType}
                      onChange={(v) => setDocType(v)}
                      style={{ width: 200 }}
                      options={[
                        { value: '', label: tr('All Doc Types', '全部单据类型') },
                        { value: 'SHIPPING_LABEL', label: 'SHIPPING_LABEL' },
                        { value: 'PACKING_SLIP', label: 'PACKING_SLIP' },
                        { value: 'PICK_LIST', label: 'PICK_LIST' },
                        { value: 'SCAN_FORM', label: 'SCAN_FORM' },
                        { value: 'MANIFEST', label: 'MANIFEST' },
                      ]}
                    />
                    <Button onClick={loadAll}>{tr('Search', '查询')}</Button>
                  </div>

                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={logs}
                    pagination={{ pageSize: 20 }}
                    columns={[
                      { title: tr('Doc Type', '单据类型'), dataIndex: 'docType', render: (v: string) => <Tag color="blue">{v}</Tag> },
                      { title: tr('Doc No', '业务单号'), dataIndex: 'entityNo', render: (v?: string) => <span className="font-mono font-semibold">{v || '—'}</span> },
                      { title: tr('Tracking No', '跟踪号'), dataIndex: 'trackingNo', render: (v?: string) => v || '—' },
                      {
                        title: tr('Print #', '打印次数'),
                        dataIndex: 'reprintCount',
                        render: (v: number) => <Tag color={v > 1 ? 'orange' : 'green'}>#{v}</Tag>,
                      },
                      { title: tr('Format', '格式'), dataIndex: 'format' },
                      { title: tr('Printer', '打印机'), dataIndex: 'printerName' },
                      { title: tr('Reprint Reason', '重打原因'), dataIndex: 'reason', render: (v?: string) => v || '—' },
                      { title: tr('Time', '时间'), dataIndex: 'createdAt', render: (v: string) => dayjs(v).format('YYYY-MM-DD HH:mm:ss') },
                    ]}
                  />
                </div>
              ),
            },
            {
              key: 'printers',
              label: tr('Printer Settings', '打印机设置'),
              children: (
                <div className="space-y-3">
                  {canWritePrinter && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPrinter(null);
                          form.resetFields();
                          form.setFieldsValue({ printerType: 'ZPL', paperSize: '4x6', isDefault: false });
                          setPrinterModalOpen(true);
                        }}
                        className="v4-btn-primary"
                      >
                        <IconPlus />
                        <span>{tr('Add Printer', '新增打印机')}</span>
                      </button>
                    </div>
                  )}
                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={printers}
                    pagination={false}
                    columns={[
                      { title: tr('Name', '名称'), dataIndex: 'name', render: (v: string) => <span className="font-semibold">{v}</span> },
                      { title: tr('Type', '类型'), dataIndex: 'printerType', render: (v: string) => <Tag>{v}</Tag> },
                      { title: tr('Paper', '纸张'), dataIndex: 'paperSize' },
                      { title: tr('Endpoint', '连接地址'), dataIndex: 'endpoint', render: (v?: string) => v || 'Browser Local' },
                      { title: tr('Default', '默认'), dataIndex: 'isDefault', render: (v: boolean) => (v ? <Tag color="green">DEFAULT</Tag> : '—') },
                      { title: tr('Active', '启用'), dataIndex: 'isActive', render: (v: boolean) => <Tag color={v ? 'green' : 'default'}>{v ? 'ACTIVE' : 'OFF'}</Tag> },
                      ...(canWritePrinter
                        ? [
                            {
                              title: tr('Action', '操作'),
                              render: (_: unknown, r: PrinterRow) => (
                                <Button
                                  size="small"
                                  onClick={() => {
                                    setEditingPrinter(r);
                                    form.setFieldsValue(r);
                                    setPrinterModalOpen(true);
                                  }}
                                >
                                  {tr('Edit', '编辑')}
                                </Button>
                              ),
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
              ),
            },
          ]}
        />
      </V4Card>

      <Modal
        open={printerModalOpen}
        title={editingPrinter ? tr('Edit Printer', '编辑打印机') : tr('Add Printer', '新增打印机')}
        onCancel={() => setPrinterModalOpen(false)}
        onOk={handleSavePrinter}
        confirmLoading={saving}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label={tr('Printer Name', '打印机名称')} rules={[{ required: true }]}>
            <Input placeholder="Zebra ZP450 - Pack Desk 1" />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="printerType" label={tr('Type', '驱动类型')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'ZPL', label: 'Thermal ZPL' },
                  { value: 'BROWSER_PDF', label: 'Browser PDF' },
                ]}
              />
            </Form.Item>
            <Form.Item name="paperSize" label={tr('Paper Size', '纸张规格')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: '4x6', label: '4x6 Thermal' },
                  { value: 'A4', label: 'A4 Sheet' },
                ]}
              />
            </Form.Item>
          </div>
          <Form.Item name="endpoint" label={tr('Network Endpoint (optional)', '局域网打印地址（可选）')}>
            <Input placeholder="http://192.168.1.50:9100" />
          </Form.Item>
          <Form.Item name="isDefault" label={tr('Set as Default', '设为默认打印机')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default PrintLogsPage;
