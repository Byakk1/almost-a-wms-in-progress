import React, { lazy } from 'react';
import {
  UserOutlined,
  UploadOutlined,
  RocketOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  CalculatorOutlined,
  SwapOutlined,
  SettingOutlined,
  ShoppingOutlined,
  FileTextOutlined,
  WarningOutlined,
} from '@ant-design/icons';

// Route-level lazy loading: each operational screen loads on demand instead of bloating the initial bundle.
const Dashboard = lazy(() => import('../pages/Dashboard'));
const CustomerList = lazy(() => import('../pages/Customer'));
const AccountFlow = lazy(() => import('../pages/Customer/AccountFlow'));
const ProductManage = lazy(() => import('../pages/Product'));
const ReceivingList = lazy(() => import('../pages/Inbound'));
const ReceivingWorkbench = lazy(() => import('../pages/Inbound/Receiving'));
const PutawayWorkbench = lazy(() => import('../pages/Inbound/Putaway'));
const PutawayDiff = lazy(() => import('../pages/Inbound/PutawayDiff'));
const PickingList = lazy(() => import('../pages/Outbound'));
const WaveManagement = lazy(() => import('../pages/Outbound/Wave'));
const PickWorkbench = lazy(() => import('../pages/Outbound/PickWorkbench'));
const PackingWorkbench = lazy(() => import('../pages/Outbound/Packing'));
const ShipmentMain = lazy(() => import('../pages/Outbound/Shipment'));
const OrderSignout = lazy(() => import('../pages/Outbound/Signout'));
const OutboundException = lazy(() => import('../pages/Outbound/Exception'));
const InventoryQuery = lazy(() => import('../pages/Warehouse'));
const InventoryCheck = lazy(() => import('../pages/Warehouse/InventoryCheck'));
const InventoryFlow = lazy(() => import('../pages/Warehouse/InventoryFlow'));
const ReplenishmentPage = lazy(() => import('../pages/Warehouse/Replenishment'));
const LocationMap = lazy(() => import('../pages/Warehouse/Location'));
const TransitList = lazy(() => import('../pages/Transit'));
const TransitSignout = lazy(() => import('../pages/Transit/Signout'));
const BoxMeasure = lazy(() => import('../pages/Transit/BoxMeasure'));
const ReturnManage = lazy(() => import('../pages/Document/Return'));
const ExceptionCenter = lazy(() => import('../pages/Exception'));
const FeeCalculator = lazy(() => import('../pages/Fee'));
const BillingDashboard = lazy(() => import('../pages/Billing'));
const BillingGeneration = lazy(() => import('../pages/Fee/BillingGen'));
const AuditLog = lazy(() => import('../pages/Settings/AuditLog'));
const DictionaryManage = lazy(() => import('../pages/Settings/Dictionary'));
const RateCardManage = lazy(() => import('../pages/Settings/RateCard'));
const UserManage = lazy(() => import('../pages/Settings/Users'));
const TaxRateManage = lazy(() => import('../pages/Settings/TaxRates'));
const SurchargeManage = lazy(() => import('../pages/Settings/Surcharges'));
const ApiKeysManage = lazy(() => import('../pages/Settings/ApiKeys'));
const IntegrationsPage = lazy(() => import('../pages/Settings/Integrations'));
const CustomerPortal = lazy(() => import('../pages/Portal'));
const PdaWorkbench = lazy(() => import('../pages/PDA'));

export interface RouteConfig {
  path: string;
  name: string;
  element?: React.ReactNode;
  icon?: React.ReactNode;
  hideInMenu?: boolean;
  routes?: RouteConfig[];
}

export const routeElements: Record<string, React.ReactNode> = {
  '/dashboard': <Dashboard />,
  '/customer/list': <CustomerList />,
  '/customer/account-flow': <AccountFlow />,
  '/inbound/receiving': <ReceivingList />,
  '/inbound/receiving/add': <ReceivingWorkbench />,
  '/inbound/putaway': <PutawayWorkbench />,
  '/inbound/putaway/diff': <PutawayDiff />,
  '/outbound/picking': <PickingList />,
  '/outbound/wave': <WaveManagement />,
  '/outbound/pick-workbench': <PickWorkbench />,
  '/outbound/packing': <PackingWorkbench />,
  '/outbound/shipment/main': <ShipmentMain />,
  '/outbound/signout': <OrderSignout />,
  '/outbound/exception': <OutboundException />,
  '/warehouse/inventory': <InventoryQuery />,
  '/warehouse/inventory/check': <InventoryCheck />,
  '/warehouse/location': <LocationMap />,
  '/transit/list': <TransitList />,
  '/transit/signout': <TransitSignout />,
  '/transit/box-measure': <BoxMeasure />,
  '/document/return': <ReturnManage />,
  '/product/manage': <ProductManage />,
  '/fee/calculator': <FeeCalculator />,
  '/fee/billing': <BillingDashboard />,
  '/fee/billing/generate': <BillingGeneration />,
  '/settings/audit-log': <AuditLog />,
  '/settings/dictionary': <DictionaryManage />,
  '/settings/rate-cards': <RateCardManage />,
  '/settings/users': <UserManage />,
  '/settings/tax-rates': <TaxRateManage />,
  '/settings/surcharges': <SurchargeManage />,
  '/settings/api-keys': <ApiKeysManage />,
  '/settings/integrations': <IntegrationsPage />,
  '/portal': <CustomerPortal />,
  '/pda': <PdaWorkbench />,
  '/warehouse/replenishment': <ReplenishmentPage />,
  '/exception/center': <ExceptionCenter />,
  '/warehouse/inventory/transactions': <InventoryFlow />,
};

