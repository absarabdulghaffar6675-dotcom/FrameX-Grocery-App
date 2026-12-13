import type { Category, Customer, Product, QueuedSale, ShopContext } from './types';

const SNAPSHOT_KEY = 'framex_offline_snapshot_v1';
const QUEUE_KEY = 'framex_offline_sales_queue_v1';

export type OfflineSnapshot = {
  savedAt: string;
  shop: ShopContext;
  products: Product[];
  categories: Category[];
  customers: Customer[];
};

export function saveOfflineSnapshot(snapshot: Omit<OfflineSnapshot, 'savedAt'>) {
  if (typeof window === 'undefined') return;
  try {
    const payload: OfflineSnapshot = { ...snapshot, savedAt: new Date().toISOString() };
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadOfflineSnapshot(): OfflineSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    return raw ? (JSON.parse(raw) as OfflineSnapshot) : null;
  } catch {
    return null;
  }
}

export function loadQueuedSales(): QueuedSale[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedSale[]) : [];
  } catch {
    return [];
  }
}

export function saveQueuedSales(queue: QueuedSale[]) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

export function enqueueOfflineSale(sale: QueuedSale): QueuedSale[] {
  const next = [...loadQueuedSales(), sale];
  saveQueuedSales(next);
  return next;
}

export function removeQueuedSale(localId: string): QueuedSale[] {
  const next = loadQueuedSales().filter((item) => item.localId !== localId);
  saveQueuedSales(next);
  return next;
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
