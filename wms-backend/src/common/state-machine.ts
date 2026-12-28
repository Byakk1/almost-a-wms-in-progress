import { StaleStateException } from './stale-state.exception';

/**
 * Generic state machine utility.
 * Defines allowed transitions and enforces them at runtime.
 * Prevents frontend or accidental code from setting arbitrary statuses.
 */

export type TransitionMap<S extends string> = Partial<Record<S, S[]>>;

export function assertTransition<S extends string>(
  current: S,
  target: S,
  transitions: TransitionMap<S>,
  entityLabel = '单据',
): void {
  const allowed = transitions[current];
  if (!allowed || !allowed.includes(target)) {
    // A refused transition almost always means the operator's screen is out of date
    // (someone else already moved the record on), so it is a 409 with a refresh
    // instruction rather than a 400 listing enum names.
    throw new StaleStateException(
      `${entityLabel}当前状态为「${statusLabel(transitions, current)}」，无法执行此操作。请刷新页面。`,
    );
  }
}

// ─── Inbound (Receiving Order) State Machine ────────────────────────

export const RECEIVING_TRANSITIONS: TransitionMap<string> = {
  PENDING:            ['ARRIVED', 'EXCEPTION', 'CHECKING'],
  ARRIVED:            ['CHECKING', 'EXCEPTION'],
  CHECKING:           ['RECEIVING', 'EXCEPTION'],
  RECEIVING:          ['COMPLETED', 'EXCEPTION'],
  COMPLETED:          ['PUTAWAY_PENDING'],
  PUTAWAY_PENDING:    ['PUTAWAY_PARTIAL', 'PUTAWAY_COMPLETED'],
  PUTAWAY_PARTIAL:    ['PUTAWAY_COMPLETED'],
  PUTAWAY_COMPLETED:  [],  // terminal
  EXCEPTION:          ['EXCEPTION_CLOSED', 'CHECKING'],
  EXCEPTION_CLOSED:   [],  // terminal
};

// ─── Outbound State Machine ─────────────────────────────────────────

export const OUTBOUND_TRANSITIONS: TransitionMap<string> = {
  PENDING:         ['ON_HOLD_FUNDS', 'ON_HOLD_PRICING', 'ALLOCATED', 'CANCELLED', 'EXCEPTION'],
  ON_HOLD_FUNDS:   ['PENDING', 'ON_HOLD_PRICING', 'ALLOCATED', 'CANCELLED'],
  ON_HOLD_PRICING: ['PENDING', 'ON_HOLD_FUNDS', 'ALLOCATED', 'CANCELLED'],
  ALLOCATED:       ['WAVE_ASSIGNED', 'PICKING', 'CANCELLED', 'EXCEPTION'],
  WAVE_ASSIGNED:  ['PICKING', 'ALLOCATED', 'CANCELLED', 'EXCEPTION'],  // ALLOCATED = un-assign on wave cancel
  PICKING:        ['PICKED', 'EXCEPTION'],
  PICKED:         ['PACKING', 'EXCEPTION'],
  PACKING:        ['PACKED', 'EXCEPTION'],
  PACKED:         ['SHIPPED', 'EXCEPTION'],
  SHIPPED:        ['SIGNED', 'EXCEPTION'],
  SIGNED:         [],  // terminal
  EXCEPTION:      ['PENDING', 'CANCELLED', 'SHIPPED', 'SIGNED'],
  CANCELLED:      [],  // terminal
};

// ─── Wave State Machine (Sprint 5 item 3) ───────────────────────────

export const WAVE_TRANSITIONS: TransitionMap<string> = {
  PENDING:    ['RELEASED', 'CANCELLED'],
  RELEASED:   ['COMPLETED'],
  COMPLETED:  [],  // terminal
  CANCELLED:  [],  // terminal
};

// ─── Box (carton) State Machine ─────────────────────────────────────

export const BOX_TRANSITIONS: TransitionMap<string> = {
  PENDING:     ['MEASURED'],
  MEASURED:    ['SIGNED_OUT'],
  SIGNED_OUT:  [],  // terminal
};

// ─── Rate Card (价卡) State Machine ──────────────────────────────────
// There is no ACTIVE → DRAFT edge on purpose: an ACTIVE card may already have
// priced a bill, so its numbers are frozen. A price change means a NEW card with
// a later effectiveAt — the old one is ARCHIVED, never rewritten.

