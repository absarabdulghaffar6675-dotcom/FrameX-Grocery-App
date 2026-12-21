'use client';
import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Sparkles } from 'lucide-react';
import { BarcodeScannerModal } from './barcode-scanner-modal';
import { BarcodeLabelModal } from './barcode-label-modal';
import { generateEan13Barcode } from '../lib/barcode';
import { daysFromNow, formatDualStock, localIsoDate, money, shortUnitLabel } from '../lib/format';
import { PRODUCT_UNITS, UNIT_CONVERSION_PRESETS, friendlyDbError, uploadProductImage } from '../lib/shop';
import { supabase } from '../lib/supabase/client';
import type { Category, Product, StockMovement } from '../lib/types';
import styles from '../app/products/products.module.css';

const blank = {
  name: '',
  brand: '',
  barcode: '',
  sale_price: '',
  wholesale_price: '',
  purchase_price: '',
  stock_quantity: '0',
  minimum_stock: '0',
  unit: 'piece',
  secondary_unit: '',
  unit_conversion: '12',
  secondary_sale_price: '',
  secondary_wholesale_price: '',
  stock_entry_unit: 'primary' as 'primary' | 'secondary',
  category_id: '',
  subcategory_id: '',
  image_url: '',
  expiry_date: '',
};

const units = PRODUCT_UNITS;

