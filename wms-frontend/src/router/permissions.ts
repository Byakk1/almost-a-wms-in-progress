// Client-side RBAC matrix — a UX MIRROR of the backend @Roles decorators.
// The REAL enforcement is the backend global RolesGuard (wms-backend/src/app.module.ts);
// hiding a menu item or button here is convenience/clarity, NOT a security boundary.
//
// Keep in sync with the @Roles(...) on the backing controllers:
//   routePermissions  → each page's list/GET controller roles
//   actionPermissions → the stricter write-endpoint roles
import { useAuthStore } from '../store/auth';
import type { RouteConfig } from './routes';

export type Role =
  | 'SUPER_ADMIN'
  | 'WAREHOUSE_ADMIN'
  | 'OPERATOR'
  | 'CUSTOMER_SERVICE'
  | 'FINANCE'
  | 'CUSTOMER';

export const ALL_ROLES: Role[] = [
  'SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE', 'CUSTOMER',
];

// Readability bundles
const ADMIN: Role[] = ['SUPER_ADMIN', 'WAREHOUSE_ADMIN'];
const OPS: Role[] = ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR'];
const OPS_CS: Role[] = ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE'];

// Leaf path → roles allowed to SEE the page (mirrors the backing controller's list/GET @Roles).
// A path NOT listed is visible to all authenticated roles.
export const routePermissions: Record<string, Role[]> = {
  '/dashboard': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'], // dashboard.controller (no CUSTOMER)
  '/portal': ['CUSTOMER'], // P2-01 multi-tenant Customer Portal
  '/pda': OPS, // P2-04 handheld PDA scan workbench
  // 基础档案
  '/customer/list': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE'], // customers.controller
  '/customer/account-flow': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/product/manage': OPS_CS, // products.controller
  // 入库
  '/inbound/receiving': OPS_CS, // receiving-orders.controller
  '/inbound/receiving/add': OPS,
  '/inbound/discrepancies': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'], // receiving-discrepancies.controller
  '/inbound/putaway': OPS, // putaway-tasks
  '/inbound/putaway/diff': OPS_CS, // putaway-tasks/diffs (P1-02)
  '/inbound/putaway/rules': ADMIN, // putaway-rules CRUD (S3-T3)
  // 出库
  '/outbound/picking': OPS_CS, // outbound-orders.controller (list)
  '/outbound/wave': OPS_CS, // waves.controller (list)
  '/outbound/packing': OPS,
  '/outbound/pick-workbench': OPS, // picking-lists, outbound-orders/:id/pick
  '/outbound/shipment/main': OPS_CS, // shipments manifest (Phase C · P1-09)
  '/outbound/signout': ADMIN, // POST /outbound-orders/:id/sign is ADMIN-only
  '/outbound/exception': OPS_CS, // outbound-exceptions
  // 库内
  '/warehouse/inventory': OPS_CS, // inventory.controller (list)
  '/warehouse/inventory/check': OPS_CS, // stock-counts workbench (Phase B · P1-01)
  '/warehouse/inventory/transactions': OPS_CS, // audit inventory-transactions
  '/warehouse/replenishment': OPS_CS, // P2-06 replenishment
  '/warehouse/vas': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'], // P1-1 VAS work orders
  '/warehouse/location': OPS, // locations.controller (list)
  // 中转
  '/transit/list': OPS_CS, // transit-orders.controller (list)
  '/transit/signout': OPS,
  '/transit/box-measure': OPS,
  // 单据
  '/document/return': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  // 异常
  '/exception/center': OPS_CS, // exception-case.controller (list)
  // 财务 — staff only. CUSTOMER sees neither until an account can be tied to one customer.
  '/fee/calculator': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'], // fee.controller
  '/fee/billing': ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'], // bills.controller (list)
  '/fee/billing/generate': ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'], // bills generate
  // 系统设置（管理员）
  '/settings/audit-log': ADMIN, // audit operations
  '/settings/dictionary': ADMIN, // dictionary.controller
  // rate-cards.controller GET roles. FINANCE is included (they own pricing) and
  // OPERATOR is not — a warehouse operator has no reason to read the full
  // commercial price list.
  '/settings/rate-cards': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'],
  // users.controller GET roles — a warehouse admin sees (only) their own warehouse's staff.
  '/settings/users': ADMIN,
  // E4 billing config. Tax rates are public law and FINANCE reads them to answer
  // tax questions; writes are SUPER_ADMIN (mirrors tax-rates/surcharges controllers).
  '/settings/tax-rates': ['SUPER_ADMIN', 'FINANCE'],
  '/settings/surcharges': ['SUPER_ADMIN', 'FINANCE'],
  '/settings/api-keys': ['SUPER_ADMIN'],
  '/settings/integrations': ADMIN, // P2-02 / P2-07 / P2-08 integrations, WCS & audit chain
  // Phase 0 collaboration modules (staff only, backed by DockAppointments & Messages APIs)
  '/dock-calendar': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/messages': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  // Phase 1 dual-mode Floor Hub, stations, intercepts, print logs & logistics config
  '/floor': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE'],
  '/floor/pack-sku': OPS,
  '/floor/sort-wall': OPS,
  '/floor/intercept-hold': OPS,
  '/floor/print': OPS_CS,
  '/floor/unclaimed': OPS_CS,
  '/orders/intercepts': OPS_CS,
  '/orders/print-logs': OPS_CS,
  '/logistics/carriers': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  // Phase 2 warehouse supplies, reports, pickups, logistics rules/geo & master data
  '/inventory/supplies': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/inventory/reports': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/transit/pickups': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE'],
  '/logistics/rules': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/logistics/geo': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/logistics/zone-simulator': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'],
  '/settings/master-data': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE'],
  // Phase 3 FBA Dedicated Line (M5.1-M5.4 + S12-S15) + P1-2 LPN Containers
  '/fba/orders': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/fba/containers': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/fba/transfers': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/fba/channels': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/fba/fees': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/floor/fba-pack': OPS,
  '/floor/fba-label': OPS,
  '/floor/fba-first-mile': OPS,
  '/floor/fba-last-mile': OPS,
  // Phase 4 Finance Closeout, Announcements, Departments & Whitelabel Branding
  '/announcements': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  '/finance/templates': ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'],
  '/finance/customer-pricing': ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'],
  '/finance/receipts': ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'],
  '/finance/ledger-credit': ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'],
  '/finance/carrier-reconcile': ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'],
  '/settings/departments': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN'],
  '/settings/modules': ['SUPER_ADMIN'],
  '/settings/branding': ['SUPER_ADMIN'],
};