export const RATE_CARD_TRANSITIONS: TransitionMap<string> = {
  DRAFT:          ['PENDING_REVIEW', 'ACTIVE', 'ARCHIVED'],
  PENDING_REVIEW: ['ACTIVE', 'REJECTED', 'DRAFT'],
  REJECTED:       ['DRAFT', 'PENDING_REVIEW', 'ARCHIVED'],
  ACTIVE:         ['ARCHIVED'],
  ARCHIVED:       [],  // terminal
};

// ─── Transit Order State Machine ────────────────────────────────────

export const TRANSIT_TRANSITIONS: TransitionMap<string> = {
  PENDING:  ['RECEIVED'],
  RECEIVED: ['SHIPPED'],
  SHIPPED:  [],  // terminal
};

// ─── Stock Count State Machine (Phase B · P1-01) ────────────────────

export const STOCK_COUNT_TRANSITIONS: TransitionMap<string> = {
  DRAFT:     ['COUNTING', 'CANCELLED'],
  COUNTING:  ['REVIEW', 'CANCELLED'],
  REVIEW:    ['COUNTING', 'APPROVED', 'CANCELLED'],
  APPROVED:  [],  // terminal
  CANCELLED: [],  // terminal
};

// ─── Return Order State Machine (Phase C · P1-04) ───────────────────

export const RETURN_ORDER_TRANSITIONS: TransitionMap<string> = {
  EXPECTED:   ['RECEIVED', 'CANCELLED'],
  RECEIVED:   ['INSPECTING', 'COMPLETED', 'CANCELLED'],
  INSPECTING: ['COMPLETED', 'CANCELLED'],
  COMPLETED:  [],  // terminal
  CANCELLED:  [],  // terminal
};

// ─── Shipment Manifest State Machine (Phase C · P1-09) ──────────────

export const SHIPMENT_MANIFEST_TRANSITIONS: TransitionMap<string> = {
  DRAFT:       ['READY', 'HANDED_OVER', 'CANCELLED'],
  READY:       ['HANDED_OVER', 'CANCELLED'],
  HANDED_OVER: [],  // terminal
  CANCELLED:   [],  // terminal
};

// ─── Customer Bill State Machine ─────────────────────────────────────
// A paid provisional bill whose finalize() discovers a positive delta
// re-opens once from `paid` -> `partially_paid` (while `isProvisional`
// flips true -> false irreversibly), then settles via `partially_paid` -> `paid`.

export const BILL_TRANSITIONS: TransitionMap<string> = {
  unpaid:         ['partially_paid', 'paid'],
  partially_paid: ['partially_paid', 'paid'],
  paid:           ['partially_paid'],
};

// ─── Putaway Task State Machine ──────────────────────────────────────

export const PUTAWAY_TASK_TRANSITIONS: TransitionMap<string> = {
  PENDING:     ['IN_PROGRESS', 'COMPLETED'],
  IN_PROGRESS: ['COMPLETED'],
  COMPLETED:   [],  // terminal
};

// ─── Replenishment Task State Machine (P2-06) ────────────────────────

export const REPLENISHMENT_TRANSITIONS: TransitionMap<string> = {
  PENDING:     ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED:   [],  // terminal
  CANCELLED:   [],  // terminal
};

// ─── WCS / AGV Equipment Task State Machine (P2-07) ──────────────────

export const EQUIPMENT_TASK_TRANSITIONS: TransitionMap<string> = {
  PENDING:     ['DISPATCHED', 'FAILED'],
  DISPATCHED:  ['ACKED', 'COMPLETED', 'TIMEOUT', 'FAILED', 'COMPENSATED'],
  ACKED:       ['COMPLETED', 'TIMEOUT', 'FAILED', 'COMPENSATED'],
  TIMEOUT:     ['COMPENSATED'],
  FAILED:      ['COMPENSATED'],
  COMPLETED:   [],  // terminal
  COMPENSATED: [],  // terminal
};

// ─── Exception Case State Machine ────────────────────────────────────

export const EXCEPTION_CASE_TRANSITIONS: TransitionMap<string> = {
  OPEN:        ['IN_PROGRESS', 'RESOLVED', 'CANCELLED'],
  IN_PROGRESS: ['RESOLVED', 'CANCELLED'],
  RESOLVED:    ['CLOSED', 'CANCELLED'],
  CLOSED:      [],  // terminal
  CANCELLED:   [],  // terminal
};

