import { countBillLineItems } from './format.ts';
import type { Category, Customer, Product, QueuedSale, Sale, ShopContext } from './types';

const LEGACY_SNAPSHOT_KEY = 'framex_offline_snapshot_v1';
const LEGACY_QUEUE_KEY = 'framex_offline_sales_queue_v1';

function snapshotKey(userId: string) {
  return `framex_offline_snapshot_v2_${userId}`;
}

function queueKey(shopId: string) {
  return `framex_offline_sales_queue_v2_${shopId}`;
}

function saleCustomersKey(shopId: string) {
  return `framex_sale_customers_v1_${shopId}`;
}

export function rememberSaleCustomer(
  shopId: string,
  saleId: string,
  name?: string | null,
  phone?: string | null,
) {
  if (typeof window === 'undefined' || !shopId || !saleId) return;
  if (!name?.trim() && !phone?.trim()) return;
  try {
    const raw = localStorage.getItem(saleCustomersKey(shopId));
    const parsed = raw ? (JSON.parse(raw) as Record<string, { name?: string | null; phone?: string | null }>) : {};
    parsed[saleId] = { name: name?.trim() || null, phone: phone?.trim() || null };
    const entries = Object.entries(parsed);
    const trimmed = entries.length > 200 ? Object.fromEntries(entries.slice(-200)) : parsed;
    localStorage.setItem(saleCustomersKey(shopId), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadRememberedSaleCustomers(
  shopId?: string,
): Record<string, { name?: string | null; phone?: string | null }> {
  if (typeof window === 'undefined' || !shopId) return {};
  try {
    const raw = localStorage.getItem(saleCustomersKey(shopId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export type OfflineSnapshot = {
  savedAt: string;
  userId: string;
  shop: ShopContext;
  products: Product[];
  categories: Category[];
  customers: Customer[];
  lastReceiptSeq?: number;
};

export function clearLegacySharedOfflineStorage() {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(LEGACY_SNAPSHOT_KEY);
    localStorage.removeItem(LEGACY_QUEUE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function clearOfflineSnapshot(userId?: string) {
  if (typeof window === 'undefined') return;
  clearLegacySharedOfflineStorage();
  if (!userId) return;
  try {
    localStorage.removeItem(snapshotKey(userId));
  } catch {
    // Ignore storage errors
  }
}

export function clearShopLocalStorage(shopId?: string, clearQueue = false) {
  if (typeof window === 'undefined' || !shopId) return;
  try {
    localStorage.removeItem(saleCustomersKey(shopId));
    if (clearQueue) {
      localStorage.removeItem(queueKey(shopId));
    }
  } catch {
    // Ignore storage errors
  }
}

export async function clearAppCaches() {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const keys = await window.caches.keys();
    await Promise.all(keys.map((key) => window.caches.delete(key)));
  } catch {
    // Ignore Cache Storage errors
  }
}

export function parseReceiptSeq(receiptNumber?: string | null): number {
  if (!receiptNumber) return 0;
  const digits = receiptNumber.replace(/\D/g, '');
  if (!digits) return 0;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatReceiptNumber(seq: number): string {
  const safe = Math.max(1, Math.floor(seq));
  return `FX-${String(safe).padStart(6, '0')}`;
}

export function computeNextReceiptNumber(lastOnlineSeq: number, queue: Pick<QueuedSale, 'receiptNumber'>[]): string {
  let maxSeq = Math.max(0, lastOnlineSeq || 0);
  for (const item of queue) {
    maxSeq = Math.max(maxSeq, parseReceiptSeq(item.receiptNumber));
  }
  return formatReceiptNumber(maxSeq + 1);
}

export function saveOfflineSnapshot(snapshot: Omit<OfflineSnapshot, 'savedAt'>) {
  if (typeof window === 'undefined' || !snapshot.userId) return;
  clearLegacySharedOfflineStorage();
  try {
    const existing = loadOfflineSnapshot(snapshot.userId);
    const payload: OfflineSnapshot = {
      ...snapshot,
      lastReceiptSeq: Math.max(snapshot.lastReceiptSeq ?? 0, existing?.lastReceiptSeq ?? 0),
      savedAt: new Date().toISOString(),
    };
    localStorage.setItem(snapshotKey(snapshot.userId), JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadOfflineSnapshot(userId?: string): OfflineSnapshot | null {
  if (typeof window === 'undefined') return null;
  clearLegacySharedOfflineStorage();
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(snapshotKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfflineSnapshot;
    if (parsed.userId !== userId || !parsed.shop?.shopId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function loadQueuedSales(shopId?: string): QueuedSale[] {
  if (typeof window === 'undefined') return [];
  clearLegacySharedOfflineStorage();
  if (!shopId) return [];
  try {
    const raw = localStorage.getItem(queueKey(shopId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as QueuedSale[])
      .filter((item) => item.shopId === shopId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export function saveQueuedSales(shopId: string, queue: QueuedSale[]) {
  if (typeof window === 'undefined' || !shopId) return;
  clearLegacySharedOfflineStorage();
  localStorage.setItem(queueKey(shopId), JSON.stringify(queue.filter((item) => item.shopId === shopId)));
}

export function getNextOfflineReceiptNumber(userId: string | undefined, shopId: string): string {
  const snap = loadOfflineSnapshot(userId);
  const queue = loadQueuedSales(shopId);
  return computeNextReceiptNumber(snap?.lastReceiptSeq ?? 0, queue);
}

export function enqueueOfflineSale(sale: QueuedSale): QueuedSale[] {
  const next = [...loadQueuedSales(sale.shopId), sale];
  saveQueuedSales(sale.shopId, next);
  return next;
}

export function removeQueuedSale(shopId: string, localId: string): QueuedSale[] {
  const next = loadQueuedSales(shopId).filter((item) => item.localId !== localId);
  saveQueuedSales(shopId, next);
  return next;
}

export function queuedSaleToSale(q: QueuedSale): Sale {
  const itemCount = q.items.reduce(
    (sum, i) => sum + countBillLineItems(i.unit, i.quantity, i.display_qty, i.display_unit),
    0,
  );
  return {
    id: q.localId,
    receipt_number: q.receiptNumber,
    subtotal: q.subtotal,
    discount: q.discount,
    tax: q.tax,
    total: q.total,
    profit: q.profit,
    item_count: itemCount,
    payment_method: q.paymentMethod,
    customer_id: q.customerId,
    credit_amount: q.creditAmount,
    paid_amount: Math.max(0, q.total - q.creditAmount),
    returned_amount: 0,
    status: 'completed',
    created_at: q.createdAt,
    offline: true,
    customerName: q.customerName ?? null,
    customerPhone: q.customerPhone ?? null,
    cashGiven: q.cashGiven,
    changeDue: q.changeDue,
    items: q.items.map((item, idx) => ({
      id: `${q.localId}-${idx}`,
      sale_id: q.localId,
      product_id: item.product_id,
      product_name: item.product_name,
      quantity: item.quantity,
      display_qty: item.display_qty ?? item.quantity,
      display_unit: item.display_unit ?? item.unit ?? null,
      display_unit_price: item.display_unit_price ?? item.unit_price,
      unit_price: item.unit_price,
      purchase_price: item.purchase_price,
      line_total: item.line_total ?? Math.round((item.display_unit_price ?? item.unit_price) * (item.display_qty ?? item.quantity) * 100) / 100,
    })),
  };
}

export function loadOfflineSalesAsSales(shopId?: string): Sale[] {
  return loadQueuedSales(shopId).map(queuedSaleToSale).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function applyQueuedStockDeductions(products: Product[], queue: QueuedSale[]): Product[] {
  if (!queue.length) return products;
  const deducted = new Map<string, number>();
  for (const sale of queue) {
    for (const item of sale.items) {
      deducted.set(item.product_id, (deducted.get(item.product_id) ?? 0) + item.quantity);
    }
  }
  return products.map((product) => {
    const used = deducted.get(product.id) ?? 0;
    return used > 0 ? { ...product, stock_quantity: Math.max(0, product.stock_quantity - used) } : product;
  });
}
