// P0-4: Native IndexedDB storage for PDA offline Wave Bundles & FIFO Idempotent Outbox Queue.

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
}

export type PdaOutboxKind =
  | 'WAVE_PICK'
  | 'SINGLE_PICK'
  | 'PUTAWAY'
  | 'REPLENISH'
  | 'RECEIVE'
  | 'STOCK_COUNT';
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
  status: PdaOutboxStatus;
  attempts: number;
  httpStatus?: number | null;
  lastError?: string | null;
  createdAt: number;
}

const DB_NAME = 'cherry_wms_pda_v1';
const DB_VERSION = 1;
const STORE_BUNDLES = 'waveBundles';
const STORE_OUTBOX = 'outboxQueue';

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pda-${crypto.randomUUID()}`;
  }
  const rnd = Math.random().toString(16).slice(2, 10);
  return `pda-${Date.now().toString(16)}-${rnd}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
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
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open PDA IndexedDB'));
  });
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
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
      }),
  );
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