export function ProductsPanel({
  shopId,
  currency = 'PKR',
  products,
  categories,
  initialBarcode,
  onChange,
}: {
  shopId: string;
  currency?: string;
  products: Product[];
  categories: Category[];
  initialBarcode?: string;
  onChange: () => Promise<void> | void;
}) {
  const [form, setForm] = useState(() => ({ ...blank, barcode: initialBarcode ?? '' }));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [category, setCategory] = useState('');
  const [parentCategoryId, setParentCategoryId] = useState('');
  const [addingField, setAddingField] = useState<'brand' | 'category' | 'subcategory' | null>(null);
  const [inlineDraft, setInlineDraft] = useState('');
  const [customBrands, setCustomBrands] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [labelProducts, setLabelProducts] = useState<Product[] | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [restockId, setRestockId] = useState<string | null>(null);
  const [restockQty, setRestockQty] = useState('1');
  const [quickRestockUnit, setQuickRestockUnit] = useState<'primary' | 'secondary'>('primary');
  const editorRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (showEditor && typeof window !== 'undefined' && window.innerWidth <= 850) {
      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [showEditor, editingId]);

  useEffect(() => {
    if (initialBarcode && !editingId) {
      setForm((prev) => ({ ...prev, barcode: initialBarcode }));
    }
  }, [initialBarcode, editingId]);

  const mainCategories = useMemo(
    () => categories.filter((c) => !c.parent_id),
    [categories],
  );
  const categoryById = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories],
  );
  const subcategoriesForForm = useMemo(
    () => (form.category_id ? categories.filter((c) => c.parent_id === form.category_id) : []),
    [categories, form.category_id],
  );
  const brandSuggestions = useMemo(
    () => Array.from(new Set([
      ...products.map((p) => p.brand?.trim()).filter((b): b is string => Boolean(b)),
      ...customBrands,
      ...(form.brand.trim() ? [form.brand.trim()] : []),
    ])).sort(),
    [products, customBrands, form.brand],
  );

  const visible = useMemo(
    () => products.filter((product) =>
      `${product.name} ${product.brand ?? ''} ${product.barcode ?? ''} ${product.category_name ?? ''} ${product.parent_category_name ?? ''} ${product.subcategory_name ?? ''}`.toLowerCase().includes(query.toLowerCase()),
    ),
    [products, query],
  );
  const allVisibleSelected = visible.length > 0 && visible.every((p) => selectedIds.includes(p.id));
  const selectedProducts = useMemo(
    () => products.filter((p) => selectedIds.includes(p.id)),
    [products, selectedIds],
  );

  function toggleSelect(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleSelectAllVisible() {
    if (allVisibleSelected) {
      const visSet = new Set(visible.map((p) => p.id));
      setSelectedIds((prev) => prev.filter((id) => !visSet.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...visible.map((p) => p.id)])));
    }
  }
  const today = localIsoDate();
  const soon = localIsoDate(daysFromNow(30));

  function startEdit(product: Product) {
    const matchedCat = product.category_id ? categoryById.get(product.category_id) : undefined;
    const parentId = matchedCat?.parent_id ? matchedCat.parent_id : (product.category_id ?? '');
    const subId = matchedCat?.parent_id ? matchedCat.id : '';
    setShowEditor(true);
    setEditingId(product.id);
    setImageFile(null);
    setForm({
      name: product.name,
      brand: product.brand ?? '',
      barcode: product.barcode ?? '',
      sale_price: String(product.sale_price),
      wholesale_price: product.wholesale_price > 0 ? String(product.wholesale_price) : '',
      purchase_price: String(product.purchase_price),
      stock_quantity: String(product.stock_quantity),
      minimum_stock: String(product.minimum_stock),
      unit: product.unit,
      secondary_unit: product.secondary_unit ?? '',
      unit_conversion: product.unit_conversion && product.unit_conversion > 1 ? String(product.unit_conversion) : '12',
      secondary_sale_price: product.secondary_sale_price != null && product.secondary_sale_price > 0 ? String(product.secondary_sale_price) : '',
      secondary_wholesale_price: product.secondary_wholesale_price != null && product.secondary_wholesale_price > 0 ? String(product.secondary_wholesale_price) : '',
      stock_entry_unit: 'primary',
      category_id: parentId,
      subcategory_id: subId,
      image_url: product.image_url ?? '',
      expiry_date: product.expiry_date ?? '',
    });
    setMessage('');
  }

  function resetForm() {
    setEditingId(null);
    setImageFile(null);
    setAddingField(null);
    setInlineDraft('');
    setForm(blank);
    setShowEditor(false);
  }

  async function saveInlineClassification() {
    const val = inlineDraft.trim();
    if (!val) return;
    if (addingField === 'brand') {
      setCustomBrands((prev) => Array.from(new Set([...prev, val])));
      setForm((prev) => ({ ...prev, brand: val }));
      setAddingField(null);
      setInlineDraft('');
      return;
    }
    if (!supabase || !shopId) return;
    if (addingField === 'category') {
      const existing = mainCategories.find((c) => c.name.toLowerCase() === val.toLowerCase());
      if (existing) {
        setForm((prev) => ({ ...prev, category_id: existing.id, subcategory_id: '' }));
        setAddingField(null);
        setInlineDraft('');
        return;
      }
      setBusy(true);
      const { data, error } = await supabase
        .from('categories')
        .insert({ shop_id: shopId, name: val, parent_id: null })
        .select('id')
        .single();
      setBusy(false);
      if (error) { setMessage(friendlyDbError(error.message)); return; }
      setForm((prev) => ({ ...prev, category_id: data.id, subcategory_id: '' }));
      setAddingField(null);
      setInlineDraft('');
      await onChange();
      return;
    }
    if (addingField === 'subcategory' && form.category_id) {
      const existing = subcategoriesForForm.find((c) => c.name.toLowerCase() === val.toLowerCase());
      if (existing) {
        setForm((prev) => ({ ...prev, subcategory_id: existing.id }));
        setAddingField(null);
        setInlineDraft('');
        return;
      }
      setBusy(true);
      const { data, error } = await supabase
        .from('categories')
        .insert({ shop_id: shopId, name: val, parent_id: form.category_id })
        .select('id')
        .single();
      setBusy(false);
      if (error) { setMessage(friendlyDbError(error.message)); return; }
      setForm((prev) => ({ ...prev, subcategory_id: data.id }));
      setAddingField(null);
      setInlineDraft('');
      await onChange();
    }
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
      const uploaded = await uploadProductImage(shopId, imageFile);
      if (uploaded.error) {
        setBusy(false);
        setMessage(uploaded.error);
        return;
      }
      imageUrl = uploaded.url ?? null;
    }

    const trimmedBarcode = form.barcode.trim();
    const resolvedBarcode = trimmedBarcode
      || (!editingId ? generateEan13Barcode(products.map((p) => p.barcode)) : null);

    const hasSecondary = Boolean(form.secondary_unit && form.secondary_unit !== form.unit);
    const conversion = hasSecondary ? Number(form.unit_conversion || 0) : 1;
    if (hasSecondary && (!Number.isFinite(conversion) || conversion <= 1)) {
      setBusy(false);
      setMessage(`Enter a conversion rate greater than 1 (e.g. 1 ${form.unit} = 12 ${form.secondary_unit}).`);
      return;
    }

    const rawOpeningStock = Number(form.stock_quantity || 0);
    const resolvedOpeningStock = !editingId && hasSecondary && form.stock_entry_unit === 'secondary'
      ? Number((rawOpeningStock / conversion).toFixed(6))
      : rawOpeningStock;

    const basePayload = {
      shop_id: shopId,
      category_id: form.subcategory_id || form.category_id || null,
      name: form.name.trim(),
      brand: form.brand.trim() || null,
      barcode: resolvedBarcode,
      sale_price: Number(form.sale_price),
      wholesale_price: Number(form.wholesale_price || 0),
      purchase_price: Number(form.purchase_price || 0),
      minimum_stock: Number(form.minimum_stock),
      unit: form.unit,
      image_url: imageUrl,
      expiry_date: form.expiry_date || null,
      ...(editingId ? {} : { stock_quantity: resolvedOpeningStock }),
    };

    const dualPayload = {
      ...basePayload,
      secondary_unit: hasSecondary ? form.secondary_unit : null,
      unit_conversion: hasSecondary ? conversion : 1,
      secondary_sale_price: hasSecondary && form.secondary_sale_price.trim()
        ? Number(form.secondary_sale_price)
        : null,
    };

    const fullPayload = {
      ...dualPayload,
      secondary_wholesale_price: hasSecondary && form.secondary_wholesale_price.trim()
        ? Number(form.secondary_wholesale_price)
        : null,
    };

    let { error } = editingId
      ? await supabase.from('products').update(fullPayload).eq('id', editingId)
      : await supabase.from('products').insert(fullPayload);

    if (error && error.message.toLowerCase().includes('secondary_wholesale_price')) {
      if (hasSecondary && form.secondary_wholesale_price.trim()) {
        setBusy(false);
        setMessage('Run supabase/migrations/018_secondary_wholesale.sql in Supabase SQL Editor first to save secondary wholesale prices.');
        return;
      }
      const pre018 = editingId
        ? await supabase.from('products').update(dualPayload).eq('id', editingId)
        : await supabase.from('products').insert(dualPayload);
      error = pre018.error;
    }

    if (error && error.message.toLowerCase().includes('secondary_unit')) {
      if (hasSecondary) {
        setBusy(false);
        setMessage('Run supabase/migrations/017_dual_units.sql in Supabase SQL Editor first to save secondary units.');
        return;
      }
      const legacy = editingId
        ? await supabase.from('products').update(basePayload).eq('id', editingId)
        : await supabase.from('products').insert(basePayload);
      error = legacy.error;
    }

    setBusy(false);
    if (error) {
      setMessage(friendlyDbError(error.message));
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
    if (!supabase || !category.trim() || busy) return;
    setBusy(true);
    const { error } = await supabase.from('categories').insert({
      shop_id: shopId,
      name: category.trim(),
      parent_id: parentCategoryId || null,
    });
    setBusy(false);
    if (error) {
      setMessage(friendlyDbError(error.message));
      return;
    }
    setCategory('');
    await onChange();
  }

  async function removeCategory(id: string) {
    if (!supabase || busy || !confirm('Delete this category? Products stay in the catalogue, uncategorised.')) return;
    setBusy(true);
    const { error } = await supabase.from('categories').delete().eq('id', id);
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    await onChange();
  }

  async function removeProduct(id: string) {
    if (!supabase || busy || !confirm('Delete this product from the catalogue?')) return;
    setBusy(true);
    const { error } = await supabase.from('products').delete().eq('id', id);
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    if (editingId === id) resetForm();
    await onChange();
  }

  async function restock() {
    if (!supabase || !restockId || busy) return;
    const rawQty = Number(restockQty);
    if (!Number.isFinite(rawQty) || rawQty === 0) {
      setMessage('Enter a non-zero restock quantity.');
      return;
    }
    const targetProduct = products.find((p) => p.id === restockId);
    const useSec = quickRestockUnit === 'secondary' && targetProduct?.secondary_unit && (targetProduct.unit_conversion ?? 1) > 1;
    const quantity = useSec ? Number((rawQty / Number(targetProduct!.unit_conversion)).toFixed(6)) : rawQty;
    setBusy(true);
    const { error } = await supabase.rpc('adjust_stock', {
      p_product_id: restockId,
      p_quantity: quantity,
      p_reason: quantity < 0 ? 'adjustment' : 'restock',
      p_note: quantity < 0 ? 'Manual stock adjustment' : 'Manual restock',
    });
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    setRestockId(null);
    setRestockQty('1');
    setQuickRestockUnit('primary');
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
        {visible.length > 0 && (
          <div className={styles.bulkBar}>
            <label className={styles.selectAll}>
              <input type="checkbox" checked={allVisibleSelected} onChange={toggleSelectAllVisible} />
              <span>Select all ({visible.length})</span>
            </label>
            {selectedProducts.length > 0 && (
              <div className={styles.bulkActions}>
                <button type="button" className={styles.btnStock} onClick={() => setLabelProducts(selectedProducts)}>
                  Print {selectedProducts.length} label{selectedProducts.length === 1 ? '' : 's'}
                </button>
                <button type="button" className={styles.btnLabel} onClick={() => setSelectedIds([])}>Clear</button>
              </div>
            )}
          </div>
        )}
        <div className={styles.tableHeader}>
          <b>Product</b><b>Category</b><b>Price</b><b>Stock & expiry</b><b />
        </div>
        <div className={styles.listScroll}>
        {visible.length ? visible.map((product) => (
          <div className={styles.row} key={product.id}>
            <span className={styles.prodMain}>
              <input
                type="checkbox"
                className={styles.rowCheck}
                aria-label={`Select ${product.name}`}
                checked={selectedIds.includes(product.id)}
                onChange={() => toggleSelect(product.id)}
              />
              {product.image_url
                ? <img src={product.image_url} alt={product.name} className={styles.thumb} />
                : <span className={styles.avatar}>{product.name.slice(0, 1).toUpperCase()}</span>}
              <span className={styles.prodText}>
                <b>{product.name}</b>
                <small>{product.brand ? `${product.brand} · ` : ''}{product.category_name || 'Uncategorised'} · {product.barcode || 'No barcode'} · {product.unit}</small>
              </span>
            </span>
            <span className={styles.catCol}>{product.category_name || 'Uncategorised'}</span>
            <div className={styles.priceStack}>
              <span className={styles.priceBadge}>{money(product.sale_price, currency)}/{shortUnitLabel(product.unit)}</span>
              {product.secondary_unit && (product.unit_conversion ?? 1) > 1 && (
                <span className={styles.unitBadge}>
                  1 {shortUnitLabel(product.unit)} = {product.unit_conversion} {shortUnitLabel(product.secondary_unit)}
                  {product.secondary_sale_price ? ` · ${money(product.secondary_sale_price, currency)}/${shortUnitLabel(product.secondary_unit)}` : ''}
                </span>
              )}
              {(product.wholesale_price > 0 || (product.secondary_wholesale_price ?? 0) > 0) && (
                <span className={styles.wsBadge}>
                  {product.wholesale_price > 0 ? `WS: ${money(product.wholesale_price, currency)}` : ''}
                  {product.wholesale_price > 0 && (product.secondary_wholesale_price ?? 0) > 0 ? ' · ' : ''}
                  {product.secondary_unit && (product.secondary_wholesale_price ?? 0) > 0
                    ? `WS ${shortUnitLabel(product.secondary_unit)}: ${money(Number(product.secondary_wholesale_price), currency)}`
                    : ''}
                </span>
              )}
            </div>
            <span className={`${styles.stockMeta} ${product.stock_quantity <= product.minimum_stock ? styles.low : ''}`}>
              <b>
                {product.stock_quantity > 0.00005
                  ? `${formatDualStock(product.stock_quantity, product.unit, product.secondary_unit, product.unit_conversion)} left`
                  : 'Sold out'}
              </b>
              {(() => { if (!product.expiry_date) return <small className={styles.noExpiry}>No expiry</small>; const expired = product.expiry_date < today; const expiring = product.expiry_date <= soon; return <small className={expired ? styles.expired : expiring ? styles.expiring : styles.expiryOk}>{expired ? 'Expired' : expiring ? 'Expiring' : 'Exp'}: {product.expiry_date}</small>; })()}
            </span>
            <span className={styles.actions}>
              <button type="button" className={styles.btnEdit} onClick={() => startEdit(product)}>Edit</button>
              <button type="button" className={styles.btnStock} onClick={() => { setRestockId(product.id); setRestockQty('1'); setQuickRestockUnit('primary'); }}>Stock</button>
              <button type="button" className={styles.btnLabel} onClick={() => setLabelProducts([product])}>Label</button>
              <button type="button" className={styles.btnDelete} disabled={busy} onClick={() => removeProduct(product.id)}>Delete</button>
            </span>
          </div>
        )) : <p className={styles.empty}>No products yet. Add your first product using the form.</p>}
        </div>
        {restockId && (() => {
          const restockProduct = products.find((p) => p.id === restockId);
          const hasDualRestock = Boolean(restockProduct?.secondary_unit && (restockProduct.unit_conversion ?? 1) > 1);
          return (
            <div className={styles.restock}>
              <label>Add or remove stock{restockProduct ? ` (${restockProduct.name})` : ''}
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="number" step="0.001" value={restockQty} onChange={(event) => setRestockQty(event.target.value)} />
                  {hasDualRestock && (
                    <select
                      aria-label="Restock unit"
                      value={quickRestockUnit}
                      onChange={(e) => setQuickRestockUnit(e.target.value as 'primary' | 'secondary')}
                    >
                      <option value="primary">{restockProduct!.unit}</option>
                      <option value="secondary">{restockProduct!.secondary_unit}</option>
                    </select>
                  )}
                </div>
              </label>
              <button className="green" type="button" disabled={busy} onClick={restock}>{busy ? 'Applying…' : 'Apply'}</button>
              <button className={styles.btnInlineCancel} type="button" onClick={() => setRestockId(null)}>Cancel</button>
            </div>
          );
        })()}
      </section>
      {showEditor && <aside ref={editorRef} className={styles.card}>
        <div className={styles.editorHead}>
          <div>
            <p className="eyebrow">{editingId ? 'EDIT PRODUCT' : 'ADD PRODUCT'}</p>
            <h2>{editingId ? 'Update catalogue item' : 'Add to inventory'}</h2>
          </div>
          <button type="button" className={styles.btnClose} onClick={resetForm}>Close</button>
        </div>
        <form className={styles.form} onSubmit={saveProduct}>
          <label>Product name<input required placeholder="e.g. Rafhan Custard Mango 300g" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>

          <div className={styles.classBox}>
            <div className={styles.classStep}>
              <div className={styles.classHead}>
                <span className={styles.classLabel}><span className={styles.stepBadge}>1</span> Brand <small style={{ fontWeight: 400, color: '#7c899c' }}>(or Loose)</small></span>
                <button type="button" className={styles.btnInlineAdd} onClick={() => { setAddingField('brand'); setInlineDraft(''); }}>+ Add brand</button>
              </div>
              <select
                aria-label="Brand"
                value={form.brand}
                onChange={(event) => setForm({ ...form, brand: event.target.value })}
              >
                <option value="">No Brand / Loose Item</option>
                {brandSuggestions.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              {addingField === 'brand' && (
                <div className={styles.inlineAddRow}>
                  <input
                    autoFocus
                    placeholder="New brand (e.g. Rafhan)"
                    value={inlineDraft}
                    onChange={(e) => setInlineDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveInlineClassification(); } }}
                  />
                  <button type="button" className={styles.btnInlineSave} onClick={saveInlineClassification}>Save</button>
                  <button type="button" className={styles.btnInlineCancel} onClick={() => setAddingField(null)}>Cancel</button>
                </div>
              )}
            </div>

            <div className={styles.classStep}>
              <div className={styles.classHead}>
                <span className={styles.classLabel}><span className={styles.stepBadge}>2</span> Category</span>
                <button type="button" className={styles.btnInlineAdd} onClick={() => { setAddingField('category'); setInlineDraft(''); }}>+ Add category</button>
              </div>
              <select
                aria-label="Category"
                value={form.category_id}
                onChange={(event) => setForm({ ...form, category_id: event.target.value, subcategory_id: '' })}
              >
                <option value="">Uncategorised</option>
                {mainCategories.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
              </select>
              {addingField === 'category' && (
                <div className={styles.inlineAddRow}>
                  <input
                    autoFocus
                    placeholder="New category (e.g. Custard, Daal)"
                    value={inlineDraft}
                    onChange={(e) => setInlineDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveInlineClassification(); } }}
                  />
                  <button type="button" className={styles.btnInlineSave} onClick={saveInlineClassification}>Save</button>
                  <button type="button" className={styles.btnInlineCancel} onClick={() => setAddingField(null)}>Cancel</button>
                </div>
              )}
            </div>

            {form.category_id && (
              <div className={styles.classStep}>
                <div className={styles.classHead}>
                  <span className={styles.classLabel}><span className={`${styles.stepBadge} ${styles.stepBadgeOpt}`}>3</span> Subcategory <small style={{ fontWeight: 400, color: '#7c899c' }}>(optional)</small></span>
                  <button type="button" className={styles.btnInlineAdd} onClick={() => { setAddingField('subcategory'); setInlineDraft(''); }}>+ Add sub</button>
                </div>
                <select
                  aria-label="Subcategory"
                  value={form.subcategory_id}
                  onChange={(event) => setForm({ ...form, subcategory_id: event.target.value })}
                >
                  <option value="">None (main category only)</option>
                  {subcategoriesForForm.map((sub) => <option value={sub.id} key={sub.id}>{sub.name}</option>)}
                </select>
                {addingField === 'subcategory' && (
                  <div className={styles.inlineAddRow}>
                    <input
                      autoFocus
                      placeholder="New subcategory (e.g. Daal Chana)"
                      value={inlineDraft}
                      onChange={(e) => setInlineDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveInlineClassification(); } }}
                    />
                    <button type="button" className={styles.btnInlineSave} onClick={saveInlineClassification}>Save</button>
                    <button type="button" className={styles.btnInlineCancel} onClick={() => setAddingField(null)}>Cancel</button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className={styles.grid}>
            <label>Sale price ({form.unit})<input required min="0" step="0.01" type="number" value={form.sale_price} onChange={(event) => setForm({ ...form, sale_price: event.target.value })} /></label>
            <label>Wholesale rate ({form.unit})<input min="0" step="0.01" type="number" placeholder="Optional" value={form.wholesale_price} onChange={(event) => setForm({ ...form, wholesale_price: event.target.value })} /></label>
          </div>
          <label>Purchase price ({form.unit})<input min="0" step="0.01" type="number" value={form.purchase_price} onChange={(event) => setForm({ ...form, purchase_price: event.target.value })} /></label>

          <div className={styles.convBox}>
            <div className={styles.grid}>
              <label>Primary Unit
                <select
                  value={form.unit}
                  onChange={(event) => {
                    const nextUnit = event.target.value;
                    const nextSub = form.secondary_unit === nextUnit ? '' : form.secondary_unit;
                    const autoMetric = (nextUnit === 'kg' && nextSub === 'gram') || (nextUnit === 'liter' && nextSub === 'milliliter');
                    setForm({
                      ...form,
                      unit: nextUnit,
                      secondary_unit: nextSub,
                      unit_conversion: autoMetric ? '1000' : form.unit_conversion,
                      stock_entry_unit: 'primary',
                    });
                  }}
                >
                  {units.map((unit) => <option key={unit}>{unit}</option>)}
                </select>
              </label>
              <label>Secondary Unit <small style={{ fontWeight: 400, color: '#7c899c' }}>(optional)</small>
                <select
                  value={form.secondary_unit}
                  onChange={(event) => {
                    const nextSub = event.target.value;
                    const autoMetric = (form.unit === 'kg' && nextSub === 'gram') || (form.unit === 'liter' && nextSub === 'milliliter');
                    setForm({
                      ...form,
                      secondary_unit: nextSub,
                      unit_conversion: autoMetric ? '1000' : (form.unit_conversion === '1000' || !form.unit_conversion ? '12' : form.unit_conversion),
                      stock_entry_unit: nextSub ? form.stock_entry_unit : 'primary',
                    });
                  }}
                >
                  <option value="">None (Single unit)</option>
                  {units.filter((u) => u !== form.unit).map((unit) => <option key={unit}>{unit}</option>)}
                </select>
              </label>
            </div>

            {form.secondary_unit && (
              <>
                <div className={styles.convFormula}>
                  <span>1 {form.unit.toUpperCase()} =</span>
                  <input
                    type="number"
                    min="1.0001"
                    step="any"
                    aria-label="Unit conversion rate"
                    value={form.unit_conversion}
                    onChange={(event) => setForm({ ...form, unit_conversion: event.target.value })}
                  />
                  <span>{form.secondary_unit.toUpperCase()}</span>
                </div>
                <div className={styles.convPresets}>
                  {UNIT_CONVERSION_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`${styles.convPreset} ${Number(form.unit_conversion) === preset ? styles.convPresetActive : ''}`}
                      onClick={() => setForm({ ...form, unit_conversion: String(preset) })}
                    >
                      1 = {preset}
                    </button>
                  ))}
                </div>
                <div className={styles.grid}>
                  <label>
                    <span>Secondary sale price (per {form.secondary_unit}, optional)</span>
                    <input
                      min="0"
                      step="0.01"
                      type="number"
                      placeholder={
                        Number(form.sale_price) > 0 && Number(form.unit_conversion) > 1
                          ? `Auto: Rs. ${(Number(form.sale_price) / Number(form.unit_conversion)).toFixed(2)}`
                          : `Optional price per ${form.secondary_unit}`
                      }
                      value={form.secondary_sale_price}
                      onChange={(event) => setForm({ ...form, secondary_sale_price: event.target.value })}
                    />
                  </label>
                  <label>
                    <span>Secondary wholesale rate (per {form.secondary_unit}, optional)</span>
                    <input
                      min="0"
                      step="0.01"
                      type="number"
                      placeholder={
                        Number(form.wholesale_price) > 0 && Number(form.unit_conversion) > 1
                          ? `Auto: Rs. ${(Number(form.wholesale_price) / Number(form.unit_conversion)).toFixed(2)}`
                          : `Optional WS per ${form.secondary_unit}`
                      }
                      value={form.secondary_wholesale_price}
                      onChange={(event) => setForm({ ...form, secondary_wholesale_price: event.target.value })}
                    />
                  </label>
                </div>
              </>
            )}
          </div>

          <label>Expiry date <small style={{ fontWeight: 400, color: '#7c899c' }}>(optional)</small><input type="date" value={form.expiry_date} onChange={(event) => setForm({ ...form, expiry_date: event.target.value })} /></label>
          <div className={styles.grid}>
            <label>{editingId ? `Current stock (${form.unit})` : 'Opening stock'}
              {!editingId && form.secondary_unit ? (
                <div className={styles.stockInputWrap}>
                  <input min="0" step="0.001" type="number" value={form.stock_quantity} onChange={(event) => setForm({ ...form, stock_quantity: event.target.value })} />
                  <select
                    aria-label="Opening stock unit"
                    value={form.stock_entry_unit}
                    onChange={(event) => setForm({ ...form, stock_entry_unit: event.target.value as 'primary' | 'secondary' })}
                  >
                    <option value="primary">{form.unit}</option>
                    <option value="secondary">{form.secondary_unit}</option>
                  </select>
                </div>
              ) : (
                <input min="0" step="0.001" type="number" disabled={Boolean(editingId)} value={form.stock_quantity} onChange={(event) => setForm({ ...form, stock_quantity: event.target.value })} />
              )}
            </label>
            <label>Minimum stock ({form.unit})<input min="0" step="0.001" type="number" value={form.minimum_stock} onChange={(event) => setForm({ ...form, minimum_stock: event.target.value })} /></label>
          </div>
          <label>
            <span>Barcode <small style={{ fontWeight: 400, color: '#7c899c' }}>(auto-generated if blank)</small></span>
            <div className={styles.barcodeRow}>
              <input
                className={styles.barcodeInput}
                value={form.barcode}
                onChange={(event) => setForm({ ...form, barcode: event.target.value })}
                placeholder="Scan or leave blank to auto-generate"
              />
              <button
                type="button"
                onClick={fillGeneratedBarcode}
                title="Generate EAN-13 barcode"
                className={`${styles.barcodeAction} ${styles.barcodeAuto}`}
              >
                <Sparkles size={13} /> Auto
              </button>
              <button
                type="button"
                onClick={() => setScanOpen(true)}
                title="Scan barcode with camera"
                className={`${styles.barcodeAction} ${styles.barcodeScan}`}
              >
                <Camera size={13} /> Scan
              </button>
            </div>
          </label>
          <label>Product photo (optional)
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e: ChangeEvent<HTMLInputElement>) => setImageFile(e.target.files?.[0] ?? null)} />
          </label>
          <div className={styles.formActions}>
            <button disabled={busy} className={`green ${styles.btnSubmit}`}>{busy ? 'Saving…' : editingId ? 'Save changes' : 'Add product'}</button>
            <button type="button" className={styles.btnCancel} onClick={resetForm}>{editingId ? 'Cancel edit' : 'Cancel'}</button>
          </div>
        </form>
        <hr />
        <div className={styles.form}>
          <label>Manage categories<input value={category} onChange={(event) => setCategory(event.target.value)} placeholder="e.g. Daal or Daal Chana" /></label>
          <label>
            <span>Under parent category <small style={{ fontWeight: 400, color: '#7c899c' }}>(leave empty for main)</small></span>
            <select value={parentCategoryId} onChange={(event) => setParentCategoryId(event.target.value)}>
              <option value="">Main category (top level)</option>
              {mainCategories.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select>
          </label>
          <button type="button" className={styles.btnSecondary} onClick={addCategory}>{parentCategoryId ? '+ Add subcategory' : '+ Add category'}</button>
          <div className={styles.chips}>
            {categories.map((item) => {
              const parent = item.parent_id ? categoryById.get(item.parent_id) : undefined;
              return (
                <span key={item.id}>
                  {parent ? `${parent.name} › ${item.name}` : item.name}
                  <button type="button" onClick={() => removeCategory(item.id)}>×</button>
                </span>
              );
            })}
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
      {labelProducts && <BarcodeLabelModal products={labelProducts} currency={currency} onClose={() => setLabelProducts(null)} />}
    </div>
  );
}

