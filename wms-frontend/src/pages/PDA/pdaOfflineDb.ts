// P0-4 + PRD-403: User+Warehouse Scoped Native IndexedDB storage for PDA offline Wave Bundles
// & FIFO Idempotent Outbox Queue, with cached IDBDatabase handle and logout purge.
import { useAuthStore } from '../../store/auth';

export interface PdaWaveStep {
  stepId: string;
  outboundOrderId: string;
  orderNo: string;
  cartSlotNo: number;
  cartSlotLabel: string;
  locationCode: string;
  zone: string | null;
  row: string | null;
  col: number | null;
  floor: number | null;
  pickSeq: number | null;
  productId: string;
  sku: string;
  productName: string;
  barcode: string | null;
  externalSkuId: string | null;
  requiredQty: number;
  pickedQty: number;
  remainingQty: number;
  alternateLocationCodes: string[];
  /** Client-side locally scanned qty while working offline. */
  localPickedQty?: number;
}

export interface PdaWaveBundle {
  waveId: string;
  waveNo: string;
  status: string;
  strategy: string;
  routing: 'S_SHAPE' | 'PICK_SEQ' | 'NEAREST';
  warehouse?: { id: string; code: string; name: string } | null;
  pickCart?: { id: string; code: string; name: string; slotCount: number } | null;
  cachedAt: string;
  orderSlots: Array<{
    outboundOrderId: string;
    orderNo: string;
    status: string;
    cartSlotNo: number;
    cartSlotLabel: string;
  }>;
  totalRemainingUnits: number;
  steps: PdaWaveStep[];
  barcodeDict: Record<string, { sku: string; productName: string; productId: string }>;
  /** PRD-403: Orders marked SHORT_PICK locally — persisted in IndexedDB so all steps for the
   * exceptioned order stay skipped across page reloads. */
  shortPickedOrderIds?: string[];
}

export type PdaOutboxKind =
  | 'WAVE_PICK'
  | 'SINGLE_PICK'
  | 'PUTAWAY'
  | 'REPLENISH'
  | 'RECEIVE'
  | 'STOCK_COUNT'
  | 'SHORT_PICK';
export type PdaOutboxStatus = 'PENDING' | 'CONFLICT';

export interface PdaOutboxItem {
  /** Client-generated UUIDv4 sent verbatim as `Idempotency-Key` header. */
  id: string;
  kind: PdaOutboxKind;
  method: 'POST' | 'PUT';
  url: string;
  payload: Record<string, unknown>;
  summary: string;
  waveId?: string;
  stepId?: string;
  outboundOrderId?: string;
  status: PdaOutboxStatus;
  attempts: number;
  httpStatus?: number | null;
  lastError?: string | null;
  createdAt: number;
}

const LEGACY_DB_NAME = 'cherry_wms_pda_v1';
const DB_VERSION = 1;
const STORE_BUNDLES = 'waveBundles';
const STORE_OUTBOX = 'outboxQueue';

