import { supabase } from './supabase/client';
import { categoryName, daysAgo, daysFromNow, productTone, startOfDay } from './format';
import { loadOfflineSnapshot } from './offline-queue';
import { summarizeSalesWithReturns, type ReturnItemSummary } from './sales-summary';
import type {
  Category,
  Customer,
  CustomerLedgerEntry,
  DashboardData,
  Expense,
  HeldBill,
  Product,
  ProductBatch,
  Sale,
  SaleItem,
  ShopContext,
  StockMovement,
} from './types';

function isNetworkFailure(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return msg.includes('failed to fetch') || msg.includes('network') || msg.includes('load failed');
}

export async function requireShop(): Promise<ShopContext> {
  if (!supabase) throw new Error('Supabase is not configured.');
  try {
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError && isNetworkFailure(authError)) {
      const snap = loadOfflineSnapshot();
      if (snap?.shop) return snap.shop;
    }
    if (!user) {
      location.href = '/login';
      throw new Error('Signed out');
    }
    const { data: profile } = await supabase
      .from('profiles')
      .select('full_name,email,is_platform_admin')
      .eq('id', user.id)
      .single();
    if (profile?.is_platform_admin) {
      location.href = '/admin';
      throw new Error('Admin account');
    }
    const { data: shop, error: shopError } = await supabase
      .from('shops')
      .select('id,name,address,phone,currency,tax_enabled,tax_rate,receipt_footer,logo_url')
      .eq('owner_id', user.id)
      .single();
    if (shopError) {
      if (isNetworkFailure(shopError)) {
        const snap = loadOfflineSnapshot();
        if (snap?.shop) return snap.shop;
      }
      throw new Error(shopError.message);
    }
    if (!shop) throw new Error('No shop is linked to this account.');

    const { data: subscription } = await supabase
      .from('subscriptions')
      .select('status,expires_at')
      .eq('shop_id', shop.id)
      .single();

    if (!subscription || subscription.status !== 'active' || (subscription.expires_at && new Date(subscription.expires_at) < new Date())) {
      location.href = '/subscription';
      throw new Error('Subscription inactive');
    }

    return {
      shopId: shop.id,
      shopName: shop.name,
      shopAddress: shop.address,
      shopPhone: shop.phone ?? null,
      currency: shop.currency || 'PKR',
      ownerName: profile?.full_name || 'Shop Owner',
      ownerEmail: profile?.email ?? user.email ?? null,
      taxEnabled: Boolean(shop.tax_enabled),
      taxRate: Number(shop.tax_rate ?? 0),
      receiptFooter: shop.receipt_footer || 'Thank you for shopping with us!',
      logoUrl: shop.logo_url ?? null,
    };
  } catch (error) {
    if (isNetworkFailure(error)) {
      const snap = loadOfflineSnapshot();
      if (snap?.shop) return snap.shop;
    }
    throw error;
  }
}

export async function loadCategories(): Promise<Category[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from('categories').select('id,name').order('name');
  if (error) {
    if (isNetworkFailure(error)) return loadOfflineSnapshot()?.categories ?? [];
    throw new Error(error.message);
  }
  return data ?? [];
}

export async function loadProducts(): Promise<Product[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('products')
    .select('id,name,barcode,sale_price,purchase_price,stock_quantity,minimum_stock,unit,category_id,image_url,expiry_date,categories(name)')
    .order('name');
  if (error) {
    if (isNetworkFailure(error)) return loadOfflineSnapshot()?.products ?? [];
    throw new Error(error.message);
  }
  return (data ?? []).map((row) => {
    const item = row as Product & { categories?: unknown };
    return {
      id: item.id,
      name: item.name,
      barcode: item.barcode,
      sale_price: Number(item.sale_price),
      purchase_price: Number(item.purchase_price),
      stock_quantity: Number(item.stock_quantity),
      minimum_stock: Number(item.minimum_stock),
      unit: item.unit,
      category_id: item.category_id,
      category_name: categoryName(item.categories),
      image_url: item.image_url ?? null,
      expiry_date: item.expiry_date ?? null,
    };
  });
}

