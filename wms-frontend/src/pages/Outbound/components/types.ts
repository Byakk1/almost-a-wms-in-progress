// The parts of GET /outbound-orders/:id that the scan panels and modals read.

export interface OrderAllocation {
  locationCode: string | null;
  batchNo: string | null;
  qty: number;
}

export interface OrderItem {
  sku: string;
  productName: string;
  barcode?: string | null;
  requiredQty: number;
  pickedQty: number;
  packedQty: number;
  allocations?: OrderAllocation[];
}

export interface OrderDetail {
  id: string;
  orderNo: string;
  customerName: string;
  status: string;
  items: OrderItem[];
  exceptions?: Array<{ id: string; status: string; stage?: string | null }>;
}

export const UI_STALE_NOTE = 'Order status has changed; the list has been refreshed.';
