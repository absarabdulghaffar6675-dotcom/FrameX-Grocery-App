'use client';
import { ChangeEvent, FormEvent, useEffect, useMemo, useState } from 'react';
import { Camera, Sparkles } from 'lucide-react';
import { BarcodeScannerModal } from './barcode-scanner-modal';
import { BarcodeLabelModal } from './barcode-label-modal';
import { generateEan13Barcode } from '../lib/barcode';
import { supabase } from '../lib/supabase/client';
import type { Category, Product, ProductBatch, StockMovement } from '../lib/types';
import styles from '../app/products/products.module.css';

const blank = {
  name: '',
  barcode: '',
  sale_price: '',
  purchase_price: '',
  stock_quantity: '0',
  minimum_stock: '0',
  unit: 'piece',
  category_id: '',
  image_url: '',
};

const units = ['piece', 'pack', 'kg', 'gram', 'liter', 'milliliter'];

export function ProductsPanel({
  shopId,
  products,
  categories,
  batches,
  initialBarcode,
  onChange,
}: {
  shopId: string;
  products: Product[];
  categories: Category[];
  batches: ProductBatch[];
  initialBarcode?: string;
  onChange: () => Promise<void> | void;
}) {
  const [form, setForm] = useState(() => ({ ...blank, barcode: initialBarcode ?? '' }));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [labelProduct, setLabelProduct] = useState<Product | null>(null);
  const [restockId, setRestockId] = useState<string | null>(null);
  const [restockQty, setRestockQty] = useState('1');

  useEffect(() => {
    if (initialBarcode && !editingId) {
      setForm((prev) => ({ ...prev, barcode: initialBarcode }));
    }
  }, [initialBarcode, editingId]);

  const visible = useMemo(
    () => products.filter((product) => `${product.name} ${product.barcode ?? ''} ${product.category_name ?? ''}`.toLowerCase().includes(query.toLowerCase())),
    [products, query],
  );
  const expiryByProduct = useMemo(() => {
    const map = new Map<string, ProductBatch>();
    for (const batch of batches) {
      if (!batch.expiry_date) continue;
      const previous = map.get(batch.product_id);
      if (!previous || batch.expiry_date < (previous.expiry_date || '9999-12-31')) map.set(batch.product_id, batch);
    }
    return map;
  }, [batches]);
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

  function startEdit(product: Product) {
    setShowEditor(true);
    setEditingId(product.id);
    setImageFile(null);
    setForm({
      name: product.name,
      barcode: product.barcode ?? '',
      sale_price: String(product.sale_price),
      purchase_price: String(product.purchase_price),
      stock_quantity: String(product.stock_quantity),
      minimum_stock: String(product.minimum_stock),
      unit: product.unit,
      category_id: product.category_id ?? '',
      image_url: product.image_url ?? '',
    });
    setMessage('');
  }

  function resetForm() {
    setEditingId(null);
    setImageFile(null);
    setForm(blank);
    setShowEditor(false);
  }

  function fillGeneratedBarcode() {
    const code = generateEan13Barcode(products.map((p) => p.barcode));
    setForm((prev) => ({ ...prev, barcode: code }));
  }

  async function saveProduct(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setMessage('');

    let imageUrl = form.image_url || null;
    if (imageFile && shopId) {
      const safe = imageFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${shopId}/products/${crypto.randomUUID()}-${safe}`;
      const upload = await supabase.storage.from('shop-assets').upload(path, imageFile, { upsert: true });
      if (upload.error) {
        setBusy(false);
        setMessage(`Image upload failed: ${upload.error.message}`);
        return;
      }
      const { data: pub } = supabase.storage.from('shop-assets').getPublicUrl(path);
      imageUrl = pub.publicUrl;
    }

    const trimmedBarcode = form.barcode.trim();
    const resolvedBarcode = trimmedBarcode
      || (!editingId ? generateEan13Barcode(products.map((p) => p.barcode)) : null);

    const payload = {
      shop_id: shopId,
      category_id: form.category_id || null,
      name: form.name.trim(),
      barcode: resolvedBarcode,
      sale_price: Number(form.sale_price),
      purchase_price: Number(form.purchase_price || 0),
      minimum_stock: Number(form.minimum_stock),
      unit: form.unit,
      image_url: imageUrl,
      ...(editingId ? {} : { stock_quantity: Number(form.stock_quantity) }),
    };

    const queryBuilder = editingId
      ? supabase.from('products').update(payload).eq('id', editingId)
      : supabase.from('products').insert(payload);
    const { error } = await queryBuilder;
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    resetForm();
    setMessage(
      editingId
        ? 'Product updated.'
        : `Product added with barcode ${resolvedBarcode}.`,
    );
    await onChange();
  }

  async function addCategory() {
    if (!supabase || !category.trim()) return;
    const { error } = await supabase.from('categories').insert({ shop_id: shopId, name: category.trim() });
    if (error) {
      setMessage(error.message);
      return;
    }
    setCategory('');
    await onChange();
  }

  async function removeCategory(id: string) {
    if (!supabase || !confirm('Delete this category? Products stay in the catalogue, uncategorised.')) return;
    const { error } = await supabase.from('categories').delete().eq('id', id);
    if (error) {
      setMessage(error.message);
      return;
    }
    await onChange();
  }

  async function removeProduct(id: string) {
    if (!supabase || !confirm('Delete this product from the catalogue?')) return;
    const { error } = await supabase.from('products').delete().eq('id', id);
    if (error) {
      setMessage(error.message);
      return;
    }
    if (editingId === id) resetForm();
    await onChange();
  }

  async function restock() {
    if (!supabase || !restockId) return;
    const quantity = Number(restockQty);
    if (!quantity) {
      setMessage('Enter a restock quantity.');
      return;
    }
    const { error } = await supabase.rpc('adjust_stock', {
      p_product_id: restockId,
      p_quantity: quantity,
      p_reason: quantity < 0 ? 'adjustment' : 'restock',
      p_note: quantity < 0 ? 'Manual stock adjustment' : 'Manual restock',
    });
    if (error) {
      setMessage(error.message);
      return;
    }
    setRestockId(null);
    setRestockQty('1');
    setMessage('Stock updated.');
    await onChange();
  }

  return (
    <div className={styles.layout}>
      <section className={styles.card}>
        {message && <p className={styles.message}>{message}</p>}
        <div className={styles.toolbar}>
          <input className={styles.search} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, barcode or category" />
          <button type="button" className="green" onClick={() => { setEditingId(null); setImageFile(null); setForm(blank); setShowEditor(true); }}>+ Add product</button>
        </div>
        <div className={styles.tableHeader}>
          <b>Product</b><b>Category</b><b>Price</b><b>Stock & expiry</b><b />
        </div>
        {visible.length ? visible.map((product) => (
          <div className={styles.row} key={product.id}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {product.image_url && <img src={product.image_url} alt={product.name} className={styles.thumb} />}
              <span>
                <b>{product.name}</b>
                <small>{product.barcode || 'No barcode'} · {product.unit}</small>
              </span>
            </span>
            <span>{product.category_name || 'Uncategorised'}</span>
            <span>Rs. {product.sale_price.toLocaleString()}</span>
            <span className={product.stock_quantity <= product.minimum_stock ? styles.low : ''}>
              <b>{product.stock_quantity} {product.unit}</b>
              {(() => { const batch = expiryByProduct.get(product.id); if (!batch) return <small className={styles.noExpiry}>No expiry date</small>; const expired = Boolean(batch.expiry_date && batch.expiry_date <= today); const expiring = Boolean(batch.expiry_date && batch.expiry_date <= soon); return <small className={expired ? styles.expired : expiring ? styles.expiring : styles.expiryOk}>{expired ? 'Expired' : expiring ? 'Expiring soon' : 'Expiry'}: {batch.expiry_date}</small>; })()}
            </span>
            <span className={styles.actions}>
              <button type="button" onClick={() => startEdit(product)}>Edit</button>
              <button type="button" onClick={() => { setRestockId(product.id); setRestockQty('1'); }}>Stock</button>
               <button type="button" onClick={() => setLabelProduct(product)}>Label</button>
              <button type="button" onClick={() => removeProduct(product.id)}>Delete</button>
            </span>
          </div>
        )) : <p className={styles.empty}>No products yet. Add your first product using the form.</p>}
        {restockId && (
          <div className={styles.restock}>
            <label>Add or remove stock
              <input type="number" step="0.001" value={restockQty} onChange={(event) => setRestockQty(event.target.value)} />
            </label>
            <button className="green" type="button" onClick={restock}>Apply</button>
            <button type="button" onClick={() => setRestockId(null)}>Cancel</button>
          </div>
        )}
      </section>
      {showEditor && <aside className={styles.card}>
        <p className="eyebrow">{editingId ? 'EDIT PRODUCT' : 'ADD PRODUCT'}</p>
        <h2>{editingId ? 'Update catalogue item' : 'Add to inventory'}</h2>
        <form className={styles.form} onSubmit={saveProduct}>
          <label>Product name<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
          <div className={styles.grid}>
            <label>Sale price<input required min="0" step="0.01" type="number" value={form.sale_price} onChange={(event) => setForm({ ...form, sale_price: event.target.value })} /></label>
            <label>Purchase price<input min="0" step="0.01" type="number" value={form.purchase_price} onChange={(event) => setForm({ ...form, purchase_price: event.target.value })} /></label>
          </div>
          <div className={styles.grid}>
            <label>{editingId ? 'Current stock' : 'Opening stock'}
              <input min="0" step="0.001" type="number" disabled={Boolean(editingId)} value={form.stock_quantity} onChange={(event) => setForm({ ...form, stock_quantity: event.target.value })} />
            </label>
            <label>Minimum stock<input min="0" step="0.001" type="number" value={form.minimum_stock} onChange={(event) => setForm({ ...form, minimum_stock: event.target.value })} /></label>
          </div>
          <label>
            <span>Barcode <small style={{ fontWeight: 400, color: '#7c899c' }}>(auto-generated if blank)</small></span>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                style={{ flex: 1, minWidth: 0 }}
                value={form.barcode}
                onChange={(event) => setForm({ ...form, barcode: event.target.value })}
                placeholder="Scan or leave blank to auto-generate"
              />
              <button
                type="button"
                onClick={fillGeneratedBarcode}
                title="Generate EAN-13 barcode"
                style={{ background: '#edfbf1', color: '#08a83f', padding: '0 10px', borderRadius: 8, fontWeight: 700, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <Sparkles size={13} /> Auto
              </button>
              <button
                type="button"
                onClick={() => setScanOpen(true)}
                title="Scan barcode with camera"
                style={{ background: '#eef5ff', color: '#1477e8', padding: '0 10px', borderRadius: 8, fontWeight: 700, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <Camera size={13} /> Scan
              </button>
            </div>
          </label>
          <div className={styles.grid}>
            <label>Unit<select value={form.unit} onChange={(event) => setForm({ ...form, unit: event.target.value })}>{units.map((unit) => <option key={unit}>{unit}</option>)}</select></label>
            <label>Category
              <select value={form.category_id} onChange={(event) => setForm({ ...form, category_id: event.target.value })}>
                <option value="">Uncategorised</option>
                {categories.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
              </select>
            </label>
          </div>
          <label>Product photo (optional)
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e: ChangeEvent<HTMLInputElement>) => setImageFile(e.target.files?.[0] ?? null)} />
          </label>
          <button disabled={busy} className="green">{busy ? 'Saving…' : editingId ? 'Save changes' : 'Add product'}</button>
          {editingId && <button type="button" onClick={resetForm}>Cancel edit</button>}
        </form>
        <hr />
        <div className={styles.form}>
          <label>New category<input value={category} onChange={(event) => setCategory(event.target.value)} placeholder="e.g. Drinks" /></label>
          <button type="button" onClick={addCategory}>Add category</button>
          <div className={styles.chips}>
            {categories.map((item) => (
              <span key={item.id}>
                {item.name}
                <button type="button" onClick={() => removeCategory(item.id)}>×</button>
              </span>
            ))}
          </div>
        </div>
      </aside>}

      {scanOpen && (
        <BarcodeScannerModal
          title="Scan product barcode"
          defaultContinuous={false}
          onScan={(code) => {
            setForm((prev) => ({ ...prev, barcode: code }));
            return { ok: true, label: `Captured barcode ${code}` };
          }}
          onClose={() => setScanOpen(false)}
        />
      )}
      {labelProduct && <BarcodeLabelModal product={labelProduct} currency="PKR" onClose={() => setLabelProduct(null)} />}
    </div>
  );
}

export function InventoryPanel({
  products,
  batches,
  movements,
  onRestock,
  onReceiveBatch,
}: {
  products: Product[];
  batches: ProductBatch[];
  movements: StockMovement[];
  onRestock: (id: string, qty: number) => Promise<void>;
  onReceiveBatch: (input: {
    productId: string;
    quantity: number;
    batchNumber: string;
    expiryDate: string;
    purchasePrice: string;
    note: string;
  }) => Promise<void>;
}) {
  const [qty, setQty] = useState<Record<string, string>>({});
  const [batchForm, setBatchForm] = useState({
    productId: products[0]?.id ?? '',
    quantity: '10',
    batchNumber: '',
    expiryDate: '',
    purchasePrice: '',
    note: '',
  });
  const [busy, setBusy] = useState(false);

  const low = products.filter((product) => product.stock_quantity <= product.minimum_stock);
  const todayStr = new Date().toISOString().slice(0, 10);
  const inThirtyDays = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const batchByProduct = useMemo(() => {
    const map = new Map<string, ProductBatch>();
    for (const batch of batches) {
      if (!batch.expiry_date) continue;
      const current = map.get(batch.product_id);
      if (!current || batch.expiry_date < (current.expiry_date || '9999-12-31')) map.set(batch.product_id, batch);
    }
    return map;
  }, [batches]);
  const expiredCount = [...batchByProduct.values()].filter((batch) => batch.expiry_date && batch.expiry_date <= todayStr).length;
  const expiringCount = [...batchByProduct.values()].filter((batch) => batch.expiry_date && batch.expiry_date > todayStr && batch.expiry_date <= inThirtyDays).length;

  async function submitBatch(e: FormEvent) {
    e.preventDefault();
    const pid = batchForm.productId || products[0]?.id;
    if (!pid) return;
    setBusy(true);
    await onReceiveBatch({ ...batchForm, productId: pid, quantity: Number(batchForm.quantity) });
    setBusy(false);
    setBatchForm((prev) => ({ ...prev, batchNumber: '', expiryDate: '', purchasePrice: '', note: '' }));
  }

  return (
    <div className={styles.inventoryWrap}>
      <div className={styles.inventorySummary}>
        <div><small>Total products</small><b>{products.length}</b><span>catalogue items</span></div>
        <div><small>Low stock</small><b className={low.length ? styles.warnText : ''}>{low.length}</b><span>needs restocking</span></div>
        <div><small>Expiring soon</small><b className={expiringCount ? styles.warnText : ''}>{expiringCount}</b><span>within 30 days</span></div>
        <div><small>Expired products</small><b className={expiredCount ? styles.dangerText : ''}>{expiredCount}</b><span>not for sale</span></div>
      </div>
      <div className={styles.layout}>
        <section className={styles.card}>
          <div className={styles.toolbar}>
            <div><p className="eyebrow">LIVE INVENTORY</p><p className={styles.note}>{low.length} product{low.length === 1 ? '' : 's'} at or below minimum stock.</p></div>
          </div>
          <div className={styles.tableHeader}>
            <b>Product</b><b>Minimum</b><b>On hand</b><b>Nearest expiry</b><b>Quick adjust</b>
          </div>
          {products.map((product) => (
            <div className={styles.row} key={product.id}>
              <span>
                <b>{product.name}</b>
                <small>{product.category_name || 'Uncategorised'} · {product.unit}</small>
              </span>
              <span>{product.minimum_stock} {product.unit}</span>
              <span className={product.stock_quantity <= product.minimum_stock ? styles.low : ''}><b>{product.stock_quantity}</b> {product.unit}</span>
              <span>{(() => { const batch = batchByProduct.get(product.id); if (!batch) return <small className={styles.noExpiry}>No expiry</small>; const expired = Boolean(batch.expiry_date && batch.expiry_date <= todayStr); const expiring = Boolean(batch.expiry_date && batch.expiry_date <= inThirtyDays); return <small className={expired ? styles.expired : expiring ? styles.expiring : styles.expiryOk}>{expired ? 'Expired' : expiring ? 'Expiring' : 'Good'} · {batch.expiry_date}</small>; })()}</span>
              <span>
                <input
                  className={styles.qty}
                  type="number"
                  step="0.001"
                  value={qty[product.id] ?? '1'}
                  onChange={(event) => setQty({ ...qty, [product.id]: event.target.value })}
                />
              </span>
              <span className={styles.actions}>
                <button type="button" onClick={() => onRestock(product.id, Number(qty[product.id] ?? '1'))}>Apply</button>
              </span>
            </div>
          ))}
          {!products.length && <p className={styles.empty}>Add products first, then restock from this list.</p>}
        </section>

        <aside className={styles.card}>
          <p className="eyebrow">STOCK RECEIVING</p>
          <h2>Add stock & expiry date</h2>
          <form className={styles.form} onSubmit={submitBatch}>
            <label>Product
              <select
                required
                value={batchForm.productId || products[0]?.id || ''}
                onChange={(e) => setBatchForm({ ...batchForm, productId: e.target.value })}
              >
                {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.stock_quantity} {p.unit})</option>)}
              </select>
            </label>
            <div className={styles.grid}>
              <label>Quantity
                <input required min="0.001" step="0.001" type="number" value={batchForm.quantity} onChange={(e) => setBatchForm({ ...batchForm, quantity: e.target.value })} />
              </label>
              <label>Reference number
                <input placeholder="Auto if blank" value={batchForm.batchNumber} onChange={(e) => setBatchForm({ ...batchForm, batchNumber: e.target.value })} />
              </label>
            </div>
            <div className={styles.grid}>
              <label>Expiry date
                <input type="date" value={batchForm.expiryDate} onChange={(e) => setBatchForm({ ...batchForm, expiryDate: e.target.value })} />
              </label>
              <label>Cost price (optional)
                <input min="0" step="0.01" type="number" placeholder="Keep current" value={batchForm.purchasePrice} onChange={(e) => setBatchForm({ ...batchForm, purchasePrice: e.target.value })} />
              </label>
            </div>
            <label>Note
              <input placeholder="Supplier / invoice ref" value={batchForm.note} onChange={(e) => setBatchForm({ ...batchForm, note: e.target.value })} />
            </label>
            <button type="submit" className="green" disabled={busy || !products.length}>
              {busy ? 'Receiving…' : 'Receive batch'}
            </button>
          </form>
        </aside>
      </div>

      <div className={styles.grid}>
        <section className={styles.card}>
          <p className="eyebrow">PRODUCT EXPIRY</p>
          <h3 style={{ margin: '6px 0 12px' }}>Earliest expiry is sold first</h3>
          {batches.length ? batches.map((b) => {
            const expired = Boolean(b.expiry_date && b.expiry_date <= todayStr);
            const expiring = Boolean(b.expiry_date && b.expiry_date > todayStr && b.expiry_date <= inThirtyDays);
            return (
              <div className={styles.row} key={b.id} style={{ gridTemplateColumns: '1.5fr 1fr 1fr 1fr' }}>
                <span><b>{b.product_name}</b><small>Stock reference: {b.batch_number}</small></span>
                <span>Rem: <b>{b.remaining_quantity}</b> / {b.quantity}</span>
                <span>{b.expiry_date ? <small className={expired ? styles.expired : expiring ? styles.expiring : styles.expiryOk}>{expired ? 'Expired' : expiring ? 'Expiring' : 'Expiry'} · {b.expiry_date}</small> : <small className={styles.noExpiry}>No expiry</small>}</span>
                <span>Rs. {b.purchase_price.toLocaleString()}</span>
              </div>
            );
          }) : <p className={styles.empty}>No expiry dates recorded yet. Add stock with an expiry date to receive alerts.</p>}
        </section>

        <section className={styles.card}>
          <p className="eyebrow">STOCK AUDIT LOG</p>
          <h3 style={{ margin: '6px 0 12px' }}>Recent stock movements</h3>
          {movements.length ? movements.slice(0, 20).map((m) => (
            <div className={styles.row} key={m.id} style={{ gridTemplateColumns: '1.5fr .7fr .9fr 1fr' }}>
              <span><b>{m.product_name}</b><small>{m.note || m.reason}</small></span>
              <span className={m.quantity < 0 ? styles.low : ''}>{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</span>
              <span>{m.reason}</span>
              <span>{new Date(m.created_at).toLocaleDateString()}</span>
            </div>
          )) : <p className={styles.empty}>Stock movements will appear here.</p>}
        </section>
      </div>
    </div>
  );
}
