import React, { lazy } from 'react';
import {
  IconDashboard,
  IconFinance,
  IconInbound,
  IconMasterData,
  IconOutbound,
  IconSettings,
  IconTransit,
} from '../components/v4/V4Icons';

// Route-level lazy loading so each screen loads on demand
const Dashboard = lazy(() => import('../pages/Dashboard'));
const CustomerList = lazy(() => import('../pages/Customer'));
const AccountFlow = lazy(() => import('../pages/Customer/AccountFlow'));
const ProductManage = lazy(() => import('../pages/Product'));
const ReceivingList = lazy(() => import('../pages/Inbound'));
const ReceivingWorkbench = lazy(() => import('../pages/Inbound/Receiving'));
const PutawayWorkbench = lazy(() => import('../pages/Inbound/Putaway'));
const PutawayDiff = lazy(() => import('../pages/Inbound/PutawayDiff'));
const PutawayRulesPage = lazy(() => import('../pages/Inbound/PutawayRules'));
const ReceivingDiscrepanciesPage = lazy(() => import('../pages/Inbound/Discrepancies'));
const PickingList = lazy(() => import('../pages/Outbound'));
const WaveManagement = lazy(() => import('../pages/Outbound/Wave'));
const PickWorkbench = lazy(() => import('../pages/Outbound/PickWorkbench'));
const PackingWorkbench = lazy(() => import('../pages/Outbound/Packing'));
const ShipmentMain = lazy(() => import('../pages/Outbound/Shipment'));
const OrderSignout = lazy(() => import('../pages/Outbound/Signout'));
const OutboundException = lazy(() => import('../pages/Outbound/Exception'));
const OrderIntercepts = lazy(() => import('../pages/Outbound/Intercept'));
const PrintLogsPage = lazy(() => import('../pages/Outbound/PrintLogs'));
const InventoryQuery = lazy(() => import('../pages/Warehouse'));
const InventoryCheck = lazy(() => import('../pages/Warehouse/InventoryCheck'));
const InventoryFlow = lazy(() => import('../pages/Warehouse/InventoryFlow'));
const ReplenishmentPage = lazy(() => import('../pages/Warehouse/Replenishment'));
const VasWorkOrdersPage = lazy(() => import('../pages/Warehouse/Vas'));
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
const LogisticsCarriers = lazy(() => import('../pages/Logistics/Carriers'));
const CustomerPortal = lazy(() => import('../pages/Portal'));
const PdaWorkbench = lazy(() => import('../pages/PDA'));
const DockCalendar = lazy(() => import('../pages/DockCalendar'));
const TeamMessages = lazy(() => import('../pages/Messages'));

// Phase 1 & 2 Floor Station Hub & full-screen dedicated scan stations
const FloorHub = lazy(() => import('../pages/Floor/Hub'));
const PackBySkuStation = lazy(() => import('../pages/Floor/PackBySku'));
const SortWallStation = lazy(() => import('../pages/Floor/SortWall'));
const InterceptHoldStation = lazy(() => import('../pages/Floor/InterceptHold'));
const PrintStation = lazy(() => import('../pages/Floor/PrintStation'));
const UnclaimedStation = lazy(() => import('../pages/Floor/UnclaimedStation'));
const FbaPackStation = lazy(() => import('../pages/Floor/FbaPackStation'));
const FbaLabelStation = lazy(() => import('../pages/Floor/FbaLabelStation'));
const FbaFirstMileStation = lazy(() => import('../pages/Floor/FbaFirstMileStation'));
const FbaLastMileStation = lazy(() => import('../pages/Floor/FbaLastMileStation'));

// Phase 2 & 3 Ops Console pages
const SuppliesPage = lazy(() => import('../pages/Inventory/Supplies'));
const ReportsPage = lazy(() => import('../pages/Inventory/Reports'));
const PickupsPage = lazy(() => import('../pages/Transit/Pickups'));
const LogisticsRulesPage = lazy(() => import('../pages/Logistics/Rules'));
const LogisticsGeoPage = lazy(() => import('../pages/Logistics/Geo'));
const ZoneSimulatorPage = lazy(() => import('../pages/Logistics/ZoneSimulator'));
const MasterDataPage = lazy(() => import('../pages/Settings/MasterData'));
const FbaOrdersPage = lazy(() => import('../pages/Fba/Orders'));
const FbaContainersPage = lazy(() => import('../pages/Fba/Containers'));
const FbaTransfersPage = lazy(() => import('../pages/Fba/Transfers'));
const FbaChannelsPage = lazy(() => import('../pages/Fba/Channels'));
const FbaFeesPage = lazy(() => import('../pages/Fba/Fees'));

