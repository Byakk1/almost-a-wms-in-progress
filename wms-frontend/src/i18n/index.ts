import { useCallback } from 'react';
import { useUiStore, type LocaleMode } from '../store/ui';

export interface BilingualLabel {
  readonly en: string;
  readonly zh: string;
}

/**
 * Route path -> bilingual display labels for navigation, tabs, and headers.
 */
export const ROUTE_LABELS: Record<string, BilingualLabel> = {
  // Top-level domains (V2 Role-Aligned)
  '/domain/overview': { en: 'Workspace', zh: '工作台' },
  '/domain/base': { en: 'Customers & Orders', zh: '客户与订单' },
  '/domain/inbound': { en: 'Inbound & Stock', zh: '入库与库内' },
  '/domain/outbound': { en: 'Dispatch & Transit', zh: '出库与中转' },
  '/domain/fba': { en: 'FBA Dedicated', zh: 'FBA 专线' },
  '/domain/warehouse': { en: 'Inventory', zh: '库存管理' },
  '/domain/transit': { en: 'Transit & RMA', zh: '中转与退货' },
  '/domain/logistics': { en: 'Logistics', zh: '物流配置' },
  '/domain/finance': { en: 'Finance', zh: '财务与计费' },
  '/domain/collab': { en: 'Schedule', zh: '排期协作' },
  '/domain/settings': { en: 'Settings', zh: '系统设置' },

  // Phase 1 Dual-Mode & Floor Stations
  '/floor': { en: 'Floor Station Hub', zh: '一线工位大厅' },
  '/floor/pack-sku': { en: 'Pack by SKU (S7)', zh: '按SKU打包台 (S7)' },
  '/floor/sort-wall': { en: 'Secondary Sort Wall (S8)', zh: '二次分拣播种墙 (S8)' },
  '/floor/intercept-hold': { en: 'Intercept Hold (S10)', zh: '拦截找货台 (S10)' },
  '/floor/print': { en: 'Print Station (S11)', zh: '单据打印/补打台 (S11)' },
  '/orders/intercepts': { en: 'Order Intercepts', zh: '拦截管理' },
  '/orders/print-logs': { en: 'Print Logs & Printers', zh: '单据与重打日志' },
  '/logistics/carriers': { en: 'Carriers & Products', zh: '服务商与物流产品' },

  // Leaf routes (40 total)
  '/dashboard': { en: 'Overview Dashboard', zh: '总览仪表盘' },
  '/portal': { en: 'Customer Portal', zh: '客户自助门户' },
  '/pda': { en: 'PDA Scan Center', zh: 'PDA 扫码中心' },
  '/customer/list': { en: 'Customers', zh: '客户列表' },
  '/customer/account-flow': { en: 'Account Ledger', zh: '账户流水' },
  '/product/manage': { en: 'SKU Directory', zh: '产品与 SKU 库' },
  '/inbound/receiving': { en: 'Inbound Receiving', zh: '收货管理' },
  '/inbound/receiving/add': { en: 'Receiving Bench', zh: '收货操作台' },
  '/inbound/discrepancies': { en: 'ASN Discrepancies', zh: '收货差异管理' },
  '/inbound/putaway': { en: 'Putaway Orders', zh: '上架管理' },
  '/inbound/putaway/diff': { en: 'Putaway Variances', zh: '上架差异' },
  '/inbound/putaway/rules': { en: 'Putaway Rules', zh: '上架策略规则' },
  '/outbound/picking': { en: 'Outbound Shipping', zh: '出库与拣货' },
  '/outbound/wave': { en: 'Wave Management', zh: '波次管理' },
  '/outbound/pick-workbench': { en: 'Pick Workbench', zh: '拣货操作台' },
  '/outbound/packing': { en: 'Packing Bench', zh: '按单打包台' },
  '/outbound/shipment/main': { en: 'Carrier Manifests', zh: '承运商交接单' },
  '/outbound/signout': { en: 'Order Sign-out', zh: '订单签出' },
  '/outbound/exception': { en: 'Outbound Issues', zh: '出货问题件' },
  '/warehouse/inventory': { en: 'Inventory Stock', zh: '库存查询' },
  '/warehouse/inventory/check': { en: 'Inventory Count', zh: '盘点作业' },
  '/warehouse/inventory/transactions': { en: 'Stock Ledger', zh: '库存流水' },
  '/warehouse/replenishment': { en: 'Replenishment', zh: '动态补货' },
  '/warehouse/location': { en: 'Warehouse Mapping', zh: '库位大屏' },
  '/warehouse/vas': { en: 'VAS Work Orders', zh: '增值服务工单' },
  '/transit/list': { en: 'Transit Orders', zh: '中转单列表' },
  '/transit/signout': { en: 'Transit Sign-out', zh: '中转签出' },
  '/transit/box-measure': { en: 'Box Measurement', zh: '箱子测量' },
  '/document/return': { en: 'Returns & Claims', zh: '退件与认领' },
  '/inventory/supplies': { en: 'Packaging & Supplies', zh: '包材与物品' },
  '/inventory/reports': { en: 'Warehouse Reports', zh: '仓库报表' },
  '/transit/pickups': { en: 'Pickup Orders', zh: '揽收管理' },
  '/logistics/rules': { en: 'Routing & Address', zh: '路由与地址校验' },
  '/logistics/geo': { en: 'ODA & Geo Aliases', zh: 'ODA与地区简码' },
  '/logistics/zone-simulator': { en: 'Multi-Node Zone Simulator', zh: '多仓分仓路由沙盘' },
  '/settings/master-data': { en: 'Countries & Banks', zh: '国家货币银行卡' },
  '/floor/unclaimed': { en: 'Unclaimed Station', zh: '无主件收货台' },
  '/fba/orders': { en: 'FBA Orders', zh: 'FBA 订单管理' },
  '/fba/containers': { en: 'LPN Pallets & Cartons', zh: 'LPN 托盘与箱码' },
  '/fba/transfers': { en: 'FBA Transfers', zh: 'FBA 转运与异常' },
  '/fba/channels': { en: 'FC & Channels', zh: 'FBA 地址与产品' },
  '/fba/fees': { en: 'FBA Fees', zh: 'FBA 费用与收费' },
  '/floor/fba-pack': { en: 'FBA Pack & Remeasure', zh: 'FBA 装箱与重测' },
  '/floor/fba-label': { en: 'FBA Labeling', zh: 'FBA 贴标核验' },
  '/floor/fba-first-mile': { en: 'FBA First-Mile', zh: 'FBA 头程作业' },
  '/floor/fba-last-mile': { en: 'FBA Last-Mile', zh: 'FBA 尾程作业' },
  '/exception/center': { en: 'Exception Center', zh: '异常中心' },
  '/fee/calculator': { en: 'Freight Calculator', zh: '运费试算' },
  '/fee/billing': { en: 'Billing & Ledger', zh: '客户账单管理' },
  '/fee/billing/generate': { en: 'Generate Bills', zh: '月度账单生成' },
  '/settings/audit-log': { en: 'Audit Logs', zh: '操作日志' },
  '/settings/dictionary': { en: 'Data Dictionary', zh: '数据字典' },
  '/settings/rate-cards': { en: 'Rate Cards', zh: '价卡管理' },
  '/settings/users': { en: 'User Management', zh: '用户管理' },
  '/settings/tax-rates': { en: 'Tax Rates', zh: '税率管理' },
  '/settings/surcharges': { en: 'Surcharges', zh: '附加费管理' },
  '/settings/api-keys': { en: 'API Keys', zh: 'API 密钥管理' },
  '/settings/integrations': { en: 'Integrations & WCS', zh: '集成与设备中台' },
  '/dock-calendar': { en: 'Dock Calendar', zh: '码头预约日历' },
  '/messages': { en: 'Team Chat', zh: '团队消息' },
  '/announcements': { en: 'Announcements & Notices', zh: '公告与通知' },
  '/finance/templates': { en: 'Zone & Weight Templates', zh: '分区与重量模板' },
  '/finance/customer-pricing': { en: 'Packages & Quotes', zh: '客户套餐与报价' },
  '/finance/receipts': { en: 'Receipts & FX Exchange', zh: '收款核销与换汇' },
  '/finance/ledger-credit': { en: 'Manual Charges & Credit', zh: '手工应收与额度' },
  '/finance/carrier-reconcile': { en: 'Carrier Bill Audit & Margin', zh: '承运商账单核销与毛利' },
  '/settings/departments': { en: 'Departments', zh: '部门管理' },
  '/settings/modules': { en: 'Feature Modules', zh: '功能模块开关' },
  '/settings/branding': { en: 'Whitelabel & Logo', zh: 'Logo 与白标设置' },
};

