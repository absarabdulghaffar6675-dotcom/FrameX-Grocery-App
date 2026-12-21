'use client';
import { useEffect, useState } from 'react';
import { InventoryPanel, ProductsPanel } from '../../components/products-panel';
import { loadCategories, loadCustomers, loadLatestReceiptSeq, loadProducts, loadStockMovements, requireShop } from '../../lib/shop';
import { applyQueuedStockDeductions, loadQueuedSales, saveOfflineSnapshot } from '../../lib/offline-queue';
import { supabase } from '../../lib/supabase/client';
import type { Category, Product, StockMovement } from '../../lib/types';
import styles from './products.module.css';

export default function ProductsPage() {
  const [shopId, setShopId] = useState('');
  const [currency, setCurrency] = useState('PKR');
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [tab, setTab] = useState<'Catalogue' | 'Inventory'>('Catalogue');
  const [initialBarcode, setInitialBarcode] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    try {
      const shop = await requireShop();
      setShopId(shop.shopId);
      setCurrency(shop.currency);
      const [nextProducts, nextCategories, nextMovements, nextCustomers, latestSeq] = await Promise.all([
        loadProducts(shop.userId),
        loadCategories(shop.userId),
        loadStockMovements(),
        navigator.onLine ? loadCustomers(shop.userId) : Promise.resolve([]),
        navigator.onLine ? loadLatestReceiptSeq() : Promise.resolve(0),
      ]);
      const queue = loadQueuedSales(shop.shopId);
      setProducts(applyQueuedStockDeductions(nextProducts, queue));
      setCategories(nextCategories);
      setMovements(nextMovements);
      if (navigator.onLine) {
        saveOfflineSnapshot({
          userId: shop.userId,
          shop,
          products: nextProducts,
          categories: nextCategories,
          customers: nextCustomers,
          lastReceiptSeq: latestSeq,
        });
      }
    } catch (error) {
      if (error instanceof Error && ['Signed out', 'Admin account', 'Subscription inactive', 'Setup incomplete'].includes(error.message)) return;
      setMessage(error instanceof Error ? error.message : 'Could not load products');
    }
  }

  useEffect(() => { load(); }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('view') === 'inventory') setTab('Inventory');
    const barcodeParam = params.get('barcode');
    if (barcodeParam) setInitialBarcode(barcodeParam);
  }, []);

  async function restock(id: string, qty: number) {
    if (!supabase) return;
    if (!navigator.onLine) {
      setMessage('Reconnect to the internet to adjust stock.');
      return;
    }
    if (!Number.isFinite(qty) || qty === 0) {
      setMessage('Enter a non-zero quantity.');
      return;
    }
    const { error } = await supabase.rpc('adjust_stock', {
      p_product_id: id,
      p_quantity: qty,
      p_reason: qty < 0 ? 'adjustment' : 'restock',
      p_note: qty < 0 ? 'Inventory adjustment' : 'Inventory restock',
    });
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage('Stock updated.');
    await load();
  }


  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className="eyebrow">INVENTORY CATALOGUE</p>
          <h1>Products & stock</h1>
        </div>
        <button className="green" onClick={() => { location.href = '/?tab=POS%20Billing'; }}>Open POS</button>
      </header>
      <div className={styles.tabs}>
        <button className={tab === 'Catalogue' ? styles.active : ''} onClick={() => setTab('Catalogue')}>Catalogue</button>
        <button className={tab === 'Inventory' ? styles.active : ''} onClick={() => setTab('Inventory')}>Inventory</button>
        <button onClick={() => { location.href = '/'; }}>Dashboard</button>
      </div>
      {message && <p className={styles.message}>{message}</p>}
      {tab === 'Catalogue'
        ? <ProductsPanel shopId={shopId} currency={currency} products={products} categories={categories} initialBarcode={initialBarcode} onChange={load} />
        : <InventoryPanel products={products} movements={movements} currency={currency} onRestock={restock} />}
    </main>
  );
}