export function InventoryPanel({
  products,
  movements,
  currency = 'PKR',
  onRestock,
}: {
  products: Product[];
  movements: StockMovement[];
  currency?: string;
  onRestock: (id: string, qty: number) => Promise<void>;
}) {
  const [qty, setQty] = useState<Record<string, string>>({});
  const [restockUnit, setRestockUnit] = useState<Record<string, 'primary' | 'secondary'>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const low = products.filter((product) => product.stock_quantity <= product.minimum_stock);
  const todayStr = localIsoDate();
  const inThirtyDays = localIsoDate(daysFromNow(30));
  const soldByProduct = movements.reduce<Record<string, number>>((total, movement) => {
    if (movement.reason === 'sale' && movement.quantity < 0) {
      total[movement.product_id] = (total[movement.product_id] || 0) + Math.abs(movement.quantity);
    } else if (movement.reason === 'return' && movement.quantity > 0) {
      total[movement.product_id] = Math.max(0, (total[movement.product_id] || 0) - movement.quantity);
    }
    return total;
  }, {});
  const visible = useMemo(
    () => products.filter((product) =>
      `${product.name} ${product.brand ?? ''} ${product.barcode ?? ''} ${product.category_name ?? ''}`.toLowerCase().includes(query.toLowerCase()),
    ),
    [products, query],
  );
  return (
    <div className={styles.inventoryWrap}>
      <div>
        <section className={styles.card}>
          <div className={styles.toolbar}>
            <div><p className="eyebrow">LIVE INVENTORY</p><p className={styles.note}>{low.length} product{low.length === 1 ? '' : 's'} at or below minimum stock.</p></div>
            <input className={styles.search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search inventory by name, barcode or category…" />
          </div>
          <div className={`${styles.tableHeader} ${styles.inventoryHeader}`}>
            <b>Product</b><b>Stock & sold</b><b>Expiry</b><b>Adjust stock</b>
          </div>
          <div className={styles.listScroll}>
          {visible.map((product) => (
            <div className={`${styles.row} ${styles.inventoryRow}`} key={product.id}>
              <span className={styles.prodMain}>
                {product.image_url
                  ? <img src={product.image_url} alt={product.name} className={styles.thumb} />
                  : <span className={styles.avatar}>{product.name.slice(0, 1).toUpperCase()}</span>}
                <span className={styles.prodText}>
                  <b>{product.name}</b>
                  <small>{product.brand ? `${product.brand} · ` : ''}{product.category_name || 'Uncategorised'} · {product.unit} · {money(product.sale_price, currency)}</small>
                </span>
              </span>
              <span className={`${styles.stockMeta} ${product.stock_quantity <= product.minimum_stock ? styles.low : ''}`}>
                <b>
                  {product.stock_quantity > 0.00005
                    ? `${formatDualStock(product.stock_quantity, product.unit, product.secondary_unit, product.unit_conversion)} left`
                    : 'Sold out'}
                </b>
                <small className={styles.soldPill}>
                  Sold: {(soldByProduct[product.id] || 0) > 0.00005
                    ? formatDualStock(soldByProduct[product.id], product.unit, product.secondary_unit, product.unit_conversion)
                    : `0 ${product.unit}`}
                </small>
                {product.minimum_stock > 0 && <small className={styles.noExpiry}>Min {product.minimum_stock}</small>}
              </span>
              <span className={styles.expiryCol}>{(() => { if (!product.expiry_date) return <small className={styles.noExpiry}>No expiry</small>; const expired = product.expiry_date < todayStr; const expiring = product.expiry_date <= inThirtyDays; return <small className={expired ? styles.expired : expiring ? styles.expiring : styles.expiryOk}>{expired ? 'Expired' : expiring ? 'Expiring' : 'Good'} · {product.expiry_date}</small>; })()}</span>
              <span className={styles.adjustControl}>
                <input
                  className={styles.qty}
                  type="number"
                  step="0.001"
                  value={qty[product.id] ?? '1'}
                  onChange={(event) => setQty({ ...qty, [product.id]: event.target.value })}
                />
                {product.secondary_unit && (product.unit_conversion ?? 1) > 1 && (
                  <select
                    aria-label={`Restock unit for ${product.name}`}
                    className={styles.qty}
                    style={{ width: 'auto', minWidth: 74 }}
                    value={restockUnit[product.id] ?? 'primary'}
                    onChange={(event) => setRestockUnit({ ...restockUnit, [product.id]: event.target.value as 'primary' | 'secondary' })}
                  >
                    <option value="primary">{product.unit}</option>
                    <option value="secondary">{product.secondary_unit}</option>
                  </select>
                )}
                <button
                  type="button"
                  disabled={busyId === product.id}
                  onClick={async () => {
                    const raw = Number(qty[product.id] ?? '1');
                    const useSec = restockUnit[product.id] === 'secondary' && product.secondary_unit && (product.unit_conversion ?? 1) > 1;
                    const delta = useSec ? Number((raw / Number(product.unit_conversion)).toFixed(6)) : raw;
                    setBusyId(product.id);
                    try {
                      await onRestock(product.id, delta);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  {busyId === product.id ? 'Saving…' : '+ Restock'}
                </button>
              </span>
            </div>
          ))}
          {!visible.length && <p className={styles.empty}>No matching inventory items.</p>}
          </div>
        </section>
      </div>
    </div>
  );
}
