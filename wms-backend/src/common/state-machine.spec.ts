import {
  assertTransition,
  BOX_TRANSITIONS,
  OUTBOUND_TRANSITIONS,
  RATE_CARD_TRANSITIONS,
  RECEIVING_TRANSITIONS,
  RETURN_ORDER_TRANSITIONS,
  SHIPMENT_MANIFEST_TRANSITIONS,
  statusLabel,
  STOCK_COUNT_TRANSITIONS,
  TRANSIT_TRANSITIONS,
  WAVE_TRANSITIONS,
} from './state-machine';
import { StaleStateException } from './stale-state.exception';

describe('state-machine invariants', () => {
  const allMachines = [
    ['RECEIVING', RECEIVING_TRANSITIONS],
    ['OUTBOUND', OUTBOUND_TRANSITIONS],
    ['WAVE', WAVE_TRANSITIONS],
    ['BOX', BOX_TRANSITIONS],
    ['RATE_CARD', RATE_CARD_TRANSITIONS],
    ['TRANSIT', TRANSIT_TRANSITIONS],
    ['STOCK_COUNT', STOCK_COUNT_TRANSITIONS],
    ['RETURN_ORDER', RETURN_ORDER_TRANSITIONS],
    ['SHIPMENT_MANIFEST', SHIPMENT_MANIFEST_TRANSITIONS],
  ] as const;

  it.each(allMachines)('%s: every status has a Chinese label and valid targets', (_name, machine) => {
    const keys = Object.keys(machine);
    expect(keys.length).toBeGreaterThan(0);
    for (const status of keys) {
      const label = statusLabel(machine, status);
      expect(label).not.toBe(status);
      for (const next of machine[status] ?? []) {
        expect(keys).toContain(next);
      }
    }
  });

  it('throws 409 StaleStateException with STALE_STATE code and refresh hint on illegal transition', () => {
    try {
      assertTransition('SIGNED', 'CANCELLED', OUTBOUND_TRANSITIONS, '出库单');
      fail('expected StaleStateException');
    } catch (err) {
      expect(err).toBeInstanceOf(StaleStateException);
      const ex = err as StaleStateException;
      expect(ex.getStatus()).toBe(409);
      const body = ex.getResponse() as Record<string, unknown>;
      expect(body.code).toBe('STALE_STATE');
      expect(String(body.message)).toContain('已签收');
      expect(String(body.message)).toContain('请刷新页面');
    }
  });

  it('enforces RateCard immutability: ACTIVE cannot revert to DRAFT', () => {
    expect(() => assertTransition('DRAFT', 'ACTIVE', RATE_CARD_TRANSITIONS)).not.toThrow();
    expect(() => assertTransition('ACTIVE', 'ARCHIVED', RATE_CARD_TRANSITIONS)).not.toThrow();
    expect(() => assertTransition('ACTIVE', 'DRAFT', RATE_CARD_TRANSITIONS)).toThrow(
      StaleStateException,
    );
    expect(() => assertTransition('ARCHIVED', 'ACTIVE', RATE_CARD_TRANSITIONS)).toThrow(
      StaleStateException,
    );
  });

  it('allows legal exception recovery and blocks terminal transitions', () => {
    expect(() => assertTransition('EXCEPTION', 'PENDING', OUTBOUND_TRANSITIONS)).not.toThrow();
    expect(() => assertTransition('EXCEPTION', 'CANCELLED', OUTBOUND_TRANSITIONS)).not.toThrow();
    expect(() => assertTransition('PUTAWAY_COMPLETED', 'ARRIVED', RECEIVING_TRANSITIONS)).toThrow(
      StaleStateException,
    );
  });
});