export async function loadBatches(): Promise<ProductBatch[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('product_batches')
    .select('id,product_id,batch_number,quantity,remaining_quantity,purchase_price,expiry_date,received_at,products(name)')
    .gt('remaining_quantity', 0)
    .order('expiry_date', { ascending: true, nullsFirst: false })
    .order('received_at', { ascending: true });
  if (error) return [];
  return (data ?? []).map((row) => {
    const item = row as ProductBatch & { products?: unknown };
    return {
      id: item.id,
      product_id: item.product_id,
      product_name: categoryName(item.products) ?? 'Product',
      batch_number: item.batch_number,
      quantity: Number(item.quantity),
      remaining_quantity: Number(item.remaining_quantity),
      purchase_price: Number(item.purchase_price),
      expiry_date: item.expiry_date,
      received_at: item.received_at,
    };
  });
}

export async function loadStockMovements(limit = 1000): Promise<StockMovement[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('stock_movements')
    .select('id,product_id,quantity,reason,note,created_at,products(name)')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data ?? []).map((row) => {
    const item = row as StockMovement & { products?: unknown };
    return {
      id: item.id,
      product_id: item.product_id,
      product_name: categoryName(item.products) ?? 'Product',
      quantity: Number(item.quantity),
      reason: item.reason,
      note: item.note,
      created_at: item.created_at,
    };
  });
}

export async function loadCustomers(): Promise<Customer[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('customers')
    .select('id,name,phone,address,balance,credit_limit,created_at')
    .order('name');
  if (error) {
    if (isNetworkFailure(error)) return loadOfflineSnapshot()?.customers ?? [];
    return [];
  }
  return (data ?? []).map((c) => ({
    ...c,
    balance: Number(c.balance),
    credit_limit: Number(c.credit_limit),
  })) as Customer[];
}

export async function loadCustomerLedger(customerId: string): Promise<CustomerLedgerEntry[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('customer_ledger')
    .select('id,customer_id,sale_id,entry_type,amount,note,created_at')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return [];
  return (data ?? []).map((entry) => ({ ...entry, amount: Number(entry.amount) })) as CustomerLedgerEntry[];
}

export async function loadHeldBills(): Promise<HeldBill[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('held_bills')
    .select('id,label,customer_id,items,discount,note,created_at')
    .order('created_at', { ascending: false });
  if (error) return [];
  return (data ?? []).map((bill) => ({
    ...bill,
    discount: Number(bill.discount ?? 0),
    items: Array.isArray(bill.items) ? bill.items : [],
  })) as HeldBill[];
}

export async function loadExpenses(fromDate?: string, toDate?: string): Promise<Expense[]> {
  if (!supabase) return [];
  let query = supabase
    .from('expenses')
    .select('id,title,category,amount,expense_date,note,created_at')
    .order('expense_date', { ascending: false })
    .order('created_at', { ascending: false });
  if (fromDate) query = query.gte('expense_date', fromDate);
  if (toDate) query = query.lte('expense_date', toDate);
  const { data, error } = await query;
  if (error) return [];
  return (data ?? []).map((e) => ({ ...e, amount: Number(e.amount) })) as Expense[];
}

export async function loadSales(fromIso?: string, toIso?: string): Promise<Sale[]> {
  if (!supabase) return [];
  let query = supabase
    .from('sales')
    .select('id,receipt_number,subtotal,discount,tax,total,profit,item_count,payment_method,customer_id,credit_amount,paid_amount,returned_amount,status,created_at')
    .order('created_at', { ascending: false });
  if (fromIso) query = query.gte('created_at', fromIso);
  if (toIso) query = query.lte('created_at', toIso);
  const { data, error } = await query.limit(500);
  if (error) return [];
  return (data ?? []).map((s) => ({
    ...s,
    subtotal: Number(s.subtotal),
    discount: Number(s.discount),
    tax: Number(s.tax),
    total: Number(s.total),
    profit: Number(s.profit),
    item_count: Number(s.item_count),
    credit_amount: Number(s.credit_amount ?? 0),
    paid_amount: Number(s.paid_amount ?? s.total),
    returned_amount: Number(s.returned_amount ?? 0),
    status: (s.status || 'completed') as Sale['status'],
  })) as Sale[];
}

