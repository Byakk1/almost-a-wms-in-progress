import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { V4Card, V4PageHeader, V4StatusPill, IconRefresh, type V4Tone } from '../../components/v4';
import { useI18n } from '../../i18n';
import { canAccessPath, useRole } from '../../router/permissions';
import { useSystemModules, type ToggleableModuleKey } from '../../contexts/SystemModulesContext';
import { useUiStore } from '../../store/ui';
import request from '../../utils/request';

interface StationCard {
  code: string;
  path: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  tone: V4Tone;
  badgeKey?:
    | 'pendingInbound'
    | 'pendingPutaway'
    | 'pendingPick'
    | 'pendingPackSku'
    | 'pendingSignout'
    | 'activeIntercepts'
    | 'pendingBox'
    | 'pendingUnclaimed'
    | 'pendingFbaPack'
    | 'pendingFbaFirstMile';
  moduleKey?: ToggleableModuleKey;
  comingInPhase?: string;
}

interface StationZone {
  zoneKey: string;
  titleZh: string;
  titleEn: string;
  moduleKey?: ToggleableModuleKey;
  cards: StationCard[];
}

const FLOOR_ZONES: StationZone[] = [
  {
    zoneKey: 'inbound',
    titleZh: '1. 入库月台区（Inbound Dock）',
    titleEn: '1. Inbound Dock Zone',
    cards: [
      {
        code: 'S1',
        path: '/inbound/receiving?stage=arrival',
        titleZh: '到仓扫描',
        titleEn: 'Arrival Scan',
        descZh: '运单/箱/托盘签收到仓',
        descEn: 'Scan parcels/pallets on arrival',
        tone: 'green',
        badgeKey: 'pendingInbound',
      },
      {
        code: 'S2',
        path: '/inbound/receiving/add',
        titleZh: '扫码收货（普通/SN）',
        titleEn: 'Receiving Bench',
        descZh: '逐件扫码验货收货与异常登记',
        descEn: 'Scan SKU receiving & exceptions',
        tone: 'green',
      },
      {
        code: 'S3',
        path: '/inbound/putaway',
        titleZh: '上架扫描',
        titleEn: 'Putaway Scan',
        descZh: '扫码确认系统推荐库位上架',
        descEn: 'Confirm putaway to target bin',
        tone: 'amber',
        badgeKey: 'pendingPutaway',
      },
      {
        code: 'S4',
        path: '/floor/unclaimed',
        titleZh: '无主件 / 退件收货',
        titleEn: 'Unclaimed & Returns',
        descZh: '无主包裹拍照登记认领池 / RMA 退件收货',
        descEn: 'Unclaimed parcel intake & RMA receive',
        tone: 'amber',
        badgeKey: 'pendingUnclaimed',
        moduleKey: 'returnsVas',
      },
    ],
  },
  {
    zoneKey: 'dropship',
    titleZh: '2. 一件代发区（Dropship Fulfillment · 物理工位防误扫）',
    titleEn: '2. Dropship Fulfillment Zone',
    cards: [
      {
        code: 'S5',
        path: '/outbound/pick-workbench',
        titleZh: '拣货作业',
        titleEn: 'Pick Workbench',
        descZh: '按单/波次扫码库位与SKU下架',
        descEn: 'Bin-verified picking by order/wave',
        tone: 'primary',
        badgeKey: 'pendingPick',
      },
      {
        code: 'S6',
        path: '/outbound/packing',
        titleZh: '按单打包 / 装箱',
        titleEn: 'Order Packing',
        descZh: '多品单核验、称重测尺寸与多箱装箱',
        descEn: 'Multi-item pack, weigh & carton',
        tone: 'primary',
      },
      {
        code: 'S7',
        path: '/floor/pack-sku',
        titleZh: '按 SKU 打包',
        titleEn: 'Pack by SKU',
        descZh: '爆品单品桌：连续扫SKU极速完单',
        descEn: 'High-speed single-SKU packing desk',
        tone: 'chart2',
        badgeKey: 'pendingPackSku',
      },
      {
        code: 'S8',
        path: '/floor/sort-wall',
        titleZh: '二次分拣（播种墙）',
        titleEn: 'Secondary Sort Wall',
        descZh: '波次播种墙：扫SKU亮格口号分拣',
        descEn: 'Wave put-to-wall cubby sorting',
        tone: 'chart2',
      },
      {
        code: 'S9',
        path: '/outbound/signout',
        titleZh: '出货签出',
        titleEn: 'Order Sign-out',
        descZh: '扫跟踪号签出、批量导入与交接单',
        descEn: 'Scan sign-out, bulk import & Scan Form',
        tone: 'green',
        badgeKey: 'pendingSignout',
      },
      {
        code: 'S10',
        path: '/floor/intercept-hold',
        titleZh: '拦截找货台',
        titleEn: 'Intercept Hold',
        descZh: '高优先级红标队列：扫码核销拦截并回库',
        descEn: 'Scan to confirm physical intercept & restock',
        tone: 'red',
        badgeKey: 'activeIntercepts',
      },
      {
        code: 'S11',
        path: '/floor/print',
        titleZh: '单据打印 / 补打',
        titleEn: 'Print & Reprint',
        descZh: '热敏ZPL/PDF面单与交接单补打留痕',
        descEn: 'Thermal ZPL/PDF printing with reprint audit',
        tone: 'neutral',
      },
    ],
  },
  {
    zoneKey: 'fba',
    titleZh: '3. FBA 作业区（FBA Dedicated Floor · 4 工位全解锁）',
    titleEn: '3. FBA Dedicated Floor Zone',
    moduleKey: 'fbaTransit',
    cards: [
      {
        code: 'S12',
        path: '/floor/fba-pack',
        titleZh: 'FBA 装箱与重测',
        titleEn: 'FBA Pack & Remeasure',
        descZh: 'FBA 订单装箱称重、22.7kg/63.5cm 合规预警与重测',
        descEn: 'FBA carton packing, Amazon compliance & re-check',
        tone: 'chart2',
        badgeKey: 'pendingFbaPack',
      },
      {
        code: 'S13',
        path: '/floor/fba-label',
        titleZh: 'FBA 贴标核验',
        titleEn: 'FBA Labeling',
        descZh: 'FNSKU 商品标与 Amazon 外箱箱唛核验',
        descEn: 'FNSKU & Amazon box label scan',
        tone: 'primary',
      },
      {
        code: 'S14',
        path: '/floor/fba-first-mile',
        titleZh: 'FBA 头程作业',
        titleEn: 'FBA First-Mile',
        descZh: '头程收货 → 装箱贴标 → 头程签出',
        descEn: 'First-mile receive, carton & dispatch',
        tone: 'amber',
        badgeKey: 'pendingFbaFirstMile',
      },
      {
        code: 'S15',
        path: '/floor/fba-last-mile',
        titleZh: 'FBA 尾程作业',
        titleEn: 'FBA Last-Mile',
        descZh: '尾程收货 → 尾程/订单签出扣库存',
        descEn: 'Last-mile receive & FC dispatch',
        tone: 'green',
      },
    ],
  },
  {
    zoneKey: 'transit',
    titleZh: '4. 中转与库内区（Transit & Inventory）',
    titleEn: '4. Transit & Inventory Zone',
    cards: [
      {
        code: 'S16',
        path: '/transit/box-measure',
        titleZh: '中转收货与箱测',
        titleEn: 'Box Measurement',
        descZh: '扫箱号称重测尺寸自动算材积重',
        descEn: 'Weigh & measure cartons for charge weight',
        tone: 'amber',
        badgeKey: 'pendingBox',
        moduleKey: 'fbaTransit',
      },
      {
        code: 'S17',
        path: '/transit/signout',
        titleZh: '中转签出',
        titleEn: 'Transit Sign-out',
        descZh: '扫箱号批量签出发运',
        descEn: 'Scan cartons for transit dispatch',
        tone: 'green',
        moduleKey: 'fbaTransit',
      },
      {
        code: 'S18',
        path: '/pda',
        titleZh: 'PDA 盘点与补货扫码',
        titleEn: 'PDA Count & Replenish',
        descZh: '手持端盲盘计数与动态补货移库',
        descEn: 'Handheld cycle count & replenishment',
        tone: 'primary',
      },
    ],
  },
];

