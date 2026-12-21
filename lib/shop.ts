import { supabase } from './supabase/client';
import { categoryName, countBillLineItems, daysAgo, daysFromNow, localIsoDate, productTone, resolveDualUnit, startOfDay } from './format';
import type { ReceiptPayload } from './printer';
import { loadOfflineSalesAsSales, loadOfflineSnapshot, loadRememberedSaleCustomers, parseReceiptSeq } from './offline-queue';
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
  const { data: { session } } = await supabase.auth.getSession();
  const sessionUserId = session?.user?.id;

  try {
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError && isNetworkFailure(authError)) {
      const snap = loadOfflineSnapshot(sessionUserId);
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
      .select('id,name,address,phone,currency,tax_enabled,tax_rate,receipt_footer,logo_url,is_setup_complete')
      .eq('owner_id', user.id)
      .single();
    if (shopError) {
      if (isNetworkFailure(shopError)) {
        const snap = loadOfflineSnapshot(user.id);
        if (snap?.shop) return snap.shop;
      }
      throw new Error(shopError.message);
    }
    if (!shop) throw new Error('No shop is linked to this account.');
    if ((shop as { is_setup_complete?: boolean }).is_setup_complete === false) {
      await supabase.rpc('cleanup_incomplete_google_user');
      await supabase.auth.signOut();
      location.href = '/signup?notice=create-first';
      throw new Error('Setup incomplete');
    }

    const { data: subscription } = await supabase
      .from('subscriptions')
      .select('status,expires_at,is_trial')
      .eq('shop_id', shop.id)
      .single();

    if (!subscription || subscription.status !== 'active' || (subscription.expires_at && new Date(subscription.expires_at) < new Date())) {
      location.href = '/subscription';
      throw new Error('Subscription inactive');
    }

    const isTrial = Boolean((subscription as { is_trial?: boolean }).is_trial);
    const trialDaysLeft = subscription.expires_at
      ? Math.max(0, Math.ceil((new Date(subscription.expires_at).getTime() - Date.now()) / 86400000))
      : 0;

    return {
      userId: user.id,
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
      isTrial,
      trialDaysLeft,
      subscriptionExpiresAt: subscription.expires_at ?? null,
    };
  } catch (error) {
    if (isNetworkFailure(error)) {
      const snap = loadOfflineSnapshot(sessionUserId);
      if (snap?.shop) return snap.shop;
    }
    throw error;
  }
}

export function enrichProductsWithCategories(products: Product[], categories: Category[]): Product[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  return products.map((product) => {
    const cat = product.category_id ? byId.get(product.category_id) : undefined;
    if (!cat) {
      return {
        ...product,
        parent_category_name: product.parent_category_name ?? product.category_name ?? null,
        subcategory_name: product.subcategory_name ?? null,
      };
    }
    const parent = cat.parent_id ? byId.get(cat.parent_id) : undefined;
    return {
      ...product,
      parent_category_name: parent ? parent.name : cat.name,
      subcategory_name: parent ? cat.name : null,
      category_name: parent ? `${parent.name} › ${cat.name}` : cat.name,
    };
  });
}

export async function loadCategories(userId?: string): Promise<Category[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from('categories').select('id,name,parent_id').order('name');
  if (error) {
    if (error.message.toLowerCase().includes('parent_id')) {
      const legacy = await supabase.from('categories').select('id,name').order('name');
      if (!legacy.error) return (legacy.data ?? []).map((c) => ({ ...c, parent_id: null }));
    }
    if (isNetworkFailure(error)) return loadOfflineSnapshot(userId)?.categories ?? [];
    throw new Error(error.message);
  }
  return (data ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    parent_id: (c as { parent_id?: string | null }).parent_id ?? null,
  }));
}