export const menuRoutes: RouteConfig[] = [
  { path: '/dashboard', name: '仪表盘', icon: <DashboardOutlined /> },
  { path: '/portal', name: '客户门户', icon: <UserOutlined /> },
  { path: '/pda', name: 'PDA 扫码台', icon: <RocketOutlined /> },
  {
    path: '/base',
    name: '基础档案',
    icon: <DatabaseOutlined />,
    routes: [
      {
        path: '/base/customer',
        name: '客户管理',
        icon: <UserOutlined />,
        routes: [
          { path: '/customer/list', name: '客户列表' },
          { path: '/customer/account-flow', name: '账户流水' },
        ],
      },
      {
        path: '/base/product',
        name: '产品管理',
        icon: <ShoppingOutlined />,
        routes: [{ path: '/product/manage', name: '产品管理' }],
      },
    ],
  },
  {
    path: '/biz',
    name: '仓储业务',
    icon: <RocketOutlined />,
    routes: [
      {
        path: '/biz/inbound',
        name: '入库管理',
        icon: <UploadOutlined />,
        routes: [
          { path: '/inbound/receiving', name: '收货管理' },
          { path: '/inbound/receiving/add', name: '收货操作台', hideInMenu: true },
          { path: '/inbound/putaway', name: '上架管理' },
          { path: '/inbound/putaway/diff', name: '上架差异' },
        ],
      },
      {
        path: '/biz/outbound',
        name: '出库管理',
        icon: <RocketOutlined />,
        routes: [
          { path: '/outbound/picking', name: '拣货管理' },
          { path: '/outbound/wave', name: '波次管理' },
          { path: '/outbound/pick-workbench', name: '拣货操作台', hideInMenu: true },
          { path: '/outbound/packing', name: '按单打包台', hideInMenu: true },
          { path: '/outbound/shipment/main', name: '承运商交接单' },
          { path: '/outbound/signout', name: '订单签出' },
          { path: '/outbound/exception', name: '出货问题件' },
        ],
      },
      {
        path: '/biz/warehouse',
        name: '库内管理',
        icon: <DatabaseOutlined />,
        routes: [
          { path: '/warehouse/inventory', name: '库存查询' },
          { path: '/warehouse/inventory/check', name: '盘点作业' },
          { path: '/warehouse/inventory/transactions', name: '库存流水' },
          { path: '/warehouse/replenishment', name: '动态补货' },
          { path: '/warehouse/location', name: '库位大屏' },
        ],
      },
      {
        path: '/biz/transit',
        name: '中转管理',
        icon: <SwapOutlined />,
        routes: [
          { path: '/transit/list', name: '中转单列表' },
          { path: '/transit/signout', name: '按单签出' },
          { path: '/transit/box-measure', name: '箱子测量' },
        ],
      },
      {
        path: '/biz/document',
        name: '单据管理',
        icon: <FileTextOutlined />,
        routes: [{ path: '/document/return', name: '退货管理' }],
      },
      {
        path: '/biz/exception',
        name: '异常管理',
        icon: <WarningOutlined />,
        routes: [{ path: '/exception/center', name: '异常中心' }],
      },
    ],
  },
  {
    path: '/finance',
    name: '财务结算',
    icon: <CalculatorOutlined />,
    routes: [
      {
        path: '/finance/fee',
        name: '费用管理',
        icon: <CalculatorOutlined />,
        routes: [
          { path: '/fee/calculator', name: '运费试算' },
          { path: '/fee/billing', name: '客户账单管理' },
          { path: '/fee/billing/generate', name: '月度账单生成' },
        ],
      },
    ],
  },
  {
    path: '/sys',
    name: '系统设置',
    icon: <SettingOutlined />,
    routes: [
      {
        path: '/sys/settings',
        name: '系统管理',
        icon: <SettingOutlined />,
        routes: [
          { path: '/settings/audit-log', name: '操作日志' },
          { path: '/settings/dictionary', name: '数据字典' },
          { path: '/settings/rate-cards', name: '价卡管理' },
          { path: '/settings/users', name: '用户管理' },
          { path: '/settings/tax-rates', name: '税率管理' },
          { path: '/settings/surcharges', name: '附加费管理' },
          { path: '/settings/api-keys', name: 'API 密钥管理' },
          { path: '/settings/integrations', name: '集成与设备中台' },
        ],
      },
    ],
  },
];

export const findRouteNameByPath = (path: string, routes: RouteConfig[] = menuRoutes): string => {
  for (const route of routes) {
    if (route.path === path) return route.name;
    if (route.routes) {
      const found = findRouteNameByPath(path, route.routes);
      if (found) return found;
    }
  }
  return '';
};
