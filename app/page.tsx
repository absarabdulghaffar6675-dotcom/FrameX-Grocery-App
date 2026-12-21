'use client';
import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Bell,
  Boxes,
  ChevronDown,
  ClipboardList,
  Download,
  Grid2X2,
  PackagePlus,
  RefreshCw,
  Settings,
  ShoppingCart,
  Users,
} from 'lucide-react';
import { CustomersPanel } from '../components/customers-panel';
import { DashboardPanel } from '../components/dashboard-panel';
import { PosPanel } from '../components/pos-panel';
import { InventoryPanel, ProductsPanel } from '../components/products-panel';
import { ReceiptModal } from '../components/receipt-modal';
import { ReportsPanel } from '../components/reports-panel';
import { SettingsPanel } from '../components/settings-panel';
import { initials, productTone } from '../lib/format';
import {
  applyQueuedStockDeductions,
  clearAppCaches,
  clearOfflineSnapshot,
  clearShopLocalStorage,
  loadQueuedSales,
  rememberSaleCustomer,
  removeQueuedSale,
  saveOfflineSnapshot,
} from '../lib/offline-queue';
import type { ReceiptPayload } from '../lib/printer';
import {
  loadCategories,
  loadCustomers,
  loadDashboard,
  loadHeldBills,
  loadLatestReceiptSeq,
  loadProducts,
  loadStockMovements,
  loadSaleItems,
  requireShop,
  toReceiptItems,
} from '../lib/shop';
import { supabase } from '../lib/supabase/client';
import type { CartLine, Category, Customer, DashboardData, HeldBill, Product, Sale, ShopContext, StockMovement } from '../lib/types';

const nav = [
  [Grid2X2, 'Dashboard'],
  [ShoppingCart, 'POS Billing'],
  [Boxes, 'Products'],
  [ClipboardList, 'Inventory'],
  [Users, 'Customers'],
  [BarChart3, 'Reports'],
  [Settings, 'Settings'],
] as const;

const emptyDash: DashboardData = {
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
  lowStock: [],
  expiringBatches: [],
  recentBills: [],
  topProducts: [],
};