export async function loadProducts(userId?: string): Promise<Product[]> {
  if (!supabase) return [];
  const [cats, prodRes] = await Promise.all([
    loadCategories(userId).catch(() => [] as Category[]),
    supabase
      .from('products')
      .select('id,name,barcode,brand,sale_price,wholesale_price,purchase_price,stock_quantity,minimum_stock,unit,secondary_unit,unit_conversion,secondary_sale_price,secondary_wholesale_price,category_id,image_url,expiry_date,categories(name)')
      .order('name'),
  ]);

  let rows = prodRes.data as (Product & { categories?: unknown; brand?: string | null })[] | null;
  let error = prodRes.error;
  if (error && error.message.toLowerCase().includes('secondary_wholesale_price')) {
    const pre018 = await supabase
      .from('products')
      .select('id,name,barcode,brand,sale_price,wholesale_price,purchase_price,stock_quantity,minimum_stock,unit,secondary_unit,unit_conversion,secondary_sale_price,category_id,image_url,expiry_date,categories(name)')
      .order('name');
    rows = pre018.data as (Product & { categories?: unknown; brand?: string | null })[] | null;
    error = pre018.error;
  }
  if (error && (error.message.toLowerCase().includes('secondary_unit') || error.message.toLowerCase().includes('brand'))) {
    const legacy = await supabase
      .from('products')
      .select('id,name,barcode,sale_price,wholesale_price,purchase_price,stock_quantity,minimum_stock,unit,category_id,image_url,expiry_date,categories(name)')
      .order('name');
    rows = legacy.data as (Product & { categories?: unknown })[] | null;
    error = legacy.error;
  }

  if (error) {
    if (isNetworkFailure(error)) {
      const snap = loadOfflineSnapshot(userId);
      return enrichProductsWithCategories(snap?.products ?? [], snap?.categories ?? cats);
    }
    throw new Error(error.message);
  }
  const mapped: Product[] = (rows ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    barcode: row.barcode,
    brand: row.brand ?? null,
    sale_price: Number(row.sale_price),
    wholesale_price: Number(row.wholesale_price ?? 0),
    purchase_price: Number(row.purchase_price),
    stock_quantity: Number(row.stock_quantity),
    minimum_stock: Number(row.minimum_stock),
    unit: row.unit,
    secondary_unit: row.secondary_unit ?? null,
    unit_conversion: Number(row.unit_conversion ?? 1),
    secondary_sale_price: row.secondary_sale_price != null ? Number(row.secondary_sale_price) : null,
    secondary_wholesale_price: row.secondary_wholesale_price != null ? Number(row.secondary_wholesale_price) : null,
    category_id: row.category_id,
    category_name: categoryName(row.categories),
    image_url: row.image_url ?? null,
    expiry_date: row.expiry_date ?? null,
  }));
  return enrichProductsWithCategories(mapped, cats);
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

export async function loadStockMovements(limit = 5000): Promise<StockMovement[]> {
  if (!supabase) return [];
  const pageSize = 1000;
  const rows: StockMovement[] = [];
  for (let from = 0; from < limit; from += pageSize) {
    const to = Math.min(limit - 1, from + pageSize - 1);
    const { data, error } = await supabase
      .from('stock_movements')
      .select('id,product_id,quantity,reason,note,created_at,products(name)')
      .order('created_at', { ascending: false })
      .range(from, to);
    if (error || !data?.length) break;
    for (const row of data) {
      const item = row as StockMovement & { products?: unknown };
      rows.push({
        id: item.id,
        product_id: item.product_id,
        product_name: categoryName(item.products) ?? 'Product',
        quantity: Number(item.quantity),
        reason: item.reason,
        note: item.note,
        created_at: item.created_at,
      });
    }
    if (data.length < pageSize) break;
  }
  return rows;
}

export async function loadCustomers(userId?: string): Promise<Customer[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('customers')
    .select('id,name,phone,address,balance,credit_limit,created_at')
    .order('name');
  if (error) {
    if (isNetworkFailure(error)) return loadOfflineSnapshot(userId)?.customers ?? [];
    return [];
  }
  return (data ?? []).map((c) => ({
    ...c,
    balance: Number(c.balance),
    credit_limit: Number(c.credit_limit),
  })) as Customer[];
}