// Capability key → roles (mirrors the stricter backend WRITE endpoints).
export const actionPermissions: Record<string, Role[]> = {
  'outbound.create': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE'], // outbound-orders POST
  'outbound.bulkImport': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE'], // bulk-import POST
  'outbound.allocate': OPS, // outbound-orders/:id/allocate POST
  'outbound.sign': ADMIN, // outbound-orders/:id/sign POST
  'outbound.pack': OPS, // outbound-orders/:id/start-packing · /pack · /complete-packing POST
  'outbound.pick': OPS, // outbound-orders/:id/start-picking · /pick · /complete-picking POST
  'outbound.ship': OPS, // outbound-orders/:id/ship POST
  'outbound.cancel': ADMIN, // outbound-orders/:id/cancel POST; exception resolve with action CANCEL
  'outbound.exceptionResolve': OPS, // outbound-exceptions/:id/resolve POST
  'outbound.postShipClaim': ADMIN, // outbound-exceptions/:id/resolve action CLAIM_CLOSED
  'outbound.overridePricing': ['SUPER_ADMIN', 'FINANCE'], // outbound-orders/:id/override-pricing-hold (PRD-301)
  'return.create': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE'], // returns POST
  'return.operate': OPS, // returns/:id/receive|inspect|complete POST
  'return.cancel': ADMIN, // returns/:id/cancel POST
  'shipment.manage': OPS, // shipments POST · orders · ready · handover
  'shipment.cancel': ADMIN, // shipments/:id/cancel POST
  'dictionary.write': ADMIN, // dictionary create/update/delete
  'bill.generate': ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'], // bills/generate
  'location.write': ADMIN, // locations create/update/delete
  'product.write': OPS, // products create/update
  'product.safetyStock': ADMIN, // products/:id/safety-stock PUT
  'product.delete': ADMIN,
  'apiKey.manage': ['SUPER_ADMIN'], // api-keys CRUD
  'wave.manage': OPS, // wave create/release/complete/cancel
  'box.measure': OPS, // boxes/:boxNo/measure PUT
  'box.signOut': OPS, // boxes/sign-out POST
  'transit.receive': OPS, // transit-orders/:id/receive PUT
  'transit.ship': OPS, // transit-orders/:id/ship PUT
  'inventory.adjust': ADMIN, // inventory/adjust
  'stockCount.create': ADMIN, // stock-counts POST · start · request-recount · cancel
  'stockCount.count': OPS, // stock-counts/:id/count · submit-review
  'stockCount.approve': ADMIN, // stock-counts/:id/approve · cancel
  'receiving.create': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE'], // receiving-orders POST
  'receiving.receive': OPS, // receiving-orders/:id/arrive|check|receive|complete
  'receiving.closeException': ADMIN, // receiving-orders/:id/close-exception
  'discrepancy.resolve': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE'], // receiving-discrepancies/:id/request-customer|decide|resolve
  'putawayDiff.resolve': ADMIN, // putaway-tasks/diffs/:id/resolve POST (P1-02)
  'replenishment.cancel': ADMIN, // replenishment/:id/cancel POST (P2-06)
  'customer.write': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE'],
  'customer.transaction': ['SUPER_ADMIN', 'FINANCE'], // customer-transactions POST
  // rate-cards create / activate / archive / assign — deliberately tighter than
  // the OPS_CS used elsewhere, because this is commercial pricing.
  'rateCard.write': ['SUPER_ADMIN', 'FINANCE'],
  // users create / update / deactivate / reactivate / reset-password — SUPER_ADMIN only.
  'user.write': ['SUPER_ADMIN'],
  // E4: mark-paid and finalize — FINANCE + SUPER_ADMIN only. CS is deliberately
  // excluded: confirming cash receipt is an internal-control function.
  'bill.pay': ['SUPER_ADMIN', 'FINANCE'],
  'bill.finalize': ['SUPER_ADMIN', 'FINANCE'],
  // tax-rates / surcharges create / update — SUPER_ADMIN only (controllers).
  'billing.config': ['SUPER_ADMIN'],
  // Phase 0: Warehouse CRUD & Collaboration modules
  'warehouse.write': ['SUPER_ADMIN'],
  'dock.write': OPS_CS,
  'dock.cancel': ADMIN,
  'messages.write': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE'],
  // Phase 1: Intercepts, Printing, Exports & Logistics
  'intercept.create': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE'],
  'intercept.operate': OPS,
  'intercept.cancel': ADMIN,
  'printer.write': ADMIN,
  'logistics.write': ADMIN,
  'export.templateWrite': ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE'],
};

