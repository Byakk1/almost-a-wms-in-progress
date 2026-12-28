import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, Modal, Select, Space, Switch, Table, Tabs, Tag } from 'antd';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { V4Card, V4PageHeader, IconPlus, IconRefresh } from '../../../components/v4';
import { useI18n } from '../../../i18n';
import { useCan } from '../../../router/permissions';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import {
  loadWorkstationPrintConfig,
  probeLocalPrintAgent,
  probeQzTray,
  saveWorkstationPrintConfig,
  type PrintTransportMode,
  type WorkstationPrintConfig,
} from '../../../utils/silentPrint';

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
  const [wsPrintCfg, setWsPrintCfg] = useState<WorkstationPrintConfig>(() => loadWorkstationPrintConfig());
  const [testingBridge, setTestingBridge] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<{ agent?: string; qz?: string } | null>(null);

  const handleSaveWsPrint = (patch: Partial<WorkstationPrintConfig>) => {
    const next = saveWorkstationPrintConfig(patch);
    setWsPrintCfg(next);
  };

  const handleProbeBridges = async () => {
    setTestingBridge(true);
    try {
      const [agent, qz] = await Promise.all([
        probeLocalPrintAgent(wsPrintCfg.agentUrl),
        probeQzTray(wsPrintCfg.qzWsUrl),
      ]);
      setBridgeStatus({
        agent: agent.reachable
          ? tr(`Connected (v${agent.version ?? '1.0'})`, `已连接 (v${agent.version ?? '1.0'})`)
          : tr(`Offline (${agent.error ?? 'not running'})`, `未运行（${agent.error ?? '不可达'}）`),
        qz: qz.reachable
          ? tr(`Connected (${qz.version ?? 'OK'})`, `已连接 (${qz.version ?? 'OK'})`)
          : tr('Not detected on 8181/8182', '未检测到 QZ Tray (8181/8182)'),
      });
      if (agent.reachable || qz.reachable) {
        message.success(tr('Silent thermal print bridge ready', '静默热敏打印桥接已就绪'));
      } else {
        message.warning(
          tr(
            'No local print bridge detected — will use sandboxed browser fallback until Cherry Print Agent or QZ Tray is started',
            '未检测到本地打印桥接，将回退至沙箱浏览器打印（启动 Cherry Print Agent 或 QZ Tray 后自动启用零弹窗静默打印）',
          ),
        );
      }
    } finally {
      setTestingBridge(false);
    }
  };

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
                <div className="space-y-4">
                  <div className="rounded-xl border border-v4-border bg-v4-elevated/60 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[13.5px] font-bold text-v4-heading">
                          {tr('Workstation Silent Thermal Print Transport (Local Browser)', '本工位静默热敏打印传输通道（本机配置）')}
                        </div>
                        <div className="text-[12px] text-v4-muted">
                          {tr(
                            'Zero-dialog ZPL/PDF printing via Cherry Local Print Agent (node packages/print-agent/index.mjs -> TCP :9100 / OS spooler) or QZ Tray WebSocket.',
                            '支持 Cherry Local Print Agent（直连局域网 TCP :9100 或系统队列，零授权费）与 QZ Tray WebSocket 双通道零弹窗静默打单，未启动时自动回退沙箱浏览器打印。',
                          )}
                        </div>
                      </div>
                      <Button size="small" type="primary" loading={testingBridge} onClick={() => void handleProbeBridges()}>
                        {tr('Test Print Bridges', '检测本机打印通道')}
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                      <Select<PrintTransportMode>
                        value={wsPrintCfg.mode}
                        onChange={(v) => {
                          handleSaveWsPrint({ mode: v });
                          message.success(tr('Workstation print transport saved', '工位打印通道已保存'));
                        }}
                        options={[
                          { value: 'AUTO', label: tr('Auto (Agent → QZ → Browser)', '自动探测（Agent → QZ → 浏览器）') },
                          { value: 'LOCAL_AGENT', label: tr('Cherry Local Print Agent', 'Cherry Local Print Agent') },
                          { value: 'QZ_TRAY', label: 'QZ Tray (WebSocket)' },
                          { value: 'BROWSER', label: tr('Sandboxed Browser Fallback', '仅沙箱浏览器打印') },
                        ]}
                      />
                      <Input
                        value={wsPrintCfg.agentUrl}
                        onChange={(e) => handleSaveWsPrint({ agentUrl: e.target.value })}
                        placeholder="http://127.0.0.1:19100"
                        addonBefore="Agent"
                      />
                      <Input.Password
                        value={wsPrintCfg.agentToken}
                        onChange={(e) => handleSaveWsPrint({ agentToken: e.target.value })}
                        placeholder={tr('Optional Agent Token', '可选 Agent 密钥')}
                      />
                      <Input
                        value={wsPrintCfg.qzWsUrl}
                        onChange={(e) => handleSaveWsPrint({ qzWsUrl: e.target.value })}
                        placeholder="wss://localhost:8181"
                        addonBefore="QZ"
                      />
                    </div>
                    {bridgeStatus && (
                      <div className="flex flex-wrap gap-2 text-[12px]">
                        <Tag color={bridgeStatus.agent?.includes('Connected') || bridgeStatus.agent?.includes('已连接') ? 'green' : 'default'}>
                          Cherry Agent: {bridgeStatus.agent}
                        </Tag>
                        <Tag color={bridgeStatus.qz?.includes('Connected') || bridgeStatus.qz?.includes('已连接') ? 'green' : 'default'}>
                          QZ Tray: {bridgeStatus.qz}
                        </Tag>
                      </div>
                    )}
                  </div>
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