export async function loadLatestReceiptSeq(): Promise<number> {
  if (!supabase) return 0;
  const { data, error } = await supabase
    .from('sales')
    .select('receipt_number')
    .order('created_at', { ascending: false })
    .limit(20);
  if (error || !data) return 0;
  let maxSeq = 0;
  for (const row of data) {
    maxSeq = Math.max(maxSeq, parseReceiptSeq((row as { receipt_number?: string }).receipt_number));
  }
  return maxSeq;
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

export async function loadSales(fromIso?: string, toIso?: string, shopId?: string): Promise<Sale[]> {
  const offlineSales = loadOfflineSalesAsSales(shopId).filter((s) => {
    if (fromIso && s.created_at < fromIso) return false;
    if (toIso && s.created_at > toIso) return false;
    return true;
  });

  if (!supabase) return offlineSales;
  const pageSize = 1000;
  const maxRows = 5000;
  const runSalesPage = async (cols: string, from: number, to: number) => {
    let q = supabase!
      .from('sales')
      .select(cols)
      .order('created_at', { ascending: false });
    if (fromIso) q = q.gte('created_at', fromIso);
    if (toIso) q = q.lte('created_at', toIso);
    return q.range(from, to);
  };
  let useLegacyCols = false;
  const rawRows: Record<string, unknown>[] = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const to = from + pageSize - 1;
    let res = await runSalesPage(
      useLegacyCols
        ? 'id,receipt_number,subtotal,discount,tax,total,profit,item_count,payment_method,customer_id,credit_amount,paid_amount,returned_amount,status,created_at'
        : 'id,receipt_number,subtotal,discount,tax,total,profit,item_count,payment_method,customer_id,customer_name,customer_phone,cash_given,change_due,credit_amount,paid_amount,returned_amount,status,created_at',
      from,
      to,
    );
    if (!useLegacyCols && res.error && (res.error.message.toLowerCase().includes('cash_given') || res.error.message.toLowerCase().includes('customer_name'))) {
      useLegacyCols = true;
      res = await runSalesPage(
        'id,receipt_number,subtotal,discount,tax,total,profit,item_count,payment_method,customer_id,credit_amount,paid_amount,returned_amount,status,created_at',
        from,
        to,
      );
    }
    if (res.error) {
      if (from === 0) return offlineSales;
      break;
    }
    const batch = (res.data ?? []) as unknown as Record<string, unknown>[];
    rawRows.push(...batch);
    if (batch.length < pageSize) break;
  }
  const remembered = loadRememberedSaleCustomers(shopId);
  const onlineSales = rawRows.map((s) => {
    const id = String(s.id);
    const memo = remembered[id];
    return {
      ...s,
      id,
      subtotal: Number(s.subtotal),
      discount: Number(s.discount),
      tax: Number(s.tax),
      total: Number(s.total),
      profit: Number(s.profit),
      item_count: Number(s.item_count),
      credit_amount: Number(s.credit_amount ?? 0),
      paid_amount: Number(s.paid_amount ?? s.total),
      returned_amount: Number(s.returned_amount ?? 0),
      status: ((s.status as string) || 'completed') as Sale['status'],
      customerName: (s.customer_name as string | null | undefined) ?? memo?.name ?? null,
      customerPhone: (s.customer_phone as string | null | undefined) ?? memo?.phone ?? null,
      cashGiven: s.cash_given != null ? Number(s.cash_given) : undefined,
      changeDue: s.change_due != null ? Number(s.change_due) : undefined,
    } as Sale;
  });
  return [...offlineSales, ...onlineSales].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function loadSaleItems(saleId: string): Promise<SaleItem[]> {
  if (!supabase) return [];
  let { data, error } = await supabase
    .from('sale_items')
    .select('id,sale_id,product_id,product_name,quantity,unit_price,purchase_price,line_total,display_qty,display_unit,display_unit_price')
    .eq('sale_id', saleId);
  if (error && error.message.toLowerCase().includes('display_qty')) {
    const legacy = await supabase
      .from('sale_items')
      .select('id,sale_id,product_id,product_name,quantity,unit_price,purchase_price,line_total')
      .eq('sale_id', saleId);
    data = legacy.data as typeof data;
    error = legacy.error;
  }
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
    display_qty: i.display_qty != null ? Number(i.display_qty) : null,
    display_unit: i.display_unit ?? null,
    display_unit_price: i.display_unit_price != null ? Number(i.display_unit_price) : null,
  }));
}