/**
 * Compact 1-word labels for the 78px primary icon rail.
 */
export const RAIL_SHORT_LABELS: Record<string, BilingualLabel> = {
  '/domain/overview': { en: 'Home', zh: '工作台' },
  '/domain/base': { en: 'Orders', zh: '客单' },
  '/domain/inbound': { en: 'Stock', zh: '入库库内' },
  '/domain/outbound': { en: 'Dispatch', zh: '出库中转' },
  '/domain/fba': { en: 'FBA', zh: 'FBA专线' },
  '/domain/warehouse': { en: 'Stock', zh: '库存管理' },
  '/domain/transit': { en: 'Transit', zh: '中转' },
  '/domain/logistics': { en: 'Logistics', zh: '物流配置' },
  '/domain/finance': { en: 'Finance', zh: '财务计费' },
  '/domain/collab': { en: 'Schedule', zh: '排期协作' },
  '/domain/settings': { en: 'Settings', zh: '系统设置' },
};

export const RAIL_GROUP_LABELS: Record<string, BilingualLabel> = {
  core: { en: 'CORE', zh: '核心' },
  ops: { en: 'OPS', zh: '作业' },
  flow: { en: 'FLOW', zh: '物流' },
  sys: { en: 'SYS', zh: '系统' },
};

export const SIDEBAR_SECTION_LABELS: Record<string, BilingualLabel> = {
  analytics: { en: 'ANALYTICS', zh: '核心总览' },
  partners: { en: 'CUSTOMERS & ACCOUNTS', zh: '客户与账务' },
  catalog: { en: 'PRODUCT CATALOG', zh: '商品目录' },
  receiving: { en: 'INBOUND RECEIVING', zh: '收货入库' },
  putaway: { en: 'PUTAWAY & VARIANCE', zh: '上架与差异' },
  fulfillment: { en: 'FULFILLMENT & WAVES', zh: '出库履约' },
  dispatch: { en: 'CARRIER DISPATCH', zh: '交接发运' },
  issues: { en: 'EXCEPTIONS', zh: '异常处理' },
  inventory: { en: 'INVENTORY & STOCK', zh: '实时库存' },
  control: { en: 'CONTROL & MAPPING', zh: '库内管控' },
  transit: { en: 'TRANSIT LOGISTICS', zh: '中转物流' },
  fba: { en: 'FBA DEDICATED LINE', zh: 'FBA 专线业务' },
  reverse: { en: 'RETURNS & ALERTS', zh: '逆向与异常' },
  financials: { en: 'FINANCIALS & BILLING', zh: '计费与账单' },
  collab: { en: 'SCHEDULE & CHAT', zh: '排期与协同' },
  admin: { en: 'SYSTEM ADMIN', zh: '权限与审计' },
  commercial: { en: 'PRICING & RULES', zh: '计费与字典' },
  integrations: { en: 'DEVICES & SYNC', zh: '集成与设备' },
  logistics: { en: 'CARRIERS & CHANNELS', zh: '承运商与渠道' },
};

