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
  PENDING:        ['ALLOCATED', 'CANCELLED', 'EXCEPTION'],
  ALLOCATED:      ['WAVE_ASSIGNED', 'PICKING', 'CANCELLED', 'EXCEPTION'],
  WAVE_ASSIGNED:  ['PICKING', 'ALLOCATED', 'CANCELLED', 'EXCEPTION'],  // ALLOCATED = un-assign on wave cancel
  PICKING:        ['PICKED', 'EXCEPTION'],
  PICKED:         ['PACKING', 'EXCEPTION'],
  PACKING:        ['PACKED', 'EXCEPTION'],
  PACKED:         ['SHIPPED', 'EXCEPTION'],
  SHIPPED:        ['SIGNED'],
  SIGNED:         [],  // terminal
  EXCEPTION:      ['PENDING', 'CANCELLED'],  // can retry or cancel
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
  DRAFT:     ['ACTIVE', 'ARCHIVED'],
  ACTIVE:    ['ARCHIVED'],
  ARCHIVED:  [],  // terminal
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
    PENDING: '待分配', ALLOCATED: '已分配', WAVE_ASSIGNED: '已加波次', PICKING: '拣货中', PICKED: '拣货完成',
    PACKING: '打包中', PACKED: '已打包', SHIPPED: '已发货', SIGNED: '已签收', EXCEPTION: '异常', CANCELLED: '已取消',
  }],
  [WAVE_TRANSITIONS, { PENDING: '待发放', RELEASED: '已发放', COMPLETED: '已完成', CANCELLED: '已取消' }],
  [BOX_TRANSITIONS, { PENDING: '待测量', MEASURED: '已测量', SIGNED_OUT: '已签出' }],
  [RATE_CARD_TRANSITIONS, { DRAFT: '草稿', ACTIVE: '已启用', ARCHIVED: '已归档' }],
]);

/** Chinese label for a status of the given machine; unknown values fall back to the raw code. */
export function statusLabel<S extends string>(transitions: TransitionMap<S>, status: S): string {
  return STATUS_LABELS.get(transitions as TransitionMap<string>)?.[status] ?? status;
}