export async function loadReturnItemsForSales(saleIds: string[]): Promise<ReturnItemSummary[]> {
  if (!supabase || !saleIds.length) return [];
  let { data, error } = await supabase
    .from('sale_returns')
    .select('sale_id,sale_return_items(product_name,quantity,line_refund,sale_items(quantity,unit_price,purchase_price,display_qty,display_unit,products(unit,secondary_unit,unit_conversion)))')
    .in('sale_id', saleIds);
  if (error && error.message.toLowerCase().includes('display_qty')) {
    const legacy = await supabase
      .from('sale_returns')
      .select('sale_id,sale_return_items(product_name,quantity,line_refund,sale_items(quantity,unit_price,purchase_price,products(unit)))')
      .in('sale_id', saleIds);
    data = legacy.data as typeof data;
    error = legacy.error;
  }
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
        sale_items?: {
          quantity?: number;
          unit_price?: number;
          purchase_price?: number;
          display_qty?: number | null;
          display_unit?: string | null;
          products?: { unit?: string; secondary_unit?: string | null; unit_conversion?: number | null }
            | { unit?: string; secondary_unit?: string | null; unit_conversion?: number | null }[]
            | null;
        } | {
          quantity?: number;
          unit_price?: number;
          purchase_price?: number;
          display_qty?: number | null;
          display_unit?: string | null;
          products?: { unit?: string; secondary_unit?: string | null; unit_conversion?: number | null }
            | { unit?: string; secondary_unit?: string | null; unit_conversion?: number | null }[]
            | null;
        }[] | null;
      };
      const qty = Number(typed.quantity || 0);
      const saleItem = Array.isArray(typed.sale_items) ? typed.sale_items[0] : typed.sale_items;
      const prodRaw = saleItem?.products;
      const prod = Array.isArray(prodRaw) ? prodRaw[0] : prodRaw;
      const unitPrice = Number(saleItem?.unit_price ?? 0);
      const purchasePrice = Number(saleItem?.purchase_price ?? 0);
      const soldQty = Number(saleItem?.quantity ?? 0);
      const effectiveUnit = (saleItem?.display_unit || prod?.unit || '').toLowerCase();
      const isWeighted = ['kg', 'gram', 'liter', 'milliliter'].includes(effectiveUnit);
      let returnedItemCount = qty;
      if (isWeighted) {
        returnedItemCount = soldQty > 0 && qty >= soldQty - 0.0001 ? 1 : 0;
      } else if (
        saleItem?.display_unit
        && prod?.secondary_unit
        && saleItem.display_unit === prod.secondary_unit
        && Number(prod.unit_conversion ?? 1) > 1
      ) {
        returnedItemCount = Math.round(qty * Number(prod.unit_conversion) * 1000) / 1000;
      }
      rows.push({
        sale_id: (ret as { sale_id: string }).sale_id,
        product_name: typed.product_name,
        quantity: qty,
        returnedItemCount,
        line_refund: Number(typed.line_refund || 0),
        returned_profit: (unitPrice - purchasePrice) * qty,
      });
    }
  }
  return rows;
}