export function getRouteLabel(path: string, locale: LocaleMode, fallback?: string): string {
  const entry = ROUTE_LABELS[path];
  if (entry) return locale === 'en' ? entry.en : entry.zh;
  return fallback || path;
}

export function getRailShortLabel(path: string, locale: LocaleMode, fallback?: string): string {
  const entry = RAIL_SHORT_LABELS[path];
  if (entry) return locale === 'en' ? entry.en : entry.zh;
  return getRouteLabel(path, locale, fallback);
}

export function getRailGroupLabel(groupKey: string, locale: LocaleMode): string {
  const entry = RAIL_GROUP_LABELS[groupKey];
  if (entry) return locale === 'en' ? entry.en : entry.zh;
  return groupKey.toUpperCase();
}

export function getSidebarSectionLabel(sectionKey: string, locale: LocaleMode): string {
  const entry = SIDEBAR_SECTION_LABELS[sectionKey];
  if (entry) return locale === 'en' ? entry.en : entry.zh;
  return sectionKey.toUpperCase();
}

export function useI18n() {
  const locale = useUiStore((s) => s.locale);
  const setLocale = useUiStore((s) => s.setLocale);
  const toggleLocale = useUiStore((s) => s.toggleLocale);

  const tr = useCallback(
    (en: string, zh: string): string => (locale === 'en' ? en : zh),
    [locale]
  );

  const routeLabel = useCallback(
    (path: string, fallback?: string): string => getRouteLabel(path, locale, fallback),
    [locale]
  );

  const railLabel = useCallback(
    (path: string, fallback?: string): string => getRailShortLabel(path, locale, fallback),
    [locale]
  );

  const railGroupLabel = useCallback(
    (groupKey: string): string => getRailGroupLabel(groupKey, locale),
    [locale]
  );

  const sectionLabel = useCallback(
    (sectionKey: string): string => getSidebarSectionLabel(sectionKey, locale),
    [locale]
  );

  return {
    locale,
    isEn: locale === 'en',
    setLocale,
    toggleLocale,
    tr,
    routeLabel,
    railLabel,
    railGroupLabel,
    sectionLabel,
  };
}