// ─── Phase 0: Dock Appointment State Machine ─────────────────────────

export const DOCK_APPOINTMENT_TRANSITIONS: TransitionMap<string> = {
  SCHEDULED:   ['CHECKED_IN', 'IN_PROGRESS', 'CANCELLED'],
  CHECKED_IN:  ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED:   [],  // terminal
  CANCELLED:   [],  // terminal
};

// ─── Phase 1: Order Intercept & Secondary Sort State Machines ────────

export const ORDER_INTERCEPT_TRANSITIONS: TransitionMap<string> = {
  REQUESTED:          ['LOGISTICS_NOTIFIED', 'WAREHOUSE_HOLDING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  LOGISTICS_NOTIFIED: ['WAREHOUSE_HOLDING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  WAREHOUSE_HOLDING:  ['COMPLETED', 'FAILED', 'CANCELLED'],
  COMPLETED:          [],  // terminal
  FAILED:             [],  // terminal
  CANCELLED:          [],  // terminal
};

export const SECONDARY_SORT_TRANSITIONS: TransitionMap<string> = {
  OPEN:      ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],  // terminal
  CANCELLED: [],  // terminal
};

// ─── Phase 2: Serials, Unclaimed Parcels, Pickups & Transit Dispatches ─

export const SERIAL_TRANSITIONS: TransitionMap<string> = {
  IN_STOCK:       ['BOUND_OUTBOUND', 'DAMAGED', 'SCRAPPED'],
  BOUND_OUTBOUND: ['IN_STOCK', 'SHIPPED'],
  SHIPPED:        ['RETURNED'],
  RETURNED:       ['IN_STOCK', 'DAMAGED', 'SCRAPPED'],
  DAMAGED:        ['IN_STOCK', 'SCRAPPED'],
  SCRAPPED:       [],  // terminal
};

export const UNCLAIMED_PARCEL_TRANSITIONS: TransitionMap<string> = {
  UNCLAIMED:           ['CLAIM_REQUESTED', 'CLAIMED', 'DISPOSED'],
  CLAIM_REQUESTED:     ['CLAIMED', 'UNCLAIMED', 'DISPOSED'],
  CLAIMED:             ['CONVERTED_RECEIVING', 'CONVERTED_RETURN', 'DISPOSED'],
  CONVERTED_RECEIVING: [],  // terminal
  CONVERTED_RETURN:    [],  // terminal
  DISPOSED:            [],  // terminal
};

export const PICKUP_ORDER_TRANSITIONS: TransitionMap<string> = {
  REQUESTED: ['SCHEDULED', 'CANCELLED'],
  SCHEDULED: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['CONVERTED'],
  CONVERTED: [],  // terminal
  CANCELLED: [],  // terminal
};

export const TRANSIT_DISPATCH_TRANSITIONS: TransitionMap<string> = {
  DRAFT:      ['DISPATCHED', 'CANCELLED'],
  DISPATCHED: ['COMPLETED'],
  COMPLETED:  [],  // terminal
  CANCELLED:  [],  // terminal
};

// ─── Phase 3: FBA Order & FBA Transfer State Machines ────────────────

export const FBA_ORDER_TRANSITIONS: TransitionMap<string> = {
  PENDING:    ['ALLOCATED', 'CANCELLED'],
  ALLOCATED:  ['PICKING', 'PICKED', 'CANCELLED'],
  PICKING:    ['PICKED', 'CANCELLED'],
  PICKED:     ['PACKED', 'CANCELLED'],
  PACKED:     ['LABELED', 'DISPATCHED', 'CANCELLED'],
  LABELED:    ['DISPATCHED'],
  DISPATCHED: [],  // terminal
  CANCELLED:  [],  // terminal
};

export const FBA_TRANSFER_TRANSITIONS: TransitionMap<string> = {
  PENDING:               ['FIRST_MILE_RECEIVED', 'EXCEPTION', 'CANCELLED'],
  FIRST_MILE_RECEIVED:   ['PACKED_LABELED', 'EXCEPTION', 'CANCELLED'],
  PACKED_LABELED:        ['FIRST_MILE_DISPATCHED', 'LAST_MILE_DISPATCHED', 'EXCEPTION', 'CANCELLED'],
  FIRST_MILE_DISPATCHED: ['LAST_MILE_RECEIVED', 'EXCEPTION'],
  LAST_MILE_RECEIVED:    ['LAST_MILE_DISPATCHED', 'EXCEPTION'],
  LAST_MILE_DISPATCHED:  ['COMPLETED', 'EXCEPTION'],
  EXCEPTION:             ['PENDING', 'FIRST_MILE_RECEIVED', 'PACKED_LABELED', 'FIRST_MILE_DISPATCHED', 'LAST_MILE_RECEIVED', 'CANCELLED'],
  COMPLETED:             [],  // terminal
  CANCELLED:             [],  // terminal
};

