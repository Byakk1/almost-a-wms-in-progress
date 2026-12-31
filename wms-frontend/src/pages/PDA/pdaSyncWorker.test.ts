import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdaOutboxItem } from './pdaOfflineDb';

const outboxStore = new Map<string, PdaOutboxItem>();

vi.mock('./pdaOfflineDb', () => ({
  listOutboxItems: vi.fn(async () =>
    Array.from(outboxStore.values())
      .map((item) => ({ ...item }))
      .sort((a, b) => a.createdAt - b.createdAt),
  ),
  updateOutboxItem: vi.fn(async (item: PdaOutboxItem) => {
    outboxStore.set(item.id, { ...item });
  }),
  deleteOutboxItem: vi.fn(async (id: string) => {
    outboxStore.delete(id);
  }),
  getWaveBundle: vi.fn(async () => undefined),
  saveWaveBundle: vi.fn(async () => undefined),
}));

const requestMock = vi.fn();

vi.mock('../../utils/request', () => ({
  default: (...args: unknown[]) => requestMock(...args),
  serverMessage: (error: any): string | undefined => {
    const m = error?.response?.data?.message;
    if (Array.isArray(m)) return m[0];
    return typeof m === 'string' && m ? m : undefined;
  },
}));

import { flushPdaOutbox, isTransientInFlightConflict } from './pdaSyncWorker';

function seedItem(overrides: Partial<PdaOutboxItem> = {}): PdaOutboxItem {
  const item: PdaOutboxItem = {
    id: overrides.id ?? 'pda-key-001',
    kind: overrides.kind ?? 'WAVE_PICK',
    method: overrides.method ?? 'POST',
    url: overrides.url ?? '/outbound-orders/ord-1/pick',
    payload: overrides.payload ?? { sku: 'SKU-1', qty: 2, locationCode: 'A-01-01' },
    summary: overrides.summary ?? 'Pick SKU-1 x2',
    status: overrides.status ?? 'PENDING',
    attempts: overrides.attempts ?? 0,
    httpStatus: overrides.httpStatus ?? null,
    lastError: overrides.lastError ?? null,
    createdAt: overrides.createdAt ?? 1000,
    waveId: overrides.waveId,
    stepId: overrides.stepId,
    outboundOrderId: overrides.outboundOrderId,
  };
  outboxStore.set(item.id, item);
  return item;
}