export async function loadSaleItems(saleId: string): Promise<SaleItem[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('sale_items')
    .select('id,sale_id,product_id,product_name,quantity,unit_price,purchase_price,line_total')
    .eq('sale_id', saleId);
  if (error) return [];
  const items = (data ?? []) as SaleItem[];
  const { data: returns } = await supabase
    .from('sale_return_items')
    .select('sale_item_id,quantity')
    .in('sale_item_id', items.map((i) => i.id));
  const returnedMap = new Map<string, number>();
  for (const r of returns ?? []) {
    returnedMap.set(r.sale_item_id, (returnedMap.get(r.sale_item_id) ?? 0) + Number(r.quantity));
  }
  return items.map((i) => ({
    ...i,
    quantity: Number(i.quantity),
    unit_price: Number(i.unit_price),
    purchase_price: Number(i.purchase_price),
    line_total: Number(i.line_total),
    returned_qty: returnedMap.get(i.id) ?? 0,
  }));
}

export async function loadReturnItemsForSales(saleIds: string[]): Promise<ReturnItemSummary[]> {
  if (!supabase || !saleIds.length) return [];
  const { data, error } = await supabase
    .from('sale_returns')
    .select('sale_id,sale_return_items(product_name,quantity,line_refund,sale_items(unit_price,purchase_price))')
    .in('sale_id', saleIds);
  if (error) return [];

  const rows: ReturnItemSummary[] = [];
  for (const ret of data ?? []) {
    const itemsRaw = (ret as { sale_id: string; sale_return_items?: unknown }).sale_return_items;
    const itemsList = Array.isArray(itemsRaw) ? itemsRaw : [];
    for (const item of itemsList) {
      const typed = item as {
        product_name?: string;
        quantity?: number;
        line_refund?: number;
        sale_items?: { unit_price?: number; purchase_price?: number } | { unit_price?: number; purchase_price?: number }[] | null;
      };
      const qty = Number(typed.quantity || 0);
      const saleItem = Array.isArray(typed.sale_items) ? typed.sale_items[0] : typed.sale_items;
      const unitPrice = Number(saleItem?.unit_price ?? 0);
      const purchasePrice = Number(saleItem?.purchase_price ?? 0);
      rows.push({
        sale_id: (ret as { sale_id: string }).sale_id,
        product_name: typed.product_name,
        quantity: qty,
        line_refund: Number(typed.line_refund || 0),
        returned_profit: (unitPrice - purchasePrice) * qty,
      });
    }
  }
  return rows;
}