const FloorHub: React.FC = () => {
  const navigate = useNavigate();
  const { tr } = useI18n();
  const role = useRole();
  const { isModuleEnabled } = useSystemModules();
  const setWorkspaceMode = useUiStore((s) => s.setWorkspaceMode);
  const [loading, setLoading] = useState(false);
  const [badges, setBadges] = useState<Record<string, number>>({});

  const loadBadges = useCallback(async () => {
    setLoading(true);
    try {
      const fbaEnabled = isModuleEnabled('fbaTransit');
      const returnsVasEnabled = isModuleEnabled('returnsVas');
      const [statsRes, interceptRes, skuQueueRes, boxRes, unclaimedRes, fbaOrdRes, fbaTrRes] =
        await Promise.allSettled([
          request.get('/dashboard/stats'),
          request.get('/intercepts', { params: { status: 'REQUESTED', pageSize: 1 } }),
          request.get('/outbound-orders/pack-by-sku/queue'),
          fbaEnabled ? request.get('/boxes', { params: { status: 'PENDING', pageSize: 1 } }) : Promise.resolve(null),
          returnsVasEnabled ? request.get('/unclaimed', { params: { status: 'UNCLAIMED' } }) : Promise.resolve(null),
          fbaEnabled ? request.get('/fba/orders', { params: { status: 'PICKED' } }) : Promise.resolve(null),
          fbaEnabled ? request.get('/fba/transfers', { params: { status: 'PENDING' } }) : Promise.resolve(null),
        ]);

      const next: Record<string, number> = {};
      if (statsRes.status === 'fulfilled') {
        const d = (statsRes.value as any)?.data;
        next.pendingInbound = Number(d?.pendingInbound ?? d?.pendingOrders ?? 0);
        next.pendingPutaway = Number(d?.pendingPutaway ?? 0);
        next.pendingPick = Number(d?.pendingPick ?? d?.pendingOutbound ?? 0);
        next.pendingSignout = Number(d?.pendingSignout ?? 0);
      }
      if (interceptRes.status === 'fulfilled') {
        next.activeIntercepts = Number((interceptRes.value as any)?.pagination?.total ?? 0);
      }
      if (skuQueueRes.status === 'fulfilled') {
        const arr = (skuQueueRes.value as any)?.data;
        next.pendingPackSku = Array.isArray(arr) ? arr.length : 0;
      }
      if (boxRes.status === 'fulfilled' && boxRes.value) {
        next.pendingBox = Number((boxRes.value as any)?.pagination?.total ?? 0);
      }
      if (unclaimedRes.status === 'fulfilled' && unclaimedRes.value) {
        const arr = (unclaimedRes.value as any)?.data;
        next.pendingUnclaimed = Array.isArray(arr) ? arr.length : 0;
      }
      if (fbaOrdRes.status === 'fulfilled' && fbaOrdRes.value) {
        const arr = (fbaOrdRes.value as any)?.data;
        next.pendingFbaPack = Array.isArray(arr) ? arr.length : 0;
      }
      if (fbaTrRes.status === 'fulfilled' && fbaTrRes.value) {
        const arr = (fbaTrRes.value as any)?.data;
        next.pendingFbaFirstMile = Array.isArray(arr) ? arr.length : 0;
      }
      setBadges(next);
    } finally {
      setLoading(false);
    }
  }, [isModuleEnabled]);

  useEffect(() => {
    loadBadges();
  }, [loadBadges]);

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Floor Station Hub', '一线作业工位大厅')}
        subtitle={tr(
          'Select your physical workstation to launch a distraction-free, scan-first screen',
          '按仓内真实物理工位直达纯净全屏扫码作业台 · 零套娃 Tab · 防误扫',
        )}
        extra={
          <div className="flex items-center gap-2">
            {role !== 'CUSTOMER' && (
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('ops');
                  navigate('/dashboard');
                }}
                className="v4-btn-ghost"
              >
                {tr('Switch to Ops Console', '切换至运营管理端')}
              </button>
            )}
            <button
              type="button"
              onClick={loadBadges}
              disabled={loading}
              className="v4-btn-primary"
            >
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh Queues', '刷新待办数')}</span>
            </button>
          </div>
        }
      />

      <div className="space-y-4">
        {FLOOR_ZONES.filter((z) => isModuleEnabled(z.moduleKey))
          .map((zone) => ({
            ...zone,
            cards: zone.cards.filter((c) => isModuleEnabled(c.moduleKey)),
          }))
          .filter((zone) => zone.cards.length > 0)
          .map((zone) => (
          <V4Card key={zone.zoneKey} title={tr(zone.titleEn, zone.titleZh)}>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              {zone.cards.map((card) => {
                const disabled =
                  Boolean(card.comingInPhase) || !canAccessPath(card.path, role);
                const count = card.badgeKey ? badges[card.badgeKey] ?? 0 : 0;
                return (
                  <button
                    key={card.code}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      if (!disabled) navigate(card.path);
                    }}
                    className={`group flex flex-col justify-between gap-3 rounded-[16px] border p-4 text-left transition-all ${
                      disabled
                        ? 'opacity-55 cursor-not-allowed border-dashed border-v4-border'
                        : 'cursor-pointer border-v4-border hover:border-[var(--primary)] hover:-translate-y-0.5'
                    }`}
                    style={{ backgroundColor: 'var(--bg-elevated)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="rounded-md px-2 py-0.5 font-mono text-[11px] font-bold"
                        style={{
                          backgroundColor: 'var(--primary-tint)',
                          color: 'var(--primary)',
                        }}
                      >
                        {card.code}
                      </span>
                      {card.comingInPhase ? (
                        <V4StatusPill label={card.comingInPhase} tone="neutral" showDot={false} />
                      ) : count > 0 ? (
                        <V4StatusPill
                          label={tr(`${count} pending`, `待办 ${count}`)}
                          tone={card.tone === 'red' ? 'red' : card.tone}
                        />
                      ) : (
                        <V4StatusPill label={tr('Ready', '就绪')} tone={card.tone} />
                      )}
                    </div>

                    <div>
                      <div className="text-[14.5px] font-bold text-v4-heading group-hover:text-v4-primary transition-colors">
                        {tr(card.titleEn, card.titleZh)}
                      </div>
                      <div className="mt-1 text-[12px] text-v4-muted leading-snug">
                        {tr(card.descEn, card.descZh)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </V4Card>
        ))}
      </div>
    </div>
  );
};

export default FloorHub;
