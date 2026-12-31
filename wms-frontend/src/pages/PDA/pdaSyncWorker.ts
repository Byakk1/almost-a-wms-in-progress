// P0-4 + P1-2: FIFO Idempotent Offline Replay Engine for PDA Outbox Queue.
// - Sends client UUIDv4 as `Idempotency-Key` so retries never double-deduct stock.
// - Treats transient 409 IDEMPOTENCY_IN_FLIGHT (and network/5xx) as retryable PENDING pauses.
// - Isolates 400 / 403 / 404 / permanent 409 / 422 conflicts to CONFLICT without blocking remaining items.

import request, { serverMessage } from '../../utils/request';
import {
  deleteOutboxItem,
  getWaveBundle,
  listOutboxItems,
  saveWaveBundle,
  updateOutboxItem,
  type PdaOutboxItem,
} from './pdaOfflineDb';

export interface PdaSyncSummary {
  syncedCount: number;
  conflictCount: number;
  remainingPending: number;
  pausedByNetwork: boolean;
}

const OUTBOX_REQUEST_TIMEOUT_MS = 20_000;

let inFlightFlush: Promise<PdaSyncSummary> | null = null;

export function isTransientInFlightConflict(err: any): boolean {
  const status: number | undefined = err?.response?.status;
  if (status !== 409) return false;

  const data = err?.response?.data;
  if (
    data?.code === 'IDEMPOTENCY_IN_FLIGHT' ||
    data?.error?.code === 'IDEMPOTENCY_IN_FLIGHT'
  ) {
    return true;
  }

  const headers = err?.response?.headers;
  const retryAfter =
    typeof headers?.get === 'function'
      ? headers.get('retry-after')
      : headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (retryAfter) {
    return true;
  }

  const msg = serverMessage(err) || '';
  return /正在处理中|in progress/i.test(msg);
}

function isBusinessConflictStatus(status?: number): boolean {
  return (
    status === 400 ||
    status === 403 ||
    status === 404 ||
    status === 409 ||
    status === 422
  );
}

export async function flushPdaOutbox(): Promise<PdaSyncSummary> {
  if (inFlightFlush) return inFlightFlush;
  inFlightFlush = (async () => {
    const items = await listOutboxItems();
    const pending = items.filter((i) => i.status === 'PENDING');
    let syncedCount = 0;
    let pausedByNetwork = false;

    for (const item of pending) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        pausedByNetwork = true;
        break;
      }

      try {
        await request({
          method: item.method,
          url: item.url,
          data: item.payload,
          headers: { 'Idempotency-Key': item.id },
          timeout: OUTBOX_REQUEST_TIMEOUT_MS,
          silentError: true,
        } as any);
        await deleteOutboxItem(item.id);
        syncedCount += 1;
      } catch (err: any) {
        const status: number | undefined = err?.response?.status;

        // Transient in-flight idempotency 409: pause FIFO queue and keep PENDING
        // so an earlier slow request completing on the server is never misclassified
        // as a permanent CONFLICT or rolled back locally via dismissConflictAction().
        if (isTransientInFlightConflict(err)) {
          const updated: PdaOutboxItem = {
            ...item,
            attempts: item.attempts + 1,
            httpStatus: 409,
            lastError: serverMessage(err) || err?.message || 'Request in progress on server',
          };
          await updateOutboxItem(updated);
          pausedByNetwork = true;
          break;
        }

        if (isBusinessConflictStatus(status)) {
          const updated: PdaOutboxItem = {
            ...item,
            status: 'CONFLICT',
            attempts: item.attempts + 1,
            httpStatus: status ?? null,
            lastError: serverMessage(err) || err?.message || `HTTP ${status}`,
          };
          await updateOutboxItem(updated);
          // Non-blocking: continue replaying subsequent independent tasks
          continue;
        }

        // Network drop / timeout / 401 refresh / 5xx: preserve PENDING with original Idempotency-Key
        const updated: PdaOutboxItem = {
          ...item,
          attempts: item.attempts + 1,
          httpStatus: status ?? null,
          lastError: err?.message || 'Network unavailable',
        };
        await updateOutboxItem(updated);
        pausedByNetwork = true;
        break;
      }
    }

    const after = await listOutboxItems();
    return {
      syncedCount,
      conflictCount: after.filter((i) => i.status === 'CONFLICT').length,
      remainingPending: after.filter((i) => i.status === 'PENDING').length,
      pausedByNetwork,
    };
  })().finally(() => {
    inFlightFlush = null;
  });

  return inFlightFlush;
}

export async function retryConflictAction(id: string): Promise<PdaSyncSummary> {
  const items = await listOutboxItems();
  const target = items.find((i) => i.id === id);
  if (target) {
    await updateOutboxItem({
      ...target,
      status: 'PENDING',
      lastError: null,
      httpStatus: null,
    });
  }
  return flushPdaOutbox();
}

export async function dismissConflictAction(id: string): Promise<void> {
  // PRD-403: Roll back localPickedQty in cached wave bundle when dismissing a rejected WAVE_PICK,
  // or restore shortPickedOrderIds when dismissing a rejected SHORT_PICK.
  const items = await listOutboxItems();
  const target = items.find((i) => i.id === id);
  if (target?.kind === 'WAVE_PICK' && target.waveId && target.stepId) {
    const qtyToRollback = Math.max(1, Number(target.payload?.qty) || 1);
    const bundle = await getWaveBundle(target.waveId);
    if (bundle) {
      const updatedSteps = bundle.steps.map((s) =>
        s.stepId === target.stepId
          ? { ...s, localPickedQty: Math.max(0, (s.localPickedQty ?? 0) - qtyToRollback) }
          : s,
      );
      await saveWaveBundle({ ...bundle, steps: updatedSteps });
    }
  } else if (target?.kind === 'SHORT_PICK' && target.waveId && target.outboundOrderId) {
    const bundle = await getWaveBundle(target.waveId);
    if (bundle && Array.isArray(bundle.shortPickedOrderIds)) {
      const nextShortOrders = bundle.shortPickedOrderIds.filter((oid) => oid !== target.outboundOrderId);
      await saveWaveBundle({ ...bundle, shortPickedOrderIds: nextShortOrders });
    }
  }
  await deleteOutboxItem(id);
}
