'use client';
import { useEffect, useState } from 'react';
import { InventoryPanel, ProductsPanel } from '../../components/products-panel';
import { loadBatches, loadCategories, loadProducts, loadStockMovements, requireShop } from '../../lib/shop';
import { supabase } from '../../lib/supabase/client';
import type { Category, Product, ProductBatch, StockMovement } from '../../lib/types';
import styles from './products.module.css';

export default function ProductsPage() {
  const [shopId, setShopId] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [batches, setBatches] = useState<ProductBatch[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [tab, setTab] = useState<'Catalogue' | 'Inventory'>('Catalogue');
  const [initialBarcode, setInitialBarcode] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    try {
      const shop = await requireShop();
      setShopId(shop.shopId);
      const [nextProducts, nextCategories, nextBatches, nextMovements] = await Promise.all([
        loadProducts(),
        loadCategories(),
        loadBatches(),
        loadStockMovements(),
      ]);
      setProducts(nextProducts);
      setCategories(nextCategories);
      setBatches(nextBatches);
      setMovements(nextMovements);
    } catch (error) {
      if (error instanceof Error && ['Signed out', 'Admin account', 'Subscription inactive'].includes(error.message)) return;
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

  async function receiveBatch(input: {
    productId: string;
    quantity: number;
    batchNumber: string;
    expiryDate: string;
    purchasePrice: string;
    note: string;
  }) {
    if (!supabase) return;
    const { error } = await supabase.rpc('receive_stock_batch', {
      p_product_id: input.productId,
      p_quantity: input.quantity,
      p_batch_number: input.batchNumber || null,
      p_expiry_date: input.expiryDate || null,
      p_purchase_price: input.purchasePrice ? Number(input.purchasePrice) : null,
      p_note: input.note || null,
    });
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage('Batch received and stock updated.');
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
        <button className={tab === 'Inventory' ? styles.active : ''} onClick={() => setTab('Inventory')}>Inventory & Batches</button>
        <button onClick={() => { location.href = '/'; }}>Dashboard</button>
      </div>
      {message && <p className={styles.message}>{message}</p>}
      {tab === 'Catalogue'
        ? <ProductsPanel shopId={shopId} products={products} categories={categories} batches={batches} initialBarcode={initialBarcode} onChange={load} />
        : <InventoryPanel products={products} batches={batches} movements={movements} onRestock={restock} onReceiveBatch={receiveBatch} />}
    </main>
  );
}
