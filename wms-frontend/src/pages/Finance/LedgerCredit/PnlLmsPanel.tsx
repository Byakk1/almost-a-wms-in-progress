import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Input, Select, Space, Table, Tag } from 'antd';
import { DollarOutlined, FallOutlined, RiseOutlined, WarningOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { useI18n } from '../../../i18n';
import { V4KpiCard } from '../../../components/v4';

interface Props {
  mode: 'pnl' | 'lms';
  warehouses: Array<{ id: string; code: string; name: string; hourlyLaborRate?: number }>;
}

const currentPeriod = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

const PnlLmsPanel: React.FC<Props> = ({ mode, warehouses }) => {
  const { tr } = useI18n();
  const [period, setPeriod] = useState(currentPeriod());
  const [warehouseId, setWarehouseId] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [pnlData, setPnlData] = useState<any | null>(null);
  const [lmsData, setLmsData] = useState<any | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = { period: period.trim() || undefined, warehouseId: warehouseId || undefined };
      if (mode === 'pnl') {
        const res: any = await request.get('/finance-ops/customer-pnl', { params });
        setPnlData(res?.data ?? null);
      } else {
        const res: any = await request.get('/finance-ops/lms-leaderboard', { params });
        setLmsData(res?.data ?? null);
      }
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, [mode, period, warehouseId]);

  useEffect(() => {
    void load();
  }, [load]);

  const summary = pnlData?.summary;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Space wrap>
          <Input
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            placeholder="YYYY-MM"
            style={{ width: 120 }}
            className="v4-mono"
          />
          <Select
            allowClear
            placeholder={tr('All Warehouses', '全部仓库')}
            value={warehouseId}
            onChange={setWarehouseId}
            style={{ width: 220 }}
            options={warehouses.map((w) => ({
              value: w.id,
              label: `${w.code} · ${w.name}${w.hourlyLaborRate != null ? ` ($${w.hourlyLaborRate}/h)` : ''}`,
            }))}
          />
          <Button type="primary" loading={loading} onClick={() => void load()}>
            {tr('Refresh', '重新核算')}
          </Button>
        </Space>
        {mode === 'pnl' && summary && (
          <Tag color="blue" className="v4-mono">
            {tr(
              `Standard Labor Rate: $${Number(summary.avgHourlyLaborRate ?? 22).toFixed(2)}/hr`,
              `标准仓内时薪：$${Number(summary.avgHourlyLaborRate ?? 22).toFixed(2)}/h`,
            )}
          </Tag>
        )}
      </div>

      {mode === 'pnl' ? (
        <>
          {Array.isArray(summary?.warnings) && summary.warnings.length > 0 && (
            <Alert
              type="warning"
              showIcon
              message={tr(
                `Accounting notices (${summary.warnings.length}): ${summary.warnings.slice(0, 3).join('; ')}`,
                `核算口径提示（${summary.warnings.length} 项）：${summary.warnings.slice(0, 3).join('；')}`,
              )}
            />
          )}
          {summary && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <V4KpiCard
                icon={<DollarOutlined style={{ fontSize: 20 }} />}
                value={Number(summary.totalRevenue ?? 0).toFixed(2)}
                label={tr('Total Billed Revenue (SELL)', '月度账单总收入')}
                tone="primary"
              />
              <V4KpiCard
                icon={<FallOutlined style={{ fontSize: 20 }} />}
                value={Number(
                  (summary.totalCarrierCost ?? 0) +
                    (summary.totalPackagingCost ?? 0) +
                    (summary.totalLaborCost ?? 0) +
                    (summary.totalClaimsCost ?? 0),
                ).toFixed(2)}
                label={tr('Direct Operating Costs', '直接总成本')}
                subtext={tr('Carrier / Pack / Labor', '尾程 / 包材 / 人工')}
                tone="amber"
              />
              <V4KpiCard
                icon={<RiseOutlined style={{ fontSize: 20 }} />}
                value={Number(summary.totalContributionProfit ?? 0).toFixed(2)}
                label={tr('Real Contribution Profit', '真实贡献毛利')}
                subtext={
                  summary.overallMarginPct != null ? `${Number(summary.overallMarginPct).toFixed(1)}%` : '—'
                }
                tone={Number(summary.totalContributionProfit ?? 0) >= 0 ? 'green' : 'red'}
              />
              <V4KpiCard
                icon={<WarningOutlined style={{ fontSize: 20 }} />}
                value={summary.lossMakingCount ?? 0}
                label={tr('Loss-Making Customers', '亏损预警货主数')}
                tone={(summary.lossMakingCount ?? 0) > 0 ? 'red' : 'neutral'}
              />
            </div>
          )}

          <Table<any>
            rowKey="customerId"
            size="small"
            loading={loading}
            scroll={{ x: 'max-content' }}
            dataSource={pnlData?.rows ?? []}
            columns={[
              {
                title: tr('Customer', '货主'),
                render: (_, r) => (
                  <div>
                    <div className="font-semibold text-v4-heading">
                      {r.customerCode} · {r.customerName}
                    </div>
                    <div className="text-[11px] text-v4-muted">
                      {r.ordersCount} {tr('orders', '单')} · {r.unitsHandled} {tr('units', '件')}
                    </div>
                  </div>
                ),
              },
              {
                title: tr('Revenue (SELL)', '实收账单'),
                dataIndex: 'billedRevenue',
                align: 'right',
                render: (v: number, r) => <span className="v4-mono font-semibold">{v.toFixed(2)} {r.currency}</span>,
              },
              {
                title: tr('Carrier (COST)', '尾程成本'),
                dataIndex: 'carrierActualCost',
                align: 'right',
                render: (v: number, r) => (
                  <div className="v4-mono">
                    <div>{v.toFixed(2)}</div>
                    <div className="text-[10.5px] text-v4-muted">{r.carrierCostSource}</div>
                  </div>
                ),
              },
              {
                title: tr('Packaging', '包材成本'),
                dataIndex: 'packagingCost',
                align: 'right',
                render: (v: number) => <span className="v4-mono">{v.toFixed(2)}</span>,
              },
              {
                title: tr('Labor (hrs / cost)', '归集工时 / 人工成本'),
                align: 'right',
                render: (_, r) => (
                  <span className="v4-mono">
                    {Number(r.laborHours).toFixed(1)}h · {Number(r.laborCost).toFixed(2)}
                  </span>
                ),
              },
              {
                title: tr('Claims', '丢损赔付'),
                dataIndex: 'claimsCost',
                align: 'right',
                render: (v: number) => <span className="v4-mono">{v.toFixed(2)}</span>,
              },
              {
                title: tr('Contribution Profit', '真实贡献毛利'),
                dataIndex: 'contributionProfit',
                align: 'right',
                render: (v: number, r) => (
                  <Tag color={r.isLossMaking ? 'red' : 'green'} className="v4-mono font-bold">
                    {v >= 0 ? '+' : ''}
                    {v.toFixed(2)} {r.marginPct != null ? `(${r.marginPct.toFixed(1)}%)` : ''}
                  </Tag>
                ),
              },
            ]}
          />
        </>
      ) : (
        <div className="space-y-3">
          <Alert
            type="info"
            showIcon
            message={tr(
              'LMS Lite Estimate: Active hours are inferred from distinct clock-hour scan buckets plus VAS minutes and serve as a directional operational benchmark rather than payroll clock-in time.',
              'LMS Lite 估算参考口径：有效工时按“操作日志活跃小时桶 + VAS 分钟数”估算，仅用于班组人效横向对标参考，不直接作为考勤计薪依据。',
            )}
          />
          <Table<any>
          rowKey="operatorId"
          size="small"
          loading={loading}
          scroll={{ x: 'max-content' }}
          dataSource={lmsData?.operators ?? []}
          columns={[
            {
              title: tr('Operator', '操作员'),
              render: (_, r) => (
                <div>
                  <span className="font-semibold text-v4-heading">{r.operatorName}</span>{' '}
                  <Tag>{r.role}</Tag>
                </div>
              ),
            },
            {
              title: tr('UPH (Units/Hr)', '人效 UPH (件/时)'),
              dataIndex: 'uph',
              align: 'right',
              render: (v: number) => <Tag color="blue" className="v4-mono font-bold">{Number(v).toFixed(1)}</Tag>,
            },
            {
              title: tr('LPH (Actions/Hr)', '行效 LPH (单/时)'),
              dataIndex: 'lph',
              align: 'right',
              render: (v: number) => <span className="v4-mono font-semibold">{Number(v).toFixed(1)}</span>,
            },
            {
              title: tr('Units', '处理总件数'),
              dataIndex: 'unitsProcessed',
              align: 'right',
              render: (v: number) => <span className="v4-mono">{v}</span>,
            },
            {
              title: tr('Active Hours', '有效工时'),
              dataIndex: 'activeHours',
              align: 'right',
              render: (v: number) => <span className="v4-mono">{Number(v).toFixed(1)}h</span>,
            },
            {
              title: tr('Task Breakdown (Pick/Pack/Recv/Put/VAS)', '作业结构（拣/打/收/上/VAS分）'),
              render: (_, r) => (
                <span className="v4-mono text-[12px] text-v4-muted">
                  {r.pickActions} / {r.packActions} / {r.receiveActions} / {r.putawayActions} / {r.vasMinutes}m
                </span>
              ),
            },
          ]}
        />
        </div>
      )}
    </div>
  );
};

export default PnlLmsPanel;