export async function loadDashboard(products: Product[]): Promise<DashboardData> {
  if (!supabase) {
    return emptyDashboard(products);
  }
  const today = startOfDay();
  const yesterday = daysAgo(1);
  const weekStart = daysAgo(6);
  const { data, error } = await supabase
    .from('sales')
    .select('id,receipt_number,subtotal,discount,tax,total,profit,item_count,payment_method,customer_id,credit_amount,paid_amount,returned_amount,status,created_at')
    .gte('created_at', weekStart.toISOString())
    .order('created_at', { ascending: false });

  if (error) {
    if (isNetworkFailure(error)) return emptyDashboard(products);
    throw new Error(error.message);
  }

  const sales = (data ?? []).map((s) => ({
    ...s,
    subtotal: Number(s.subtotal),
    discount: Number(s.discount),
    tax: Number(s.tax),
    total: Number(s.total),
    profit: Number(s.profit),
    item_count: Number(s.item_count),
    credit_amount: Number(s.credit_amount ?? 0),
    paid_amount: Number(s.paid_amount ?? s.total),
    returned_amount: Number(s.returned_amount ?? 0),
    status: (s.status || 'completed') as Sale['status'],
  })) as Sale[];

  const saleIds = sales.map((sale) => sale.id);
  const returnItems = await loadReturnItemsForSales(saleIds);

  const todayIso = today.toISOString();
  const yesterdayIso = yesterday.toISOString();
  const todays = sales.filter((sale) => sale.created_at >= todayIso);
  const yesterdays = sales.filter((sale) => sale.created_at >= yesterdayIso && sale.created_at < todayIso);
  const todaySummary = summarizeSalesWithReturns(todays, returnItems);
  const yesterdaySummary = summarizeSalesWithReturns(yesterdays, returnItems);
  const weekSummary = summarizeSalesWithReturns(sales, returnItems);

  const weekBars = Array.from({ length: 7 }, (_, index) => {
    const day = daysAgo(6 - index);
    const next = new Date(day);
    next.setDate(day.getDate() + 1);
    return sales
      .filter((sale) => sale.created_at >= day.toISOString() && sale.created_at < next.toISOString())
      .reduce((sumVal, sale) => sumVal + Math.max(0, Number(sale.total) - Number(sale.returned_amount || 0)), 0);
  });

  const ranked = new Map<string, { sold: number; revenue: number }>();
  if (saleIds.length) {
    const { data: weekItems } = await supabase
      .from('sale_items')
      .select('product_name,quantity,line_total')
      .in('sale_id', saleIds);
    for (const item of weekItems ?? []) {
      const current = ranked.get(item.product_name) ?? { sold: 0, revenue: 0 };
      current.sold += Number(item.quantity);
      current.revenue += Number(item.line_total);
      ranked.set(item.product_name, current);
    }
    for (const ret of returnItems) {
      if (!ret.product_name) continue;
      const current = ranked.get(ret.product_name);
      if (!current) continue;
      current.sold = Math.max(0, current.sold - ret.quantity);
      current.revenue = Math.max(0, current.revenue - ret.line_refund);
    }
  }
  const topProducts = [...ranked.entries()]
    .filter(([, value]) => value.sold > 0)
    .sort((a, b) => b[1].sold - a[1].sold)
    .slice(0, 4)
    .map(([name, value]) => ({ name, ...value }));

  const soonIso = daysFromNow(30).toISOString().slice(0, 10);
  const { data: batchRows } = await supabase
    .from('product_batches')
    .select('id,product_id,batch_number,quantity,remaining_quantity,purchase_price,expiry_date,received_at,products(name)')
    .gt('remaining_quantity', 0)
    .not('expiry_date', 'is', null)
    .lte('expiry_date', soonIso)
    .order('expiry_date', { ascending: true })
    .limit(10);

  const expiringBatches: ProductBatch[] = (batchRows ?? []).map((row) => {
    const item = row as ProductBatch & { products?: unknown };
    return {
      id: item.id,
      product_id: item.product_id,
      product_name: categoryName(item.products) ?? 'Product',
      batch_number: item.batch_number,
      quantity: Number(item.quantity),
      remaining_quantity: Number(item.remaining_quantity),
      purchase_price: Number(item.purchase_price),
      expiry_date: item.expiry_date,
      received_at: item.received_at,
    };
  });

  return {
    todaySales: todaySummary.netSales,
    todayProfit: todaySummary.netProfit,
    todayBills: todaySummary.activeBills,
    todayItems: todaySummary.netItems,
    todayReturns: todaySummary.totalReturns,
    todayReturnedBills: todaySummary.returnedOrders,
    todayPartialReturns: todaySummary.partialReturnedOrders,
    yesterdaySales: yesterdaySummary.netSales,
    weekSales: weekSummary.netSales,
    weekBars,
    lowStock: products.filter((product) => product.stock_quantity <= product.minimum_stock),
    expiringBatches,
    // Dashboard is a live today view. Older receipts remain available in Reports.
    recentBills: todays,
    topProducts,
  };
}

function emptyDashboard(products: Product[]): DashboardData {
  return {
    todaySales: 0,
    todayProfit: 0,
    todayBills: 0,
    todayItems: 0,
    todayReturns: 0,
    todayReturnedBills: 0,
    todayPartialReturns: 0,
    yesterdaySales: 0,
    weekSales: 0,
    weekBars: [0, 0, 0, 0, 0, 0, 0],
    lowStock: products.filter((product) => product.stock_quantity <= product.minimum_stock),
    expiringBatches: [],
    recentBills: [],
    topProducts: [],
  };
}

export function toCartProduct(product: Product) {
  return {
    id: product.id,
    name: product.name,
    price: product.sale_price,
    purchase: product.purchase_price,
    qty: 1,
    stock: product.stock_quantity,
    unit: product.unit,
    tone: productTone(product.name),
    image_url: product.image_url,
  };
}