describe('P1-2 PDA Outbox Sync Worker (pdaSyncWorker.ts)', () => {
  beforeEach(() => {
    outboxStore.clear();
    requestMock.mockReset();
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true },
      writable: true,
      configurable: true,
    });
  });

  it('keeps 409 IDEMPOTENCY_IN_FLIGHT as PENDING with pausedByNetwork=true and does NOT mark CONFLICT', async () => {
    seedItem({ id: 'pda-inflight-1', createdAt: 1000 });
    seedItem({ id: 'pda-inflight-2', createdAt: 2000 });

    requestMock.mockRejectedValueOnce({
      response: {
        status: 409,
        headers: { 'retry-after': '5' },
        data: {
          code: 'IDEMPOTENCY_IN_FLIGHT',
          message: '相同 Idempotency-Key 的请求正在处理中，请稍后重试',
        },
      },
    });

    const summary = await flushPdaOutbox();

    expect(summary).toEqual({
      syncedCount: 0,
      conflictCount: 0,
      remainingPending: 2,
      pausedByNetwork: true,
    });
    // Must pause FIFO loop without firing the 2nd item while 1st is in-flight
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { 'Idempotency-Key': 'pda-inflight-1' },
        timeout: 20_000,
        silentError: true,
      }),
    );
    const first = outboxStore.get('pda-inflight-1');
    expect(first?.status).toBe('PENDING');
    expect(first?.attempts).toBe(1);
    expect(first?.httpStatus).toBe(409);

    // Backwards-compatible detection checks
    expect(
      isTransientInFlightConflict({
        response: { status: 409, headers: { 'retry-after': '5' }, data: {} },
      }),
    ).toBe(true);
    expect(
      isTransientInFlightConflict({
        response: { status: 409, data: { message: '相同 Idempotency-Key 的请求正在处理中' } },
      }),
    ).toBe(true);
    expect(
      isTransientInFlightConflict({
        response: { status: 409, data: { code: 'STALE_STATE', message: 'Order already shipped' } },
      }),
    ).toBe(false);
  });

  it('isolates permanent business 409 to CONFLICT and continues replaying subsequent items', async () => {
    seedItem({ id: 'pda-stale-1', createdAt: 1000 });
    seedItem({ id: 'pda-ok-2', createdAt: 2000, url: '/outbound-orders/ord-2/pick' });

    requestMock
      .mockRejectedValueOnce({
        response: {
          status: 409,
          data: {
            code: 'STALE_STATE',
            message: 'Order already cancelled',
          },
        },
      })
      .mockResolvedValueOnce({ success: true, data: { ok: true } });

    const summary = await flushPdaOutbox();

    expect(summary).toEqual({
      syncedCount: 1,
      conflictCount: 1,
      remainingPending: 0,
      pausedByNetwork: false,
    });
    expect(outboxStore.get('pda-stale-1')?.status).toBe('CONFLICT');
    expect(outboxStore.get('pda-stale-1')?.httpStatus).toBe(409);
    expect(outboxStore.has('pda-ok-2')).toBe(false);
  });

  it('isolates HTTP 403 immediately to CONFLICT instead of looping forever on every poll', async () => {
    seedItem({ id: 'pda-403-1', createdAt: 1000 });

    requestMock.mockRejectedValueOnce({
      response: {
        status: 403,
        data: {
          code: 'PASSWORD_CHANGE_REQUIRED',
          message: 'Password change required before accessing operational APIs',
        },
      },
    });

    const firstPass = await flushPdaOutbox();
    expect(firstPass).toEqual({
      syncedCount: 0,
      conflictCount: 1,
      remainingPending: 0,
      pausedByNetwork: false,
    });
    expect(outboxStore.get('pda-403-1')?.status).toBe('CONFLICT');
    expect(outboxStore.get('pda-403-1')?.httpStatus).toBe(403);
    expect(outboxStore.get('pda-403-1')?.attempts).toBe(1);

    // Subsequent 15s background poll must NOT re-send the isolated 403 item
    const secondPass = await flushPdaOutbox();
    expect(secondPass).toEqual({
      syncedCount: 0,
      conflictCount: 1,
      remainingPending: 0,
      pausedByNetwork: false,
    });
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it('keeps 500/network errors and 401 auth errors as PENDING with pausedByNetwork=true', async () => {
    seedItem({ id: 'pda-500-1', createdAt: 1000 });

    requestMock.mockRejectedValueOnce({
      message: 'Network Error',
      response: { status: 503, data: { message: 'Service Unavailable' } },
    });

    const res503 = await flushPdaOutbox();
    expect(res503).toEqual({
      syncedCount: 0,
      conflictCount: 0,
      remainingPending: 1,
      pausedByNetwork: true,
    });
    expect(outboxStore.get('pda-500-1')?.status).toBe('PENDING');
    expect(outboxStore.get('pda-500-1')?.attempts).toBe(1);

    // 401 also stays PENDING (never converted to permanent CONFLICT) so post-login replay succeeds
    requestMock.mockRejectedValueOnce({
      message: 'Unauthorized',
      response: { status: 401, data: { message: 'Token expired' } },
    });
    const res401 = await flushPdaOutbox();
    expect(res401).toEqual({
      syncedCount: 0,
      conflictCount: 0,
      remainingPending: 1,
      pausedByNetwork: true,
    });
    expect(outboxStore.get('pda-500-1')?.status).toBe('PENDING');
    expect(outboxStore.get('pda-500-1')?.attempts).toBe(2);
  });
});