// ─── Phase 4: Payment Notices, Credit Limit Applications, Manual Charges & Announcements ─

export const PAYMENT_NOTICE_TRANSITIONS: TransitionMap<string> = {
  PENDING:  ['VERIFIED', 'REJECTED'],
  VERIFIED: [],  // terminal
  REJECTED: [],  // terminal
};

export const CREDIT_APP_TRANSITIONS: TransitionMap<string> = {
  PENDING:  ['APPROVED', 'REJECTED'],
  APPROVED: [],  // terminal
  REJECTED: [],  // terminal
};

export const MANUAL_CHARGE_TRANSITIONS: TransitionMap<string> = {
  PENDING: ['BILLED', 'VOID'],
  BILLED:  [],  // terminal
  VOID:    [],  // terminal
};

export const ANNOUNCEMENT_TRANSITIONS: TransitionMap<string> = {
  DRAFT:     ['PUBLISHED', 'ARCHIVED'],
  PUBLISHED: ['ARCHIVED', 'DRAFT'],
  ARCHIVED:  ['DRAFT'],
};

// ─── P1-1: Value-Added Service (VAS) Work Order State Machine ────────

export const VAS_WORK_ORDER_TRANSITIONS: TransitionMap<string> = {
  DRAFT:                  ['QUOTED_PENDING_CONFIRM', 'MATERIAL_FROZEN', 'CANCELLED'],
  QUOTED_PENDING_CONFIRM: ['MATERIAL_FROZEN', 'CANCELLED'],
  MATERIAL_FROZEN:        ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS:            ['QC_REVIEW', 'CANCELLED'],
  QC_REVIEW:              ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
  COMPLETED:              [], // terminal
  CANCELLED:              [], // terminal
};

// ─── P1-2: FBA LPN Container (Pallet / Transit Carton) State Machine ──

export const LPN_CONTAINER_TRANSITIONS: TransitionMap<string> = {
  IN_STORAGE: ['STAGED', 'DISPATCHED'],
  STAGED:     ['IN_STORAGE', 'DISPATCHED'],
  DISPATCHED: [], // terminal
};

// ─── P1-3: Carrier Bill Import Reconciliation State Machine ──────────

export const CARRIER_BILL_IMPORT_TRANSITIONS: TransitionMap<string> = {
  UPLOADED:   ['RECONCILED', 'CLOSED'],
  RECONCILED: ['CLOSED'],
  CLOSED:     [], // terminal
};

// ─── S2-T2: ASN Receiving Discrepancy State Machine ─────────────────

export const RECEIVING_DISCREPANCY_TRANSITIONS: TransitionMap<string> = {
  OPEN:             ['WAITING_CUSTOMER', 'APPROVED', 'REJECTED', 'RESOLVED', 'CLOSED'],
  WAITING_CUSTOMER: ['APPROVED', 'REJECTED', 'CLOSED'],
  APPROVED:         ['RESOLVED', 'CLOSED'],
  REJECTED:         ['RESOLVED', 'CLOSED'],
  RESOLVED:         ['CLOSED'],
  CLOSED:           [], // terminal
};

// ─── PRD-407: Formal Credit Note & Customer Bill Dispute State Machines ──

export const CREDIT_NOTE_TRANSITIONS: TransitionMap<string> = {
  DRAFT:    ['APPROVED', 'VOID'],
  APPROVED: ['APPLIED', 'VOID'],
  APPLIED:  [], // terminal
  VOID:     [], // terminal
};

export const BILL_DISPUTE_TRANSITIONS: TransitionMap<string> = {
  OPEN:              ['UNDER_REVIEW', 'RESOLVED_CREDITED', 'RESOLVED_REJECTED'],
  UNDER_REVIEW:      ['RESOLVED_CREDITED', 'RESOLVED_REJECTED'],
  RESOLVED_CREDITED: [], // terminal
  RESOLVED_REJECTED: [], // terminal
};