// Phase 4 Finance Closeout, Announcements, Departments & Whitelabel Branding
const FinanceTemplatesPage = lazy(() => import('../pages/Finance/Templates'));
const CustomerPricingPage = lazy(() => import('../pages/Finance/CustomerPricing'));
const FinanceReceiptsPage = lazy(() => import('../pages/Finance/Receipts'));
const LedgerCreditPage = lazy(() => import('../pages/Finance/LedgerCredit'));
const CarrierReconcilePage = lazy(() => import('../pages/Finance/CarrierReconcile'));
const AnnouncementsPage = lazy(() => import('../pages/Announcements'));
const DepartmentsPage = lazy(() => import('../pages/Settings/Departments'));
const BrandingSettingsPage = lazy(() => import('../pages/Settings/Branding'));

export type SidebarDotTone = 'primary' | 'green' | 'amber' | 'red' | 'chart2' | 'neutral';

export interface RouteConfig {
  path: string;
  name: string;
  element?: React.ReactNode;
  icon?: React.ReactNode;
  hideInMenu?: boolean;
  badgeKey?: 'exceptions' | 'messages';
  railGroup?: 'core' | 'ops' | 'flow' | 'sys';
  sectionKey?: string;
  dotTone?: SidebarDotTone;
  routes?: RouteConfig[];
}

export const routeElements: Record<string, React.ReactNode> = {
  '/floor': <FloorHub />,
  '/floor/pack-sku': <PackBySkuStation />,
  '/floor/sort-wall': <SortWallStation />,
  '/floor/intercept-hold': <InterceptHoldStation />,
  '/floor/print': <PrintStation />,
  '/floor/unclaimed': <UnclaimedStation />,
  '/floor/fba-pack': <FbaPackStation />,
  '/floor/fba-label': <FbaLabelStation />,
  '/floor/fba-first-mile': <FbaFirstMileStation />,
  '/floor/fba-last-mile': <FbaLastMileStation />,
  '/fba/orders': <FbaOrdersPage />,
  '/fba/containers': <FbaContainersPage />,
  '/fba/transfers': <FbaTransfersPage />,
  '/fba/channels': <FbaChannelsPage />,
  '/fba/fees': <FbaFeesPage />,
  '/finance/templates': <FinanceTemplatesPage />,
  '/finance/customer-pricing': <CustomerPricingPage />,
  '/finance/receipts': <FinanceReceiptsPage />,
  '/finance/ledger-credit': <LedgerCreditPage />,
  '/finance/carrier-reconcile': <CarrierReconcilePage />,
  '/announcements': <AnnouncementsPage />,
  '/settings/departments': <DepartmentsPage />,
  '/settings/branding': <BrandingSettingsPage />,
  '/inventory/supplies': <SuppliesPage />,
  '/inventory/reports': <ReportsPage />,
  '/transit/pickups': <PickupsPage />,
  '/logistics/rules': <LogisticsRulesPage />,
  '/logistics/geo': <LogisticsGeoPage />,
  '/logistics/zone-simulator': <ZoneSimulatorPage />,
  '/settings/master-data': <MasterDataPage />,
  '/dashboard': <Dashboard />,
  '/portal': <CustomerPortal />,
  '/pda': <PdaWorkbench />,
  '/customer/list': <CustomerList />,
  '/customer/account-flow': <AccountFlow />,
  '/product/manage': <ProductManage />,
  '/inbound/receiving': <ReceivingList />,
  '/inbound/receiving/add': <ReceivingWorkbench />,
  '/inbound/putaway': <PutawayWorkbench />,
  '/inbound/putaway/diff': <PutawayDiff />,
  '/inbound/putaway/rules': <PutawayRulesPage />,
  '/inbound/discrepancies': <ReceivingDiscrepanciesPage />,
  '/outbound/picking': <PickingList />,
  '/outbound/wave': <WaveManagement />,
  '/outbound/pick-workbench': <PickWorkbench />,
  '/outbound/packing': <PackingWorkbench />,
  '/outbound/shipment/main': <ShipmentMain />,
  '/outbound/signout': <OrderSignout />,
  '/outbound/exception': <OutboundException />,
  '/orders/intercepts': <OrderIntercepts />,
  '/orders/print-logs': <PrintLogsPage />,
  '/warehouse/inventory': <InventoryQuery />,
  '/warehouse/inventory/check': <InventoryCheck />,
  '/warehouse/inventory/transactions': <InventoryFlow />,
  '/warehouse/replenishment': <ReplenishmentPage />,
  '/warehouse/vas': <VasWorkOrdersPage />,
  '/warehouse/location': <LocationMap />,
  '/transit/list': <TransitList />,
  '/transit/signout': <TransitSignout />,
  '/transit/box-measure': <BoxMeasure />,
  '/document/return': <ReturnManage />,
  '/exception/center': <ExceptionCenter />,
  '/fee/calculator': <FeeCalculator />,
  '/fee/billing': <BillingDashboard />,
  '/fee/billing/generate': <BillingGeneration />,
  '/logistics/carriers': <LogisticsCarriers />,
  '/settings/audit-log': <AuditLog />,
  '/settings/dictionary': <DictionaryManage />,
  '/settings/rate-cards': <RateCardManage />,
  '/settings/users': <UserManage />,
  '/settings/tax-rates': <TaxRateManage />,
  '/settings/surcharges': <SurchargeManage />,
  '/settings/api-keys': <ApiKeysManage />,
  '/settings/integrations': <IntegrationsPage />,
  '/dock-calendar': <DockCalendar />,
  '/messages': <TeamMessages />,
};