export function hasRole(allowed: Role[] | undefined, role: string | null | undefined): boolean {
  if (!allowed) return true; // unlisted ⇒ open to all authenticated users
  if (!role) return false;
  return allowed.includes(role as Role);
}

export function canAccessPath(path: string, role: string | null | undefined): boolean {
  const cleanPath = path.split('?')[0];
  return hasRole(routePermissions[cleanPath], role);
}

export function canDoAction(actionKey: string, role: string | null | undefined): boolean {
  return hasRole(actionPermissions[actionKey], role);
}

// Recursively drop menu entries the role or active system module config can't see; prune parent groups left empty.
export function filterMenuByRole(
  routes: RouteConfig[],
  role: string | null | undefined,
  isModuleEnabled?: (moduleKey?: RouteConfig['moduleKey']) => boolean,
): RouteConfig[] {
  const out: RouteConfig[] = [];
  for (const r of routes) {
    if (isModuleEnabled && !isModuleEnabled(r.moduleKey)) continue;
    if (r.routes && r.routes.length) {
      const kids = filterMenuByRole(r.routes, role, isModuleEnabled);
      if (kids.some((k) => !k.hideInMenu)) {
        out.push({ ...r, routes: kids });
      }
    } else if (canAccessPath(r.path, role)) {
      out.push(r);
    }
  }
  return out;
}

// First navigable leaf path in a (already role-filtered) menu tree — used as a landing fallback.
export function firstLeafPath(routes: RouteConfig[]): string | undefined {
  for (const r of routes) {
    if (r.routes && r.routes.length) {
      const found = firstLeafPath(r.routes);
      if (found) return found;
    } else if (r.path && !r.hideInMenu) {
      return r.path;
    }
  }
  return undefined;
}

// ── hooks ──
export function useRole(): string | undefined {
  return useAuthStore((s) => s.userInfo?.role);
}

export function useCan(check?: Role[] | string): boolean {
  const role = useRole();
  if (check === undefined) return true;
  if (Array.isArray(check)) return hasRole(check, role);
  return canDoAction(check, role);
}