function sanitizeScopePart(val?: string | null, fallback = 'anon'): string {
  const cleaned = String(val ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return cleaned || fallback;
}

/**
 * PRD-403: Isolate IndexedDB per authenticated operator & warehouse so shared warehouse handhelds
 * never leak Operator A's cached wave bundles or outbox queue to Operator B.
 */
export function resolvePdaDbName(userId?: string | null, warehouseId?: string | null): string {
  const state = useAuthStore.getState();
  const uid = sanitizeScopePart(userId ?? state.userInfo?.id, 'anon');
  const wh = sanitizeScopePart(warehouseId ?? state.warehouseId, 'all');
  return `cherry_wms_pda_v2_${uid}_${wh}`;
}

let cachedDb: IDBDatabase | null = null;
let cachedDbName: string | null = null;
let openingPromise: Promise<IDBDatabase> | null = null;

export function closePdaDb(): void {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // ignore
    }
    cachedDb = null;
    cachedDbName = null;
  }
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pda-${crypto.randomUUID()}`;
  }
  const rnd = Math.random().toString(16).slice(2, 10);
  return `pda-${Date.now().toString(16)}-${rnd}`;
}

function openDb(explicitDbName?: string): Promise<IDBDatabase> {
  const targetName = explicitDbName || resolvePdaDbName();

  if (cachedDb && cachedDbName === targetName) {
    return Promise.resolve(cachedDb);
  }
  if (cachedDb && cachedDbName !== targetName) {
    closePdaDb();
  }
  if (openingPromise && cachedDbName === targetName) {
    return openingPromise;
  }

  cachedDbName = targetName;
  openingPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser'));
      return;
    }
    const req = indexedDB.open(targetName, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BUNDLES)) {
        db.createObjectStore(STORE_BUNDLES, { keyPath: 'waveId' });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const store = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        if (cachedDb === db) {
          cachedDb = null;
          cachedDbName = null;
        }
      };
      db.onclose = () => {
        if (cachedDb === db) {
          cachedDb = null;
          cachedDbName = null;
        }
      };
      cachedDb = db;
      resolve(db);
    };
    req.onerror = () => {
      cachedDbName = null;
      reject(req.error ?? new Error('Failed to open PDA IndexedDB'));
    };
  }).finally(() => {
    openingPromise = null;
  });

  return openingPromise;
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = op(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB operation failed'));
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      }),
  );
}

/**
 * PRD-403: Called on logout (before auth store clears userInfo) to close the cached IDB connection,
 * purge cached wave bundles for the departing user on shared devices, and delete any legacy shared v1 DB.
 */
export async function clearCurrentUserPdaCache(
  userId?: string | null,
  warehouseId?: string | null,
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const targetName = resolvePdaDbName(userId, warehouseId);
  try {
    const db = await openDb(targetName);
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_BUNDLES], 'readwrite');
      tx.objectStore(STORE_BUNDLES).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore cleanup errors on logout
  } finally {
    closePdaDb();
    try {
      indexedDB.deleteDatabase(LEGACY_DB_NAME);
    } catch {
      // ignore
    }
  }
}

export async function saveWaveBundle(bundle: PdaWaveBundle): Promise<void> {
  await runTx(STORE_BUNDLES, 'readwrite', (s) => s.put(bundle));
}

export async function getWaveBundle(waveId: string): Promise<PdaWaveBundle | undefined> {
  return runTx<PdaWaveBundle | undefined>(STORE_BUNDLES, 'readonly', (s) => s.get(waveId));
}

export async function listCachedWaveBundles(): Promise<PdaWaveBundle[]> {
  const rows = await runTx<PdaWaveBundle[]>(STORE_BUNDLES, 'readonly', (s) => s.getAll());
  return (rows ?? []).sort((a, b) => b.cachedAt.localeCompare(a.cachedAt));
}

export async function deleteWaveBundle(waveId: string): Promise<void> {
  await runTx(STORE_BUNDLES, 'readwrite', (s) => s.delete(waveId));
}

export async function enqueueOutboxAction(
  draft: Omit<PdaOutboxItem, 'id' | 'status' | 'attempts' | 'createdAt'> & { id?: string },
): Promise<PdaOutboxItem> {
  const item: PdaOutboxItem = {
    id: draft.id || generateIdempotencyKey(),
    kind: draft.kind,
    method: draft.method,
    url: draft.url,
    payload: draft.payload,
    summary: draft.summary,
    waveId: draft.waveId,
    stepId: draft.stepId,
    outboundOrderId: draft.outboundOrderId,
    status: 'PENDING',
    attempts: 0,
    httpStatus: null,
    lastError: null,
    createdAt: Date.now(),
  };
  await runTx(STORE_OUTBOX, 'readwrite', (s) => s.put(item));
  return item;
}

export async function listOutboxItems(): Promise<PdaOutboxItem[]> {
  const rows = await runTx<PdaOutboxItem[]>(STORE_OUTBOX, 'readonly', (s) => s.getAll());
  return (rows ?? []).sort((a, b) => a.createdAt - b.createdAt);
}

export async function updateOutboxItem(item: PdaOutboxItem): Promise<void> {
  await runTx(STORE_OUTBOX, 'readwrite', (s) => s.put(item));
}

export async function deleteOutboxItem(id: string): Promise<void> {
  await runTx(STORE_OUTBOX, 'readwrite', (s) => s.delete(id));
}