export async function loadDashboard(products: Product[], shopId?: string): Promise<DashboardData> {
  const offlineSales = loadOfflineSalesAsSales(shopId);
  if (!supabase) {
    return dashboardFromSales(products, offlineSales, [], new Map(), []);
  }
  const today = startOfDay();
  const yesterday = daysAgo(1);
  const weekStart = daysAgo(6);
  const runDashQuery = (cols: string) => supabase!
    .from('sales')
    .select(cols)
    .gte('created_at', weekStart.toISOString())
    .order('created_at', { ascending: false });

  let { data, error } = await runDashQuery(
    'id,receipt_number,subtotal,discount,tax,total,profit,item_count,payment_method,customer_id,customer_name,customer_phone,cash_given,change_due,credit_amount,paid_amount,returned_amount,status,created_at',
  );
  if (error && (error.message.toLowerCase().includes('cash_given') || error.message.toLowerCase().includes('customer_name'))) {
    const legacy = await runDashQuery(
      'id,receipt_number,subtotal,discount,tax,total,profit,item_count,payment_method,customer_id,credit_amount,paid_amount,returned_amount,status,created_at',
    );
    data = legacy.data;
    error = legacy.error;
  }

  if (error) {
    if (isNetworkFailure(error)) return dashboardFromSales(products, offlineSales, [], new Map(), []);
    throw new Error(error.message);
  }

  const remembered = loadRememberedSaleCustomers(shopId);
  const onlineSales = ((data ?? []) as unknown as Record<string, unknown>[]).map((s) => {
    const id = String(s.id);
    const memo = remembered[id];
    return {
      ...s,
      id,
      subtotal: Number(s.subtotal),
      discount: Number(s.discount),
      tax: Number(s.tax),
      total: Number(s.total),
      profit: Number(s.profit),
      item_count: Number(s.item_count),
      credit_amount: Number(s.credit_amount ?? 0),
      paid_amount: Number(s.paid_amount ?? s.total),
      returned_amount: Number(s.returned_amount ?? 0),
      status: ((s.status as string) || 'completed') as Sale['status'],
      customerName: (s.customer_name as string | null | undefined) ?? memo?.name ?? null,
      customerPhone: (s.customer_phone as string | null | undefined) ?? memo?.phone ?? null,
      cashGiven: s.cash_given != null ? Number(s.cash_given) : undefined,
      changeDue: s.change_due != null ? Number(s.change_due) : undefined,
    } as Sale;
  });

  const onlineIds = onlineSales.map((sale) => sale.id);
  const returnItems = await loadReturnItemsForSales(onlineIds);

  const ranked = new Map<string, { sold: number; revenue: number }>();
  const itemCountsBySale = new Map<string, number>();
  const productUnitById = new Map(products.map((p) => [p.id, p.unit]));
  if (onlineIds.length) {
    let { data: weekItems, error: weekItemsErr } = await supabase
      .from('sale_items')
      .select('sale_id,product_id,product_name,quantity,line_total,display_qty,display_unit')
      .in('sale_id', onlineIds);
    if (weekItemsErr && weekItemsErr.message.toLowerCase().includes('display_qty')) {
      const legacyItems = await supabase
        .from('sale_items')
        .select('sale_id,product_id,product_name,quantity,line_total')
        .in('sale_id', onlineIds);
      weekItems = legacyItems.data as typeof weekItems;
    }
    for (const item of weekItems ?? []) {
      const current = ranked.get(item.product_name) ?? { sold: 0, revenue: 0 };
      current.sold += Number(item.quantity);
      current.revenue += Number(item.line_total);
      ranked.set(item.product_name, current);

      const saleId = (item as { sale_id?: string }).sale_id;
      const prodId = (item as { product_id?: string | null }).product_id;
      if (saleId) {
        const cnt = countBillLineItems(
          prodId ? productUnitById.get(prodId) : undefined,
          Number(item.quantity),
          (item as { display_qty?: number | null }).display_qty,
          (item as { display_unit?: string | null }).display_unit,
        );
        itemCountsBySale.set(saleId, Math.round(((itemCountsBySale.get(saleId) ?? 0) + cnt) * 1000) / 1000);
      }
    }
    for (const ret of returnItems) {
      if (!ret.product_name) continue;
      const current = ranked.get(ret.product_name);
      if (!current) continue;
      current.sold = Math.max(0, current.sold - ret.quantity);
      current.revenue = Math.max(0, current.revenue - ret.line_refund);
    }
  }
  const normalizedOnlineSales = onlineSales.map((s) =>
    itemCountsBySale.has(s.id) ? { ...s, item_count: itemCountsBySale.get(s.id)! } : s,
  );

  const soonIso = localIsoDate(daysFromNow(30));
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

  const combinedSales = [...offlineSales, ...normalizedOnlineSales].sort((a, b) => b.created_at.localeCompare(a.created_at));
  return dashboardFromSales(products, combinedSales, returnItems, ranked, expiringBatches);
}

function dashboardFromSales(
  products: Product[],
  sales: Sale[],
  returnItems: ReturnItemSummary[],
  ranked: Map<string, { sold: number; revenue: number }>,
  expiringBatches: ProductBatch[],
): DashboardData {
  const today = startOfDay();
  const yesterday = daysAgo(1);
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

  const mergedRank = new Map(ranked);
  for (const sale of sales) {
    if (!sale.offline || !sale.items) continue;
    for (const item of sale.items) {
      const current = mergedRank.get(item.product_name) ?? { sold: 0, revenue: 0 };
      current.sold += Number(item.quantity);
      current.revenue += Number(item.line_total);
      mergedRank.set(item.product_name, current);
    }
  }

  const topProducts = [...mergedRank.entries()]
    .filter(([, value]) => value.sold > 0)
    .sort((a, b) => b[1].sold - a[1].sold)
    .slice(0, 4)
    .map(([name, value]) => ({ name, ...value }));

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
    recentBills: todays,
    topProducts,
  };
}