// ─── Status labels (operator-facing messages) ───────────────────────
// Same wording as the status tags on the frontend list pages.

const STATUS_LABELS = new Map<TransitionMap<string>, Record<string, string>>([
  [RECEIVING_TRANSITIONS, {
    PENDING: '待到货', ARRIVED: '已到货', CHECKING: '验货中', RECEIVING: '收货中', COMPLETED: '收货完成',
    PUTAWAY_PENDING: '待上架', PUTAWAY_PARTIAL: '部分上架', PUTAWAY_COMPLETED: '上架完成',
    EXCEPTION: '异常', EXCEPTION_CLOSED: '异常已关闭',
  }],
  [OUTBOUND_TRANSITIONS, {
    PENDING: '待分配', ON_HOLD_FUNDS: '欠费挂起', ON_HOLD_PRICING: '待核价挂起', ALLOCATED: '已分配', WAVE_ASSIGNED: '已加波次', PICKING: '拣货中', PICKED: '拣货完成',
    PACKING: '打包中', PACKED: '已打包', SHIPPED: '已发货', SIGNED: '已签收', EXCEPTION: '异常', CANCELLED: '已取消',
  }],
  [WAVE_TRANSITIONS, { PENDING: '待发放', RELEASED: '已发放', COMPLETED: '已完成', CANCELLED: '已取消' }],
  [BOX_TRANSITIONS, { PENDING: '待测量', MEASURED: '已测量', SIGNED_OUT: '已签出' }],
  [RATE_CARD_TRANSITIONS, {
    DRAFT: '草稿', PENDING_REVIEW: '待审核', REJECTED: '已驳回', ACTIVE: '已启用', ARCHIVED: '已归档',
  }],
  [TRANSIT_TRANSITIONS, { PENDING: '待收货', RECEIVED: '已收货', SHIPPED: '已发出' }],
  [STOCK_COUNT_TRANSITIONS, { DRAFT: '草稿', COUNTING: '盘点中', REVIEW: '待审批', APPROVED: '已审批', CANCELLED: '已取消' }],
  [RETURN_ORDER_TRANSITIONS, { EXPECTED: '预报中', RECEIVED: '已收货', INSPECTING: '质检中', COMPLETED: '已完成', CANCELLED: '已取消' }],
  [SHIPMENT_MANIFEST_TRANSITIONS, { DRAFT: '草稿', READY: '待交接', HANDED_OVER: '已交接', CANCELLED: '已取消' }],
  [BILL_TRANSITIONS, { unpaid: '待付款', partially_paid: '部分已付', paid: '已结清' }],
  [PUTAWAY_TASK_TRANSITIONS, { PENDING: '待上架', IN_PROGRESS: '上架中', COMPLETED: '已完成' }],
  [REPLENISHMENT_TRANSITIONS, { PENDING: '待补货', IN_PROGRESS: '补货中', COMPLETED: '已完成', CANCELLED: '已取消' }],
  [EQUIPMENT_TASK_TRANSITIONS, {
    PENDING: '待下发', DISPATCHED: '已下发', ACKED: '已回执',
    TIMEOUT: '已超时', FAILED: '已失败', COMPLETED: '已完成', COMPENSATED: '已补偿',
  }],
  [EXCEPTION_CASE_TRANSITIONS, {
    OPEN: '待处理', IN_PROGRESS: '处理中', RESOLVED: '已解决', CLOSED: '已关闭', CANCELLED: '已取消',
  }],
  [DOCK_APPOINTMENT_TRANSITIONS, {
    SCHEDULED: '已预约', CHECKED_IN: '已签到', IN_PROGRESS: '作业中', COMPLETED: '已完工', CANCELLED: '已取消',
  }],
  [ORDER_INTERCEPT_TRANSITIONS, {
    REQUESTED: '已申请拦截', LOGISTICS_NOTIFIED: '已通知物流拦截', WAREHOUSE_HOLDING: '仓内找货截留中',
    COMPLETED: '拦截完成', FAILED: '拦截失败', CANCELLED: '已取消拦截',
  }],
  [SECONDARY_SORT_TRANSITIONS, {
    OPEN: '分拣中', COMPLETED: '分拣完成', CANCELLED: '已取消',
  }],
  [SERIAL_TRANSITIONS, {
    IN_STOCK: '在库可用', BOUND_OUTBOUND: '已绑定出库', SHIPPED: '已出库',
    RETURNED: '已退回', DAMAGED: '已破损', SCRAPPED: '已报废',
  }],
  [UNCLAIMED_PARCEL_TRANSITIONS, {
    UNCLAIMED: '待认领', CLAIM_REQUESTED: '客户申请认领中', CLAIMED: '已确认归属',
    CONVERTED_RECEIVING: '已转入库单', CONVERTED_RETURN: '已转退件单', DISPOSED: '已销毁处置',
  }],
  [PICKUP_ORDER_TRANSITIONS, {
    REQUESTED: '待排车', SCHEDULED: '已排车', PICKED_UP: '已提货',
    CONVERTED: '已转中转单', CANCELLED: '已取消',
  }],
  [TRANSIT_DISPATCH_TRANSITIONS, {
    DRAFT: '待发运', DISPATCHED: '已发运签出', COMPLETED: '已签收完成', CANCELLED: '已取消',
  }],
  [FBA_ORDER_TRANSITIONS, {
    PENDING: '待分配', ALLOCATED: '已分配库存', PICKING: '拣货中', PICKED: '拣货完成',
    PACKED: '已装箱', LABELED: '已贴标核验', DISPATCHED: '已签出派送', CANCELLED: '已取消',
  }],
  [FBA_TRANSFER_TRANSITIONS, {
    PENDING: '待头程到货', FIRST_MILE_RECEIVED: '头程已收货', PACKED_LABELED: '已装箱贴标',
    FIRST_MILE_DISPATCHED: '头程已签出', LAST_MILE_RECEIVED: '尾程已收货',
    LAST_MILE_DISPATCHED: '尾程已签出', COMPLETED: '已送达FC', EXCEPTION: '转运异常', CANCELLED: '已取消',
  }],
  [PAYMENT_NOTICE_TRANSITIONS, {
    PENDING: '待审核入账', VERIFIED: '已核销入账', REJECTED: '已驳回',
  }],
  [CREDIT_APP_TRANSITIONS, {
    PENDING: '待财务审核', APPROVED: '已批准调额', REJECTED: '已驳回',
  }],
  [MANUAL_CHARGE_TRANSITIONS, {
    PENDING: '待出账', BILLED: '已入账单', VOID: '已作废',
  }],
  [ANNOUNCEMENT_TRANSITIONS, {
    DRAFT: '草稿', PUBLISHED: '已发布', ARCHIVED: '已归档',
  }],
  [VAS_WORK_ORDER_TRANSITIONS, {
    DRAFT: '草稿',
    QUOTED_PENDING_CONFIRM: '已报价待货主确认',
    MATERIAL_FROZEN: '已锁库待作业',
    IN_PROGRESS: '车间作业中',
    QC_REVIEW: '待质检复核',
    COMPLETED: '已完工入账',
    CANCELLED: '已取消',
  }],
  [LPN_CONTAINER_TRANSITIONS, {
    IN_STORAGE: '在库计租中',
    STAGED: '已移至待发区',
    DISPATCHED: '已签出离仓',
  }],
  [CARRIER_BILL_IMPORT_TRANSITIONS, {
    UPLOADED: '已导入待核销',
    RECONCILED: '已核销待关账',
    CLOSED: '已核销关账',
  }],
  [RECEIVING_DISCREPANCY_TRANSITIONS, {
    OPEN: '待处理',
    WAITING_CUSTOMER: '待货主确认',
    APPROVED: '货主已确认',
    REJECTED: '货主已驳回',
    RESOLVED: '已执行处置',
    CLOSED: '已关闭',
  }],
  [CREDIT_NOTE_TRANSITIONS, {
    DRAFT: '草稿待审',
    APPROVED: '已审核待冲抵',
    APPLIED: '已冲抵入账',
    VOID: '已作废',
  }],
  [BILL_DISPUTE_TRANSITIONS, {
    OPEN: '待受理争议',
    UNDER_REVIEW: '财务核查中',
    RESOLVED_CREDITED: '已裁定调减',
    RESOLVED_REJECTED: '已驳回争议',
  }],
]);

/** Chinese label for a status of the given machine; unknown values fall back to the raw code. */
export function statusLabel<S extends string>(transitions: TransitionMap<S>, status: S): string {
  return STATUS_LABELS.get(transitions as TransitionMap<string>)?.[status] ?? status;
}