/**
 * V2 Dual-Mode Ops Console Domain Tree (Role-Aligned Domains, Zero Stuffed Tabs):
 * - Mode 1 Floor Station Hub lives at `/floor` + `/floor/*` (distraction-free full-screen cards).
 * - Mode 2 Ops Console organizes single-purpose management screens by real warehouse role.
 */
export const menuRoutes: RouteConfig[] = [
  {
    path: '/domain/overview',
    name: 'Workspace',
    icon: <IconDashboard />,
    badgeKey: 'messages',
    railGroup: 'core',
    routes: [
      { path: '/dashboard', name: 'Overview Dashboard', sectionKey: 'analytics', dotTone: 'primary' },
      { path: '/floor', name: 'Floor Station Hub', sectionKey: 'analytics', dotTone: 'green' },
      { path: '/dock-calendar', name: 'Dock Calendar', sectionKey: 'collab', dotTone: 'green' },
      {
        path: '/messages',
        name: 'Team Chat',
        sectionKey: 'collab',
        dotTone: 'primary',
        badgeKey: 'messages',
      },
      { path: '/announcements', name: 'Announcements & Notices', sectionKey: 'collab', dotTone: 'amber' },
      { path: '/pda', name: 'PDA Scan Center', sectionKey: 'analytics', dotTone: 'chart2' },
      { path: '/portal', name: 'Customer Portal', sectionKey: 'analytics', dotTone: 'green' },
    ],
  },
  {
    path: '/domain/base',
    name: 'Customers & Orders',
    icon: <IconMasterData />,
    badgeKey: 'exceptions',
    railGroup: 'core',
    routes: [
      { path: '/customer/list', name: 'Customers', sectionKey: 'partners', dotTone: 'primary' },
      { path: '/product/manage', name: 'SKU Directory', sectionKey: 'catalog', dotTone: 'amber' },
      { path: '/outbound/picking', name: 'Order Center', sectionKey: 'fulfillment', dotTone: 'primary' },
      { path: '/orders/intercepts', name: 'Order Intercepts', sectionKey: 'issues', dotTone: 'red' },
      { path: '/outbound/exception', name: 'Outbound Issues', sectionKey: 'issues', dotTone: 'red' },
      {
        path: '/exception/center',
        name: 'Exception Center',
        sectionKey: 'issues',
        dotTone: 'red',
        badgeKey: 'exceptions',
      },
      { path: '/document/return', name: 'Returns (RMA)', sectionKey: 'reverse', dotTone: 'amber' },
      { path: '/orders/print-logs', name: 'Print Logs & Printers', sectionKey: 'dispatch', dotTone: 'neutral' },
    ],
  },
  {
    path: '/domain/inbound',
    name: 'Inbound & Stock',
    icon: <IconInbound />,
    railGroup: 'ops',
    routes: [
      { path: '/inbound/receiving', name: 'Receiving Orders', sectionKey: 'receiving', dotTone: 'green' },
      { path: '/inbound/receiving/add', name: 'Receiving Bench', hideInMenu: true },
      { path: '/inbound/discrepancies', name: 'Receiving Discrepancies', sectionKey: 'receiving', dotTone: 'red' },
      { path: '/inbound/putaway', name: 'Putaway Orders', sectionKey: 'putaway', dotTone: 'amber' },
      { path: '/inbound/putaway/diff', name: 'Putaway Variances', sectionKey: 'putaway', dotTone: 'red' },
      { path: '/inbound/putaway/rules', name: 'Putaway Rules', sectionKey: 'putaway', dotTone: 'primary' },
      { path: '/warehouse/inventory', name: 'Inventory Stock', sectionKey: 'inventory', dotTone: 'green' },
      { path: '/warehouse/inventory/transactions', name: 'Stock Ledger', sectionKey: 'inventory', dotTone: 'primary' },
      { path: '/warehouse/inventory/check', name: 'Inventory Count', sectionKey: 'control', dotTone: 'amber' },
      { path: '/warehouse/replenishment', name: 'Replenishment', sectionKey: 'control', dotTone: 'chart2' },
      { path: '/warehouse/vas', name: 'VAS Work Orders', sectionKey: 'control', dotTone: 'green' },
      { path: '/inventory/supplies', name: 'Packaging & Supplies', sectionKey: 'control', dotTone: 'amber' },
      { path: '/inventory/reports', name: 'Warehouse Reports', sectionKey: 'analytics', dotTone: 'primary' },
    ],
  },
  {
    path: '/domain/outbound',
    name: 'Dispatch & Transit',
    icon: <IconOutbound />,
    railGroup: 'ops',
    routes: [
      { path: '/outbound/wave', name: 'Waves & Platform Batches', sectionKey: 'fulfillment', dotTone: 'chart2' },
      { path: '/outbound/shipment/main', name: 'Carrier Manifests', sectionKey: 'dispatch', dotTone: 'green' },
      { path: '/outbound/signout', name: 'Order Sign-out', sectionKey: 'dispatch', dotTone: 'amber' },
      { path: '/transit/list', name: 'Transit Orders', sectionKey: 'transit', dotTone: 'primary' },
      { path: '/transit/pickups', name: 'Pickup Orders', sectionKey: 'transit', dotTone: 'chart2' },
      { path: '/transit/box-measure', name: 'Box Measurement', sectionKey: 'transit', dotTone: 'amber' },
      { path: '/transit/signout', name: 'Transit Sign-out', sectionKey: 'transit', dotTone: 'green' },
      // Floor station routes registered for permission/name resolution without cluttering Ops menu
      { path: '/outbound/pick-workbench', name: 'Pick Workbench', hideInMenu: true },
      { path: '/outbound/packing', name: 'Order Packing', hideInMenu: true },
      { path: '/floor/pack-sku', name: 'Pack by SKU Station', hideInMenu: true },
      { path: '/floor/sort-wall', name: 'Secondary Sort Wall', hideInMenu: true },
      { path: '/floor/intercept-hold', name: 'Intercept Hold Station', hideInMenu: true },
      { path: '/floor/print', name: 'Print Station', hideInMenu: true },
      { path: '/floor/unclaimed', name: 'Unclaimed & Return Station', hideInMenu: true },
      { path: '/floor/fba-pack', name: 'FBA Pack & Remeasure Station', hideInMenu: true },
      { path: '/floor/fba-label', name: 'FBA Label Station', hideInMenu: true },
      { path: '/floor/fba-first-mile', name: 'FBA First-Mile Station', hideInMenu: true },
      { path: '/floor/fba-last-mile', name: 'FBA Last-Mile Station', hideInMenu: true },
    ],
  },
  {
    path: '/domain/fba',
    name: 'FBA Dedicated',
    icon: <IconTransit />,
    railGroup: 'ops',
    routes: [
      { path: '/fba/orders', name: 'FBA Orders & Picking', sectionKey: 'fba', dotTone: 'primary' },
      { path: '/fba/containers', name: 'LPN Pallets & Cartons', sectionKey: 'fba', dotTone: 'green' },
      { path: '/fba/transfers', name: 'FBA Transfers & Issues', sectionKey: 'fba', dotTone: 'amber' },
      { path: '/fba/channels', name: 'FC Addresses & Products', sectionKey: 'fba', dotTone: 'chart2' },
      { path: '/fba/fees', name: 'FBA Fees & Charges', sectionKey: 'fba', dotTone: 'green' },
    ],
  },
  {
    path: '/domain/finance',
    name: 'Finance',
    icon: <IconFinance />,
    railGroup: 'flow',
    routes: [
      { path: '/settings/rate-cards', name: 'Rate Cards & Approval', sectionKey: 'commercial', dotTone: 'green' },
      { path: '/finance/templates', name: 'Zone & Weight Templates', sectionKey: 'commercial', dotTone: 'chart2' },
      { path: '/settings/surcharges', name: 'Surcharges & Fuel', sectionKey: 'commercial', dotTone: 'amber' },
      { path: '/settings/tax-rates', name: 'Tax Rates', sectionKey: 'commercial', dotTone: 'primary' },
      { path: '/finance/customer-pricing', name: 'Packages & Quotes', sectionKey: 'financials', dotTone: 'chart2' },
      { path: '/fee/calculator', name: 'Freight Calculator', sectionKey: 'financials', dotTone: 'green' },
      { path: '/fee/billing', name: 'Billing & Unbilled', sectionKey: 'financials', dotTone: 'primary' },
      { path: '/fee/billing/generate', name: 'Generate Bills', sectionKey: 'financials', dotTone: 'amber' },
      { path: '/finance/receipts', name: 'Receipts & FX Exchange', sectionKey: 'financials', dotTone: 'green' },
      { path: '/finance/ledger-credit', name: 'Manual Charges & Credit', sectionKey: 'financials', dotTone: 'amber' },
      { path: '/finance/carrier-reconcile', name: 'Carrier Bill Audit & Margin', sectionKey: 'financials', dotTone: 'red' },
      { path: '/customer/account-flow', name: 'Account Ledger', sectionKey: 'financials', dotTone: 'green' },
    ],
  },
  {
    path: '/domain/logistics',
    name: 'Logistics',
    icon: <IconTransit />,
    railGroup: 'flow',
    routes: [
      { path: '/logistics/carriers', name: 'Carriers & Products', sectionKey: 'logistics', dotTone: 'primary' },
      { path: '/logistics/rules', name: 'Routing Rules & Address Check', sectionKey: 'logistics', dotTone: 'amber' },
      { path: '/logistics/geo', name: 'ODA & Region Aliases', sectionKey: 'logistics', dotTone: 'chart2' },
      { path: '/logistics/zone-simulator', name: 'Multi-Node Zone Simulator', sectionKey: 'logistics', dotTone: 'green' },
    ],
  },
  {
    path: '/domain/settings',
    name: 'Settings',
    icon: <IconSettings />,
    railGroup: 'sys',
    routes: [
      { path: '/warehouse/location', name: 'Warehouses & Bins', sectionKey: 'control', dotTone: 'green' },
      { path: '/settings/master-data', name: 'Countries, Currencies & Banks', sectionKey: 'commercial', dotTone: 'primary' },
      { path: '/settings/dictionary', name: 'Data Dictionary', sectionKey: 'commercial', dotTone: 'neutral' },
      { path: '/settings/users', name: 'User Management', sectionKey: 'admin', dotTone: 'primary' },
      { path: '/settings/departments', name: 'Departments', sectionKey: 'admin', dotTone: 'chart2' },
      { path: '/settings/api-keys', name: 'API Keys', sectionKey: 'admin', dotTone: 'amber' },
      { path: '/settings/integrations', name: 'Integrations & WCS', sectionKey: 'integrations', dotTone: 'chart2' },
      { path: '/settings/branding', name: 'Whitelabel & Logo', sectionKey: 'admin', dotTone: 'green' },
      { path: '/settings/audit-log', name: 'Audit Logs', sectionKey: 'admin', dotTone: 'neutral' },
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