export const PRODUCT_UNITS = [
  'piece',
  'carton',
  'box',
  'pack',
  'dozen',
  'bag',
  'bottle',
  'can',
  'strip',
  'tin',
  'roll',
  'kg',
  'gram',
  'liter',
  'milliliter',
] as const;

export const UNIT_CONVERSION_PRESETS = [6, 12, 24, 72, 96] as const;

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export function validateImageFile(file: File): string | null {
  if (file.size > MAX_IMAGE_BYTES) {
    return 'Image must be 5 MB or smaller.';
  }
  if (file.type && !ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
    return 'Only PNG, JPEG, or WebP images are allowed.';
  }
  return null;
}

export function friendlyDbError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes('products_shop_id_barcode_key') || (lower.includes('duplicate key') && lower.includes('barcode'))) {
    return 'This barcode is already assigned to another product in your shop.';
  }
  if (lower.includes('categories_shop_parent_name_uniq') || lower.includes('categories_shop_id_name_key')) {
    return 'A category with this name already exists here.';
  }
  return raw;
}

export async function uploadProductImage(shopId: string, file: File): Promise<{ url?: string; error?: string }> {
  if (!supabase) return { error: 'Supabase is not configured.' };
  const validationError = validateImageFile(file);
  if (validationError) return { error: validationError };
  const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${shopId}/products/${crypto.randomUUID()}-${safe}`;
  const upload = await supabase.storage.from('shop-assets').upload(path, file, { upsert: true });
  if (upload.error) return { error: `Image upload failed: ${upload.error.message}` };
  const { data: pub } = supabase.storage.from('shop-assets').getPublicUrl(path);
  return { url: pub.publicUrl };
}

export function toReceiptItems(items: SaleItem[], products: Product[]): ReceiptPayload['items'] {
  return items.map((i) => {
    const product = products.find((p) => p.id === i.product_id);
    const hasDisplay = Boolean(i.display_qty && i.display_unit && i.display_unit_price != null);
    const qty = hasDisplay ? Number(i.display_qty) : i.quantity;
    const unit = hasDisplay ? i.display_unit! : product?.unit;
    const unitPrice = hasDisplay ? Number(i.display_unit_price) : i.unit_price;
    const returnedPrimary = i.returned_qty ?? 0;
    const dual = product ? resolveDualUnit(product) : null;
    const returnedQty = hasDisplay && dual && unit === dual.secondaryUnit
      ? Math.round(returnedPrimary * dual.conversion * 1000) / 1000
      : returnedPrimary;
    return {
      name: i.product_name,
      qty,
      returnedQty,
      unit,
      unitPrice,
      lineTotal: i.line_total,
    };
  });
}

export function toCartProduct(product: Product, rateMode: 'retail' | 'wholesale' = 'retail') {
  const wholesale = Number(product.wholesale_price ?? 0);
  const dual = resolveDualUnit(product);
  const conv = dual?.conversion ?? 1;
  const effectiveWholesale = wholesale > 0
    ? wholesale
    : (dual?.secondaryWholesalePrice != null && conv > 1
      ? Math.round(dual.secondaryWholesalePrice * conv * 100) / 100
      : 0);
  const useWholesale = rateMode === 'wholesale' && effectiveWholesale > 0;
  return {
    id: product.id,
    name: product.name,
    price: useWholesale ? effectiveWholesale : product.sale_price,
    purchase: product.purchase_price,
    wholesale_price: wholesale,
    retail_price: product.sale_price,
    rate_mode: (useWholesale ? 'wholesale' : 'retail') as 'retail' | 'wholesale',
    qty: 1,
    stock: product.stock_quantity,
    unit: product.unit,
    primary_unit: product.unit,
    secondary_unit: dual?.secondaryUnit ?? null,
    unit_conversion: conv,
    secondary_sale_price: dual?.secondarySalePrice ?? null,
    secondary_wholesale_price: dual?.secondaryWholesalePrice ?? null,
    tone: productTone(product.name),
    image_url: product.image_url,
  };
}