export default function Home() {
  const [tab, setTab] = useState('Dashboard');
  const [shop, setShop] = useState<ShopContext | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [heldBills, setHeldBills] = useState<HeldBill[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [dashboard, setDashboard] = useState<DashboardData>(emptyDash);
  const [activeReceipt, setActiveReceipt] = useState<ReceiptPayload | null>(null);
  const [receiptCart, setReceiptCart] = useState<CartLine[]>([]);
  const [editingSale, setEditingSale] = useState<Sale | null>(null);
  const [online, setOnline] = useState(true);
  const [queuedCount, setQueuedCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [failedSyncs, setFailedSyncs] = useState<{ localId: string; receiptNumber: string; error: string }[]>([]);
  const [installPrompt, setInstallPrompt] = useState<{ prompt: () => Promise<void> } | null>(null);
  const [message, setMessage] = useState('');
  const [greeting, setGreeting] = useState('Welcome');
  const [dateLabel, setDateLabel] = useState('TODAY');

  const refresh = useCallback(async () => {
    try {
      const context = await requireShop();
      setShop(context);
      const [nextProducts, nextCategories, nextCustomers, nextHeld, nextMovements, latestSeq] = await Promise.all([
        loadProducts(context.userId),
        loadCategories(context.userId),
        loadCustomers(context.userId),
        loadHeldBills(),
        loadStockMovements(),
        navigator.onLine ? loadLatestReceiptSeq() : Promise.resolve(0),
      ]);
      const queue = loadQueuedSales(context.shopId);
      setQueuedCount(queue.length);
      const adjustedProducts = applyQueuedStockDeductions(nextProducts, queue);
      setProducts(adjustedProducts);
      setCategories(nextCategories);
      setMovements(nextMovements);
      setCustomers(nextCustomers);
      setHeldBills(nextHeld);
      setDashboard(await loadDashboard(adjustedProducts, context.shopId));

      if (navigator.onLine) {
        saveOfflineSnapshot({
          userId: context.userId,
          shop: context,
          products: nextProducts,
          categories: nextCategories,
          customers: nextCustomers,
          lastReceiptSeq: latestSeq,
        });
      }
    } catch (error) {
      if (error instanceof Error && ['Signed out', 'Admin account', 'Subscription inactive', 'Setup incomplete'].includes(error.message)) return;
      setMessage(error instanceof Error ? error.message : 'Could not load shop data');
    }
  }, []);

  const syncOfflineSales = useCallback(async () => {
    if (!supabase || !navigator.onLine || !shop?.shopId) return;
    const queue = loadQueuedSales(shop.shopId);
    if (!queue.length) {
      setQueuedCount(0);
      return;
    }
    setSyncing(true);
    let synced = 0;
    const nextFailed: { localId: string; receiptNumber: string; error: string }[] = [];
    for (const item of queue) {
      const syncParams = {
        p_items: item.items.map((line) => ({
          product_id: line.product_id,
          quantity: line.quantity,
          unit_price: line.unit_price,
          ...(!line.is_metric_fraction && line.display_qty != null ? {
            display_qty: line.display_qty,
            display_unit: line.display_unit ?? line.unit,
            display_unit_price: line.display_unit_price ?? line.unit_price,
          } : {}),
        })),
        p_payment_method: item.paymentMethod,
        p_discount: item.discount,
        p_tax: item.tax,
        p_customer_id: item.customerId,
        p_credit_amount: item.creditAmount,
      };
      let { data, error } = await supabase.rpc('complete_sale', {
        ...syncParams,
        p_customer_name: item.customerName || null,
        p_customer_phone: item.customerPhone || null,
        p_cash_given: item.cashGiven ?? null,
        p_change_due: item.changeDue ?? null,
        p_receipt_number: item.receiptNumber,
        p_created_at: item.createdAt,
      });
      if (error && (error.message.toLowerCase().includes('p_customer_name') || error.message.toLowerCase().includes('p_cash_given') || error.message.toLowerCase().includes('p_receipt_number'))) {
        const legacy = await supabase.rpc('complete_sale', syncParams);
        data = legacy.data;
        error = legacy.error;
      }
      if (!error) {
        const syncedSale = data as Sale | null;
        if (syncedSale?.id) {
          rememberSaleCustomer(shop.shopId, syncedSale.id, item.customerName, item.customerPhone);
        }
        removeQueuedSale(shop.shopId, item.localId);
        synced += 1;
      } else {
        nextFailed.push({ localId: item.localId, receiptNumber: item.receiptNumber, error: error.message });
      }
    }
    setSyncing(false);
    setFailedSyncs(nextFailed);
    setQueuedCount(loadQueuedSales(shop.shopId).length);
    if (synced > 0) {
      await refresh();
    }
  }, [refresh, shop?.shopId]);

  useEffect(() => {
    setOnline(navigator.onLine);
    refresh();

    const onOnline = () => {
      setOnline(true);
    };
    const onOffline = () => setOnline(false);
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as unknown as { prompt: () => Promise<void> });
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
    };
  }, [refresh]);

  useEffect(() => {
    if (online && shop?.shopId && queuedCount > 0 && failedSyncs.length === 0) {
      syncOfflineSales();
    }
  }, [online, shop?.shopId, queuedCount, failedSyncs.length, syncOfflineSales]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get('tab');
    if (requested) setTab(requested);
    const now = new Date();
    const hr = now.getHours();
    setGreeting(hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening');
    setDateLabel(now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase());
  }, []);

  function go(label: string) {
    setTab(label);
  }

  async function restock(productId: string, quantity: number) {
    if (!supabase) return;
    if (!navigator.onLine) {
      setMessage('Reconnect to the internet to adjust stock.');
      return;
    }
    const { error } = await supabase.rpc('adjust_stock', {
      p_product_id: productId,
      p_quantity: quantity,
      p_reason: quantity < 0 ? 'adjustment' : 'restock',
      p_note: quantity < 0 ? 'Inventory adjustment' : 'Inventory restock',
    });
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage('Stock updated.');
    await refresh();
  }

  async function onSold(_sale: Sale, payload: ReceiptPayload) {
    setActiveReceipt(payload);
    await refresh();
  }

  async function onEdited(_sale: Sale, payload: ReceiptPayload) {
    setEditingSale(null);
    setActiveReceipt(payload);
    await refresh();
  }

  async function startEditSale(sale: Sale) {
    if (!shop) return;
    if (sale.offline) {
      setMessage('Sync this offline bill online first before editing it.');
      return;
    }
    if ((sale.returned_amount ?? 0) > 0 || sale.status === 'returned') {
      setMessage('This receipt already has recorded returns. Use Return instead.');
      return;
    }
    const items = await loadSaleItems(sale.id);
    const editLines = items.flatMap((item) => {
      const current = products.find((product) => product.id === item.product_id);
      if (!current) return [];
      const wholesale = Number(current.wholesale_price ?? 0);
      const conv = current.unit_conversion && current.unit_conversion > 1 ? Number(current.unit_conversion) : 1;
      const useDisplay = Boolean(item.display_qty && item.display_unit && item.display_unit_price != null);
      const lineUnit = useDisplay ? item.display_unit! : current.unit;
      const isSecondary = Boolean(current.secondary_unit && lineUnit === current.secondary_unit && conv > 1);
      const linePrice = useDisplay ? Number(item.display_unit_price) : item.unit_price;
      const lineQty = useDisplay ? Number(item.display_qty) : item.quantity;
      const lineStockPrimary = current.stock_quantity + item.quantity;
      const lineStock = isSecondary ? Math.round(lineStockPrimary * conv) : lineStockPrimary;
      const expectedSecRetail = current.secondary_sale_price && current.secondary_sale_price > 0
        ? current.secondary_sale_price
        : Math.round((current.sale_price / conv) * 100) / 100;
      const expectedRetail = isSecondary ? expectedSecRetail : current.sale_price;
      const expectedSecWs = current.secondary_wholesale_price && current.secondary_wholesale_price > 0
        ? current.secondary_wholesale_price
        : wholesale > 0
          ? Math.round((wholesale / conv) * 100) / 100
          : 0;
      const expectedWs = isSecondary ? expectedSecWs : wholesale;
      const rateMode = Math.abs(linePrice - expectedRetail) < 0.01
        ? 'retail' as const
        : expectedWs > 0 && Math.abs(linePrice - expectedWs) < 0.01
          ? 'wholesale' as const
          : 'custom' as const;
      return [{
        id: current.id,
        name: current.name,
        price: linePrice,
        purchase: isSecondary ? current.purchase_price / conv : current.purchase_price,
        wholesale_price: wholesale,
        retail_price: current.sale_price,
        rate_mode: rateMode,
        qty: lineQty,
        stock: lineStock,
        unit: lineUnit,
        primary_unit: current.unit,
        secondary_unit: current.secondary_unit ?? null,
        unit_conversion: conv,
        secondary_sale_price: current.secondary_sale_price ?? null,
        secondary_wholesale_price: current.secondary_wholesale_price ?? null,
        tone: productTone(current.name),
        image_url: current.image_url,
      }];
    });
    if (!editLines.length) {
      setMessage('None of the products on this receipt exist in the current catalogue.');
      return;
    }
    setMessage('');
    setCart(editLines);
    setEditingSale(sale);
    setTab('POS Billing');
  }

  async function openRecentBill(sale: Sale) {
    if (!shop) return;
    if (sale.offline && sale.items) {
      const customer = customers.find((c) => c.id === sale.customer_id);
      const reusableLines = sale.items.flatMap((item) => {
        const current = products.find((product) => product.id === item.product_id);
        if (!current || current.stock_quantity <= 0) return [];
        return [{
          id: current.id, name: current.name, price: item.unit_price ?? current.sale_price, purchase: current.purchase_price,
          wholesale_price: current.wholesale_price ?? 0, retail_price: current.sale_price,
          rate_mode: (current.wholesale_price > 0 && Math.abs((item.unit_price ?? current.sale_price) - current.wholesale_price) < 0.005 ? 'wholesale' : Math.abs((item.unit_price ?? current.sale_price) - current.sale_price) < 0.005 ? 'retail' : 'custom') as 'retail' | 'wholesale' | 'custom',
          qty: Math.min(item.quantity, current.stock_quantity), stock: current.stock_quantity, unit: current.unit,
          primary_unit: current.unit,
          secondary_unit: current.secondary_unit ?? null,
          unit_conversion: current.unit_conversion ?? 1,
          secondary_sale_price: current.secondary_sale_price ?? null,
          secondary_wholesale_price: current.secondary_wholesale_price ?? null,
          tone: productTone(current.name), image_url: current.image_url,
        }];
      });
      setReceiptCart(reusableLines);
      setActiveReceipt({
        shop,
        sale,
        items: sale.items.map((i) => ({
          name: i.product_name,
          qty: i.display_qty ?? i.quantity,
          unit: i.display_unit ?? products.find((product) => product.id === i.product_id)?.unit,
          unitPrice: i.display_unit_price ?? i.unit_price,
          lineTotal: i.line_total,
        })),
        customerName: sale.customerName ?? customer?.name ?? null,
        customerPhone: sale.customerPhone ?? customer?.phone ?? null,
        cashGiven: sale.cashGiven,
        changeDue: sale.changeDue,
      });
      return;
    }

    const items = await loadSaleItems(sale.id);
    const customer = customers.find((c) => c.id === sale.customer_id);
    const reusableLines = items.flatMap((item) => {
      const current = products.find((product) => product.id === item.product_id);
      const remainingQty = Math.max(0, item.quantity - (item.returned_qty ?? 0));
      if (!current || current.stock_quantity <= 0 || remainingQty <= 0) return [];
      return [{
        id: current.id, name: current.name, price: item.unit_price ?? current.sale_price, purchase: current.purchase_price,
        wholesale_price: current.wholesale_price ?? 0, retail_price: current.sale_price,
        rate_mode: (current.wholesale_price > 0 && Math.abs((item.unit_price ?? current.sale_price) - current.wholesale_price) < 0.005 ? 'wholesale' : Math.abs((item.unit_price ?? current.sale_price) - current.sale_price) < 0.005 ? 'retail' : 'custom') as 'retail' | 'wholesale' | 'custom',
        qty: Math.min(remainingQty, current.stock_quantity), stock: current.stock_quantity, unit: current.unit,
        primary_unit: current.unit,
        secondary_unit: current.secondary_unit ?? null,
        unit_conversion: current.unit_conversion ?? 1,
        secondary_sale_price: current.secondary_sale_price ?? null,
        secondary_wholesale_price: current.secondary_wholesale_price ?? null,
        tone: productTone(current.name), image_url: current.image_url,
      }];
    });
    setReceiptCart(reusableLines);
    setActiveReceipt({
      shop,
      sale,
      items: toReceiptItems(items, products),
      customerName: sale.customerName ?? customer?.name ?? null,
      customerPhone: sale.customerPhone ?? customer?.phone ?? null,
      cashGiven: sale.cashGiven,
      changeDue: sale.changeDue,
    });
  }

  async function signOut() {
    clearOfflineSnapshot(shop?.userId);
    clearShopLocalStorage(shop?.shopId, queuedCount === 0);
    sessionStorage.removeItem('framex_google_signup');
    await clearAppCaches();
    await supabase?.auth.signOut();
    location.href = '/login';
  }

  return (
    <main>
      <aside className="sidebar">
        <div className="brand">
          <img
            src={shop?.logoUrl || '/framex-logo.png'}
            alt="FrameX"
            style={{ width: 33, height: 33, objectFit: 'contain', borderRadius: 7 }}
          />
          <span>Frame<span>X</span></span>
        </div>
        <p className="shop"><b>{shop?.shopName ?? 'Your shop'}</b><small>{shop?.shopAddress || 'Pakistan'}</small></p>
        <nav>
          {nav.map(([Icon, label]) => (
            <button onClick={() => go(label)} className={tab === label ? 'active' : ''} key={label} type="button">
              <Icon size={20} />{label}
            </button>
          ))}
        </nav>
        <div className="upgrade">
          <b>{shop?.isTrial ? '14-day free trial' : 'Grow with FrameX'}</b>
          <small>
            {shop?.isTrial
              ? `${shop.trialDaysLeft ?? 0} day${shop.trialDaysLeft === 1 ? '' : 's'} left in trial`
              : 'Your subscription is active'}
          </small>
          <button type="button" onClick={() => { location.href = '/subscription'; }}>
            {shop?.isTrial ? 'Upgrade plan' : 'Manage plan'}
          </button>
        </div>
        <button className="profile" type="button" onClick={signOut}>
          <span>{initials(shop?.ownerName || 'FX')}</span>
          <div><b>{shop?.ownerName ?? 'Shop Owner'}</b><small>Sign out</small></div>
          <ChevronDown size={16} />
        </button>
      </aside>

      <section className={tab === 'POS Billing' ? 'content is-pos-tab' : 'content'}>
        {tab !== 'POS Billing' && <header>
          <div>
            <p className="eyebrow">{dateLabel}</p>
            <h1>{tab === 'Dashboard' ? `${greeting}, ${shop?.ownerName?.split(' ')[0] || 'there'}!` : tab}</h1>
          </div>
          <div className="head-actions">
            {installPrompt && (
              <button
                type="button"
                className="bt-btn"
                onClick={async () => {
                  await installPrompt.prompt();
                  setInstallPrompt(null);
                }}
              >
                <Download size={15} /> Install app
              </button>
            )}
            {queuedCount > 0 && (
              <button type="button" className="sync-pill" disabled={!online || syncing} onClick={syncOfflineSales}>
                <RefreshCw size={14} /> {syncing ? 'Syncing…' : `Sync ${queuedCount} offline`}
              </button>
            )}
            <button className="icon" type="button" onClick={() => setTab('Dashboard')} title="Alerts">
              <Bell size={20} />
              {dashboard.lowStock.length > 0 && <i />}
            </button>
            <button className="icon" type="button" onClick={() => setTab('Settings')} title="Settings">
              <Settings size={20} />
            </button>
            <button className={`online ${!online ? 'is-offline' : ''}`} type="button">
              <span /> {online ? 'Online' : 'Offline'}
            </button>
          </div>
        </header>}

        {message && <p className="pos-message">{message}</p>}
        {failedSyncs.length > 0 && shop && (
          <div className="pos-message" style={{ display: 'grid', gap: 6 }}>
            <b>Some offline bills need attention:</b>
            {failedSyncs.map((f) => (
              <div key={f.localId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span>#{f.receiptNumber}: {f.error}</span>
                <span style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="mini-btn" disabled={!online || syncing} onClick={syncOfflineSales}>Retry</button>
                  <button
                    type="button"
                    className="mini-btn warn"
                    onClick={() => {
                      removeQueuedSale(shop.shopId, f.localId);
                      setFailedSyncs((prev) => prev.filter((x) => x.localId !== f.localId));
                      setQueuedCount(loadQueuedSales(shop.shopId).length);
                      refresh();
                    }}
                  >
                    Discard
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        {tab === 'Dashboard' && (
          <div className="screen-title">
            <div>
              <p className="eyebrow">{shop?.shopName ?? 'SHOP'}</p>
              <h1>Today&apos;s overview</h1>
            </div>
            <button className="green" type="button" onClick={() => setTab('POS Billing')}><PackagePlus size={19} /> New bill</button>
          </div>
        )}

        {tab === 'Dashboard' && (
          <DashboardPanel
            data={dashboard}
            currency={shop?.currency}
            onOpenProducts={() => setTab('Products')}
            onOpenInventory={() => setTab('Inventory')}
            onOpenReports={() => setTab('Reports')}
            onOpenPos={() => setTab('POS Billing')}
            onOpenBill={openRecentBill}
          />
        )}

        {tab === 'POS Billing' && shop && (
          <PosPanel
            key={shop.shopId}
            shop={shop}
            products={products}
            productCategories={categories}
            customers={customers}
            heldBills={heldBills}
            cart={cart}
            setCart={setCart}
            onSold={onSold}
            onHeldChanged={refresh}
            onCustomerAdded={refresh}
            onProductAdded={refresh}
            onBack={() => setTab('Dashboard')}
            editingSale={editingSale}
            onCancelEdit={() => setEditingSale(null)}
            onEdited={onEdited}
            ready={Boolean(shop)}
            online={online}
          />
        )}

        {tab === 'Products' && shop && (
          <ProductsPanel key={shop.shopId} shopId={shop.shopId} currency={shop.currency} products={products} categories={categories} onChange={refresh} />
        )}

        {tab === 'Inventory' && (
          <InventoryPanel products={products} movements={movements} currency={shop?.currency} onRestock={restock} />
        )}

        {tab === 'Customers' && shop && (
          <CustomersPanel key={shop.shopId} shopId={shop.shopId} currency={shop.currency} customers={customers} onChange={refresh} />
        )}

        {tab === 'Reports' && shop && (
          <ReportsPanel
            key={shop.shopId}
            shop={shop}
            products={products}
            customers={customers}
            onOpenReceipt={setActiveReceipt}
            onEditSale={startEditSale}
            onRefreshShop={refresh}
          />
        )}

        {tab === 'Settings' && shop && (
          <SettingsPanel key={shop.shopId} shop={shop} onSaved={refresh} onSignOut={signOut} />
        )}
      </section>

      <nav className="mobile-nav">
        {nav.map(([Icon, label]) => (
          <button onClick={() => go(label)} className={tab === label ? 'active' : ''} key={label} type="button">
            <Icon size={18} /><span>{label === 'POS Billing' ? 'POS' : label}</span>
          </button>
        ))}
      </nav>

      {activeReceipt && (
        <ReceiptModal
          payload={activeReceipt}
          logoUrl={shop?.logoUrl}
          onClose={() => { setActiveReceipt(null); setReceiptCart([]); }}
          onEditBill={
            activeReceipt.sale.id && !activeReceipt.sale.offline && activeReceipt.sale.status !== 'returned' && (activeReceipt.sale.returned_amount ?? 0) <= 0
              ? () => {
                  const target = activeReceipt.sale as Sale;
                  setActiveReceipt(null);
                  setReceiptCart([]);
                  startEditSale(target);
                }
              : undefined
          }
          onReuseAsNewBill={receiptCart.length ? () => {
            setCart(receiptCart);
            setActiveReceipt(null);
            setReceiptCart([]);
            setTab('POS Billing');
          } : undefined}
        />
      )}
    </main>
  );
}
