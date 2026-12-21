'use client';
import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CreditCard, Minus, PauseCircle, PlayCircle, Plus, Search, Sparkles, Trash2, UserRound, X } from 'lucide-react';
import { InlineBarcodeScanner, type InlineScanOutcome } from './inline-barcode-scanner';
import { generateEan13Barcode } from '../lib/barcode';
import { playScanBeep, unlockScanAudio } from '../lib/barcode-reader';
import { checkDualUnitAutoPromote, countBillLineItems, formatDualStock, isMetricUnitPair, localIsoDate, money, productTone, shortUnitLabel } from '../lib/format';
import { computeCartTotals, computeCashChange, type DiscountType } from '../lib/pos-math';
import { enqueueOfflineSale, getNextOfflineReceiptNumber, rememberSaleCustomer } from '../lib/offline-queue';
import { PRODUCT_UNITS, UNIT_CONVERSION_PRESETS, friendlyDbError, loadSaleItems, toCartProduct, toReceiptItems, uploadProductImage } from '../lib/shop';
import { supabase } from '../lib/supabase/client';
import type { ReceiptPayload } from '../lib/printer';
import type { CartLine, Category, Customer, HeldBill, Product, Sale, ShopContext } from '../lib/types';

type QuickAddDraft = {
  name: string;
  brand: string;
  sale_price: string;
  wholesale_price: string;
  purchase_price: string;
  expiry_date: string;
  stock_quantity: string;
  minimum_stock: string;
  barcode: string;
  unit: string;
  secondary_unit: string;
  unit_conversion: string;
  secondary_sale_price: string;
  secondary_wholesale_price: string;
  stock_entry_unit: 'primary' | 'secondary';
  category_id: string;
  subcategory_id: string;
  new_category: string;
  new_subcategory: string;
};

const methods = ['Cash', 'Card', 'JazzCash', 'Credit'] as const;

export function PosPanel({
  shop,
  products,
  productCategories = [],
  customers,
  heldBills,
  cart,
  setCart,
  onSold,
  onHeldChanged,
  onCustomerAdded,
  onProductAdded,
  onBack,
  editingSale = null,
  onCancelEdit,
  onEdited,
  ready = true,
  online = true,
}: {
  shop: ShopContext | null;
  products: Product[];
  productCategories?: Category[];
  customers: Customer[];
  heldBills: HeldBill[];
  cart: CartLine[];
  setCart: React.Dispatch<React.SetStateAction<CartLine[]>>;
  onSold: (sale: Sale, receiptPayload: ReceiptPayload) => Promise<void> | void;
  onHeldChanged: () => Promise<void> | void;
  onCustomerAdded: () => Promise<void> | void;
  onProductAdded: () => Promise<void> | void;
  onBack?: () => void;
  editingSale?: Sale | null;
  onCancelEdit?: () => void;
  onEdited?: (sale: Sale, receiptPayload: ReceiptPayload) => Promise<void> | void;
  ready?: boolean;
  online?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState('');
  const [activeSubcategory, setActiveSubcategory] = useState('');
  const [activeBrand, setActiveBrand] = useState('');
  const [method, setMethod] = useState<(typeof methods)[number]>('Cash');
  const [discountType, setDiscountType] = useState<DiscountType>('flat');
  const [discountInput, setDiscountInput] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [partialCredit, setPartialCredit] = useState('');
  const [cashGivenInput, setCashGivenInput] = useState('');
  const [showHeld, setShowHeld] = useState(false);
  const [showCustomerBox, setShowCustomerBox] = useState(false);
  const [customerDraft, setCustomerDraft] = useState({ name: '', phone: '' });
  const [saveToKhata, setSaveToKhata] = useState(false);
  const [amountInputs, setAmountInputs] = useState<Record<string, string>>({});
  const [rateInputs, setRateInputs] = useState<Record<string, string>>({});
  const [quickAdd, setQuickAdd] = useState<QuickAddDraft | null>(null);
  const [quickImageFile, setQuickImageFile] = useState<File | null>(null);
  const [quickAddError, setQuickAddError] = useState('');
  const [quickAddingField, setQuickAddingField] = useState<'brand' | 'category' | 'subcategory' | null>(null);
  const [quickInlineDraft, setQuickInlineDraft] = useState('');
  const [customQuickBrands, setCustomQuickBrands] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const gunBuffer = useRef('');
  const gunLastKeyAt = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const currency = shop?.currency ?? 'PKR';

  const inStockProducts = useMemo(() => products.filter((product) => product.stock_quantity > 0), [products]);
  const brands = useMemo(
    () => Array.from(new Set(
      inStockProducts.map((p) => p.brand?.trim()).filter((b): b is string => Boolean(b)),
    )).sort(),
    [inStockProducts],
  );
  const hasUnbrandedInStock = useMemo(
    () => inStockProducts.some((p) => !p.brand?.trim()),
    [inStockProducts],
  );
  const categories = useMemo(() => {
    const pool = activeBrand
      ? inStockProducts.filter((p) => activeBrand === '__loose__' ? !p.brand?.trim() : (p.brand?.trim() ?? '') === activeBrand)
      : products;
    return Array.from(new Set(
      pool.map((product) => product.parent_category_name ?? product.category_name).filter((name): name is string => Boolean(name)),
    )).sort();
  }, [inStockProducts, products, activeBrand]);
  const subcategories = useMemo(() => {
    if (!activeCategory) return [];
    return Array.from(new Set(
      inStockProducts
        .filter((p) => {
          if (activeBrand) {
            const matchesBrand = activeBrand === '__loose__' ? !p.brand?.trim() : (p.brand?.trim() ?? '') === activeBrand;
            if (!matchesBrand) return false;
          }
          return (p.parent_category_name ?? p.category_name) === activeCategory && Boolean(p.subcategory_name);
        })
        .map((p) => p.subcategory_name as string),
    )).sort();
  }, [inStockProducts, activeCategory, activeBrand]);
  const mainCategories = useMemo(
    () => productCategories.filter((c) => !c.parent_id),
    [productCategories],
  );
  const quickSubcategories = useMemo(
    () => (quickAdd?.category_id ? productCategories.filter((c) => c.parent_id === quickAdd.category_id) : []),
    [productCategories, quickAdd?.category_id],
  );
  const brandSuggestions = useMemo(
    () => Array.from(new Set([
      ...products.map((p) => p.brand?.trim()).filter((b): b is string => Boolean(b)),
      ...customQuickBrands,
      ...(quickAdd?.brand.trim() ? [quickAdd.brand.trim()] : []),
    ])).sort(),
    [products, customQuickBrands, quickAdd?.brand],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle && !activeCategory && !activeBrand) return [];
    if (!needle) {
      return inStockProducts.filter((product) => {
        const mainCat = product.parent_category_name ?? product.category_name;
        if (activeBrand) {
          const matchesBrand = activeBrand === '__loose__' ? !product.brand?.trim() : (product.brand?.trim() ?? '') === activeBrand;
          if (!matchesBrand) return false;
        }
        if (activeCategory && mainCat !== activeCategory) return false;
        if (activeSubcategory && product.subcategory_name !== activeSubcategory) return false;
        return true;
      });
    }
    return inStockProducts.filter((product) =>
      `${product.name} ${product.brand ?? ''} ${product.barcode ?? ''} ${product.category_name ?? ''} ${product.parent_category_name ?? ''} ${product.subcategory_name ?? ''}`
        .toLowerCase()
        .includes(needle),
    );
  }, [inStockProducts, query, activeCategory, activeSubcategory, activeBrand]);

  const totals = useMemo(() => computeCartTotals(cart, {
    discountType,
    discountValue: Number(discountInput) || 0,
    taxEnabled: shop?.taxEnabled ?? false,
    taxRate: shop?.taxRate ?? 0,
  }), [cart, discountType, discountInput, shop]);
  const creditPreview = method === 'Credit'
    ? totals.total
    : (customerId && Number(partialCredit) > 0 ? Math.min(totals.total, Number(partialCredit)) : 0);
  const payableNow = Math.max(0, totals.total - creditPreview);
  const cashCalc = useMemo(
    () => computeCashChange(payableNow, Number(cashGivenInput) || 0),
    [payableNow, cashGivenInput],
  );
  const cartQuantityLabel = useMemo(() => cart.map((line) => `${line.qty} ${line.unit}`).join(', '), [cart]);

  function linePrimaryUnit(line: CartLine) {
    return line.primary_unit || line.unit;
  }

  function lineConversion(line: CartLine) {
    if (line.unit_conversion && line.unit_conversion > 1) return line.unit_conversion;
    const primary = linePrimaryUnit(line);
    if (primary === 'kg' || line.unit === 'gram') return 1000;
    if (primary === 'liter' || line.unit === 'milliliter') return 1000;
    return 1;
  }

  function lineSecondaryUnit(line: CartLine) {
    if (line.secondary_unit && lineConversion(line) > 1 && line.secondary_unit !== linePrimaryUnit(line)) {
      return line.secondary_unit;
    }
    const primary = linePrimaryUnit(line);
    if (primary === 'kg') return 'gram';
    if (primary === 'liter') return 'milliliter';
    return null;
  }

  function isOnSecondaryUnit(line: CartLine) {
    const sec = lineSecondaryUnit(line);
    return Boolean(sec && line.unit === sec);
  }

  function isMetricFractionUnit(line: CartLine) {
    const primary = linePrimaryUnit(line);
    return (primary === 'kg' && line.unit === 'gram') || (primary === 'liter' && line.unit === 'milliliter');
  }

  function rateInputScale(line: CartLine) {
    return isMetricFractionUnit(line) ? 1000 : 1;
  }

  function storedQuantity(line: CartLine) {
    if (isOnSecondaryUnit(line)) return Number((line.qty / lineConversion(line)).toFixed(6));
    return line.qty;
  }

  function baseRateValue(line: CartLine) {
    return Math.round(line.price * rateInputScale(line) * 100) / 100;
  }

  function expectedRateForUnit(line: CartLine, targetUnit: string, mode: 'retail' | 'wholesale') {
    const prim = linePrimaryUnit(line);
    const sec = lineSecondaryUnit(line);
    const conv = lineConversion(line);
    const isSecTarget = Boolean(sec && targetUnit === sec);
    const isMetricTarget = (prim === 'kg' && targetUnit === 'gram') || (prim === 'liter' && targetUnit === 'milliliter');
    const retailBase = line.retail_price ?? (isOnSecondaryUnit(line) ? Math.round(line.price * conv * 100) / 100 : baseRateValue(line));
    const primaryWs = Number(line.wholesale_price ?? 0) > 0
      ? Number(line.wholesale_price)
      : (line.secondary_wholesale_price != null && line.secondary_wholesale_price > 0 && conv > 1
        ? Math.round(line.secondary_wholesale_price * conv * 100) / 100
        : 0);

    if (mode === 'wholesale' && (primaryWs > 0 || Number(line.secondary_wholesale_price ?? 0) > 0)) {
      if (isSecTarget && !isMetricTarget) {
        return line.secondary_wholesale_price != null && line.secondary_wholesale_price > 0
          ? line.secondary_wholesale_price
          : Math.round((primaryWs / conv) * 100) / 100;
      }
      return primaryWs;
    }
    if (isSecTarget && !isMetricTarget) {
      return line.secondary_sale_price != null && line.secondary_sale_price > 0
        ? line.secondary_sale_price
        : Math.round((retailBase / conv) * 100) / 100;
    }
    return retailBase;
  }

  function expectedUnitRate(line: CartLine, mode: 'retail' | 'wholesale') {
    return expectedRateForUnit(line, line.unit, mode);
  }

  function resolvedRateMode(line: CartLine): 'retail' | 'wholesale' | 'custom' {
    if (line.rate_mode) return line.rate_mode;
    const base = baseRateValue(line);
    const hasWs = Number(line.wholesale_price ?? 0) > 0 || Number(line.secondary_wholesale_price ?? 0) > 0;
    if (hasWs && Math.abs(base - expectedUnitRate(line, 'wholesale')) < 0.01) return 'wholesale';
    if (line.retail_price !== undefined && Math.abs(base - expectedUnitRate(line, 'retail')) >= 0.01) return 'custom';
    return 'retail';
  }

  function applyQtyWithAutoPromote(line: CartLine, rawQty: number): { nextLine: CartLine; promoted: boolean } {
    const cappedQty = Math.min(line.stock, rawQty);
    const prim = linePrimaryUnit(line);
    const sec = lineSecondaryUnit(line);
    const conv = lineConversion(line);
    const promotedWhole = checkDualUnitAutoPromote(cappedQty, line.unit, prim, sec, conv);
    if (promotedWhole === null) {
      return { nextLine: { ...line, qty: cappedQty }, promoted: false };
    }
    const mode = resolvedRateMode(line);
    const nextStock = Number((line.stock / conv).toFixed(6));
    const nextQty = Math.min(nextStock, promotedWhole);
    const nextPrice = mode === 'custom'
      ? Math.round(line.price * conv * 100) / 100
      : expectedRateForUnit(line, prim, mode);
    return {
      nextLine: { ...line, unit: prim, qty: nextQty, price: nextPrice, purchase: line.purchase * conv, stock: nextStock },
      promoted: true,
    };
  }

  function receiptRate(line: CartLine) {
    if (isMetricFractionUnit(line)) {
      return { price: line.price * 1000, unit: linePrimaryUnit(line) === 'kg' ? 'kg' : 'L' };
    }
    if (line.unit === 'kg') return { price: line.price, unit: 'kg' };
    if (line.unit === 'liter') return { price: line.price, unit: 'L' };
    if (lineSecondaryUnit(line)) return { price: line.price, unit: shortUnitLabel(line.unit) };
    return { price: line.price, unit: undefined };
  }

  function cartRateLabel(line: CartLine) {
    const rate = receiptRate(line);
    const mode = resolvedRateMode(line);
    const tag = mode === 'wholesale' ? 'Wholesale' : mode === 'custom' ? 'Custom' : 'Selling';
    return `${money(rate.price, currency)}${rate.unit ? `/${rate.unit}` : ''} · ${tag}`;
  }

  useEffect(() => {
    if (!editingSale) return;
    setMethod((methods.includes(editingSale.payment_method as (typeof methods)[number]) ? editingSale.payment_method : 'Cash') as (typeof methods)[number]);
    setDiscountType('flat');
    setDiscountInput(editingSale.discount > 0 ? String(editingSale.discount) : '');
    setCustomerId(editingSale.customer_id ?? '');
    if (!editingSale.customer_id && (editingSale.customerName || editingSale.customerPhone)) {
      setCustomerDraft({ name: editingSale.customerName ?? '', phone: editingSale.customerPhone ?? '' });
      setShowCustomerBox(true);
    } else {
      setCustomerDraft({ name: '', phone: '' });
      setShowCustomerBox(false);
    }
    setPartialCredit(editingSale.payment_method !== 'Credit' && editingSale.credit_amount > 0 ? String(editingSale.credit_amount) : '');
    setCashGivenInput('');
    setMessage('');
  }, [editingSale]);

  useEffect(() => {
    if (method === 'Credit' && !customerId && customers.length === 1) {
      setCustomerId(customers[0].id);
    }
  }, [method, customerId, customers]);

  const add = useCallback((product: Product, rateMode: 'retail' | 'wholesale' = 'retail') => {
    setMessage('');
    if (product.stock_quantity <= 0) {
      setMessage(`${product.name} is out of stock.`);
      return;
    }
    if (product.expiry_date && product.expiry_date < localIsoDate()) {
      setMessage(`${product.name} expired on ${product.expiry_date} and cannot be sold.`);
      return;
    }
    setRateInputs((current) => {
      if (!(product.id in current)) return current;
      const copy = { ...current };
      delete copy[product.id];
      return copy;
    });
    setCart((current) => {
      const index = current.findIndex((line) => line.id === product.id);
      if (index === -1) return [...current, toCartProduct(product, rateMode)];
      return current.map((line, lineIndex) => {
        if (lineIndex !== index) return line;
        const qty = Math.min(line.stock, line.qty + 1);
        const hasWs = Number(product.wholesale_price ?? 0) > 0 || Number(product.secondary_wholesale_price ?? 0) > 0;
        let workingLine = line;
        if (rateMode === 'wholesale' && hasWs) {
          const updatedLine: CartLine = {
            ...line,
            wholesale_price: product.wholesale_price,
            retail_price: product.sale_price,
            secondary_sale_price: product.secondary_sale_price ?? line.secondary_sale_price ?? null,
            secondary_wholesale_price: product.secondary_wholesale_price ?? line.secondary_wholesale_price ?? null,
          };
          const wsRate = expectedRateForUnit(updatedLine, updatedLine.unit, 'wholesale');
          workingLine = {
            ...updatedLine,
            price: isMetricFractionUnit(updatedLine) ? wsRate / 1000 : wsRate,
            rate_mode: 'wholesale',
          };
        }
        return applyQtyWithAutoPromote(workingLine, qty).nextLine;
      });
    });
  }, [setCart]);

  const findByBarcode = useCallback((rawCode: string) => {
    const needle = rawCode.trim().toLowerCase();
    if (!needle) return undefined;
    const altNoZero = needle.length === 13 && needle.startsWith('0') ? needle.slice(1) : '';
    const altWithZero = needle.length === 12 ? `0${needle}` : '';
    return products.find((p) => {
      const b = p.barcode?.trim().toLowerCase();
      if (!b) return false;
      return b === needle || (altNoZero && b === altNoZero) || (altWithZero && b === altWithZero);
    });
  }, [products]);

  const handleCameraScan = useCallback((code: string): InlineScanOutcome => {
    const match = findByBarcode(code);
    if (!match) {
      return {
        ok: false,
        label: `Barcode ${code} is not in your products yet.`,
        unknownCode: code.trim(),
      };
    }
    if (match.stock_quantity <= 0) {
      return { ok: false, label: `${match.name} is out of stock.` };
    }
    if (match.expiry_date && match.expiry_date < localIsoDate()) {
      return { ok: false, label: `${match.name} expired on ${match.expiry_date} and cannot be sold.` };
    }
    add(match);
    return { ok: true, label: `Added ${match.name} (${money(match.sale_price, currency)})` };
  }, [findByBarcode, add, currency]);

  useEffect(() => {
    const unlock = () => unlockScanAudio();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || localStorage.getItem('framex_gun_scanner') !== 'enabled') return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches('input, textarea, select')) return;
      const now = Date.now();
      if (now - gunLastKeyAt.current > 180) gunBuffer.current = '';
      gunLastKeyAt.current = now;
      if (event.key === 'Enter') {
        if (gunBuffer.current.length >= 4) {
          event.preventDefault();
          const result = handleCameraScan(gunBuffer.current);
          if (result.ok) playScanBeep();
          setMessage(result.label);
        }
        gunBuffer.current = '';
        return;
      }
      if (event.key.length === 1) gunBuffer.current += event.key;
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCameraScan]);

  function lookup(event: FormEvent) {
    event.preventDefault();
    unlockScanAudio();
    const needle = query.trim().toLowerCase();
    if (!needle) return;
    const barcodeMatch = findByBarcode(query);
    const match = barcodeMatch
      || products.find((product) => product.name.toLowerCase() === needle)
      || visible[0];
    if (match) {
      add(match);
      if (barcodeMatch && match.stock_quantity > 0 && (!match.expiry_date || match.expiry_date >= localIsoDate())) {
        playScanBeep();
      }
      setQuery('');
    } else {
      setMessage('No matching product in stock.');
    }
  }

  function clearAmountKey(lineId: string) {
    setAmountInputs((current) => {
      if (!(lineId in current)) return current;
      const copy = { ...current };
      delete copy[lineId];
      return copy;
    });
  }

  function clearRateKey(lineId: string) {
    setRateInputs((current) => {
      if (!(lineId in current)) return current;
      const copy = { ...current };
      delete copy[lineId];
      return copy;
    });
  }

  function changeQty(index: number, delta: number) {
    const existing = cart[index];
    if (existing) {
      clearAmountKey(existing.id);
      const step = ['kg', 'liter'].includes(existing.unit) ? 0.1 : existing.unit === 'gram' || existing.unit === 'milliliter' ? 100 : 1;
      const candidate = Math.min(existing.stock, Math.max(step, Number((existing.qty + delta * step).toFixed(3))));
      if (checkDualUnitAutoPromote(candidate, existing.unit, linePrimaryUnit(existing), lineSecondaryUnit(existing), lineConversion(existing)) !== null) {
        clearRateKey(existing.id);
      }
    }
    setCart((current) => current.map((line, lineIndex) => {
      if (lineIndex !== index) return line;
      const step = ['kg', 'liter'].includes(line.unit) ? 0.1 : line.unit === 'gram' || line.unit === 'milliliter' ? 100 : 1;
      const targetQty = Math.max(step, Number((line.qty + delta * step).toFixed(3)));
      return applyQtyWithAutoPromote(line, targetQty).nextLine;
    }));
  }

  function setQuantity(index: number, raw: string) {
    const existing = cart[index];
    if (existing) clearAmountKey(existing.id);
    if (raw === '') {
      setCart((current) => current.map((line, lineIndex) => lineIndex === index ? { ...line, qty: 0 } : line));
      return;
    }
    const next = Number(raw);
    if (!Number.isFinite(next) || next < 0) return;
    if (existing) {
      const capped = Math.min(existing.stock, next);
      if (checkDualUnitAutoPromote(capped, existing.unit, linePrimaryUnit(existing), lineSecondaryUnit(existing), lineConversion(existing)) !== null) {
        clearRateKey(existing.id);
      }
    }
    setCart((current) => current.map((line, lineIndex) => {
      if (lineIndex !== index) return line;
      return applyQtyWithAutoPromote(line, next).nextLine;
    }));
  }

  function setAmountQuantity(index: number, raw: string) {
    const lineId = cart[index]?.id;
    if (!lineId) return;
    setAmountInputs((current) => ({ ...current, [lineId]: raw }));
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount <= 0) return;
    setCart((current) => current.map((line, lineIndex) => {
      if (lineIndex !== index || !['kg', 'gram', 'liter', 'milliliter'].includes(line.unit) || line.price <= 0) return line;
      const quantity = Math.min(line.stock, Number((amount / line.price).toFixed(6)));
      return { ...line, qty: quantity };
    }));
  }

  function applyRateMode(index: number, nextMode: 'retail' | 'wholesale') {
    const line = cart[index];
    if (!line) return;
    clearRateKey(line.id);
    const targetRate = expectedUnitRate(line, nextMode);
    const nextPrice = targetRate / rateInputScale(line);
    const activeAmount = Number(amountInputs[line.id] || 0);
    setCart((current) => current.map((item, lineIndex) => {
      if (lineIndex !== index) return item;
      const nextQty = activeAmount > 0 && nextPrice > 0 && Boolean(lineSecondaryUnit(item))
        ? Math.min(item.stock, Number((activeAmount / nextPrice).toFixed(3)))
        : item.qty;
      return { ...item, price: nextPrice, rate_mode: nextMode, qty: nextQty };
    }));
  }

  function setManualRate(index: number, raw: string) {
    const line = cart[index];
    if (!line) return;
    setRateInputs((current) => ({ ...current, [line.id]: raw }));
    if (raw.trim() === '') return;
    const nextInputRate = Number(raw);
    if (!Number.isFinite(nextInputRate) || nextInputRate < 0) return;
    const nextPrice = nextInputRate / rateInputScale(line);
    const activeAmount = Number(amountInputs[line.id] || 0);
    setCart((current) => current.map((item, lineIndex) => {
      if (lineIndex !== index) return item;
      const wholesale = Number(item.wholesale_price ?? 0) + Number(item.secondary_wholesale_price ?? 0);
      const retailExpected = expectedUnitRate(item, 'retail');
      const wsExpected = expectedUnitRate(item, 'wholesale');
      const nextMode: 'retail' | 'wholesale' | 'custom' = wholesale > 0 && Math.abs(nextInputRate - wsExpected) < 0.01
        ? 'wholesale'
        : item.retail_price !== undefined && Math.abs(nextInputRate - retailExpected) < 0.01
          ? 'retail'
          : 'custom';
      const nextQty = activeAmount > 0 && nextPrice > 0 && Boolean(lineSecondaryUnit(item))
        ? Math.min(item.stock, Number((activeAmount / nextPrice).toFixed(3)))
        : item.qty;
      return { ...item, price: nextPrice, rate_mode: nextMode, qty: nextQty };
    }));
  }

  function commitManualRate(index: number) {
    const line = cart[index];
    if (!line) return;
    clearRateKey(line.id);
  }

  function validateQuantity(index: number) {
    setCart((current) => current.map((line, lineIndex) => {
      if (lineIndex !== index) return line;
      const minimum = ['kg', 'liter'].includes(line.unit) ? 0.001 : line.unit === 'gram' || line.unit === 'milliliter' ? 1 : 1;
      return line.qty > 0 ? line : { ...line, qty: minimum };
    }));
  }

  function switchUnit(index: number, nextUnit: string) {
    const line = cart[index];
    if (line) clearRateKey(line.id);
    setCart((current) => current.map((line, lineIndex) => {
      if (lineIndex !== index || line.unit === nextUnit) return line;
      const primary = linePrimaryUnit(line);
      const sec = lineSecondaryUnit(line);
      const conv = lineConversion(line);
      if (!sec || conv <= 1) return line;
      const mode = resolvedRateMode(line);
      const isMetric = isMetricUnitPair(primary, sec);

      if (line.unit === primary && nextUnit === sec) {
        const nextStock = isMetric ? line.stock * conv : Math.round(line.stock * conv);
        const nextQty = isMetric
          ? Math.min(nextStock, Number((line.qty * conv).toFixed(3)))
          : Math.min(nextStock, 1);
        const nextPrice = mode === 'custom'
          ? (isMetric ? line.price / conv : Math.round((line.price / conv) * 100) / 100)
          : (isMetric ? expectedRateForUnit(line, primary, mode) / conv : expectedRateForUnit(line, sec, mode));
        return { ...line, unit: sec, qty: nextQty, price: nextPrice, purchase: line.purchase / conv, stock: nextStock };
      }
      if (line.unit === sec && nextUnit === primary) {
        const nextStock = Number((line.stock / conv).toFixed(6));
        const nextQty = isMetric
          ? Math.min(nextStock, Math.max(0.001, Number((line.qty / conv).toFixed(3))))
          : Math.min(nextStock, 1);
        const nextPrice = mode === 'custom'
          ? Math.round((line.price * conv) * 100) / 100
          : expectedRateForUnit(line, primary, mode);
        return { ...line, unit: primary, qty: nextQty, price: nextPrice, purchase: line.purchase * conv, stock: nextStock };
      }
      return line;
    }));
  }

  function openQuickAdd(code: string) {
    setQuickAddError('');
    setQuickImageFile(null);
    setQuickAddingField(null);
    setQuickInlineDraft('');
    setQuickAdd({
      name: '',
      brand: '',
      sale_price: '',
      wholesale_price: '',
      purchase_price: '',
      expiry_date: '',
      stock_quantity: '10',
      minimum_stock: '0',
      barcode: code,
      unit: 'piece',
      secondary_unit: '',
      unit_conversion: '12',
      secondary_sale_price: '',
      secondary_wholesale_price: '',
      stock_entry_unit: 'primary',
      category_id: '',
      subcategory_id: '',
      new_category: '',
      new_subcategory: '',
    });
  }

  async function saveQuickInlineClassification() {
    const val = quickInlineDraft.trim();
    if (!val || !quickAdd) return;
    if (quickAddingField === 'brand') {
      setCustomQuickBrands((prev) => Array.from(new Set([...prev, val])));
      setQuickAdd({ ...quickAdd, brand: val });
      setQuickAddingField(null);
      setQuickInlineDraft('');
      return;
    }
    if (!supabase || !shop) return;
    if (quickAddingField === 'category') {
      const existing = mainCategories.find((c) => c.name.toLowerCase() === val.toLowerCase());
      if (existing) {
        setQuickAdd({ ...quickAdd, category_id: existing.id, subcategory_id: '', new_category: '' });
        setQuickAddingField(null);
        setQuickInlineDraft('');
        return;
      }
      setBusy(true);
      const { data, error } = await supabase
        .from('categories')
        .insert({ shop_id: shop.shopId, name: val, parent_id: null })
        .select('id')
        .single();
      setBusy(false);
      if (error) { setQuickAddError(error.message); return; }
      setQuickAdd({ ...quickAdd, category_id: data.id, subcategory_id: '', new_category: '' });
      setQuickAddingField(null);
      setQuickInlineDraft('');
      await onProductAdded();
      return;
    }
    if (quickAddingField === 'subcategory' && quickAdd.category_id) {
      const existing = quickSubcategories.find((c) => c.name.toLowerCase() === val.toLowerCase());
      if (existing) {
        setQuickAdd({ ...quickAdd, subcategory_id: existing.id, new_subcategory: '' });
        setQuickAddingField(null);
        setQuickInlineDraft('');
        return;
      }
      setBusy(true);
      const { data, error } = await supabase
        .from('categories')
        .insert({ shop_id: shop.shopId, name: val, parent_id: quickAdd.category_id })
        .select('id')
        .single();
      setBusy(false);
      if (error) { setQuickAddError(error.message); return; }
      setQuickAdd({ ...quickAdd, subcategory_id: data.id, new_subcategory: '' });
      setQuickAddingField(null);
      setQuickInlineDraft('');
      await onProductAdded();
    }
  }

  async function saveQuickProduct(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !shop || !quickAdd) return;
    setBusy(true);
    setQuickAddError('');
    setMessage('');

    let mainCategoryId: string | null = quickAdd.category_id || null;
    let mainCategoryName: string | null = mainCategories.find((c) => c.id === quickAdd.category_id)?.name ?? null;
    if (!mainCategoryId && quickAdd.new_category.trim()) {
      const catInsert = await supabase
        .from('categories')
        .insert({ shop_id: shop.shopId, name: quickAdd.new_category.trim(), parent_id: null })
        .select('id,name')
        .single();
      if (catInsert.error) {
        setBusy(false);
        setQuickAddError(catInsert.error.message);
        return;
      }
      mainCategoryId = catInsert.data.id;
      mainCategoryName = catInsert.data.name;
    }

    let resolvedCategoryId: string | null = quickAdd.subcategory_id || mainCategoryId;
    let resolvedSubName: string | null = quickSubcategories.find((c) => c.id === quickAdd.subcategory_id)?.name ?? null;
    if (!quickAdd.subcategory_id && mainCategoryId && quickAdd.new_subcategory.trim()) {
      const subInsert = await supabase
        .from('categories')
        .insert({ shop_id: shop.shopId, name: quickAdd.new_subcategory.trim(), parent_id: mainCategoryId })
        .select('id,name')
        .single();
      if (subInsert.error) {
        setBusy(false);
        setQuickAddError(subInsert.error.message);
        return;
      }
      resolvedCategoryId = subInsert.data.id;
      resolvedSubName = subInsert.data.name;
    }
    const resolvedCategoryName = resolvedSubName && mainCategoryName
      ? `${mainCategoryName} › ${resolvedSubName}`
      : (mainCategoryName ?? resolvedSubName);

    let imageUrl: string | null = null;
    if (quickImageFile) {
      const uploaded = await uploadProductImage(shop.shopId, quickImageFile);
      if (uploaded.error) {
        setBusy(false);
        setQuickAddError(uploaded.error);
        return;
      }
      imageUrl = uploaded.url ?? null;
    }

    const resolvedBarcode = quickAdd.barcode.trim()
      || generateEan13Barcode(products.map((p) => p.barcode));

    const hasSecondary = Boolean(quickAdd.secondary_unit && quickAdd.secondary_unit !== quickAdd.unit);
    const conversion = hasSecondary ? Number(quickAdd.unit_conversion || 0) : 1;
    if (hasSecondary && (!Number.isFinite(conversion) || conversion <= 1)) {
      setBusy(false);
      setQuickAddError(`Enter a conversion rate greater than 1 (e.g. 1 ${quickAdd.unit} = 12 ${quickAdd.secondary_unit}).`);
      return;
    }

    const rawOpeningStock = Number(quickAdd.stock_quantity || 0);
    const resolvedOpeningStock = hasSecondary && quickAdd.stock_entry_unit === 'secondary'
      ? Number((rawOpeningStock / conversion).toFixed(6))
      : rawOpeningStock;

    const baseQuickPayload = {
      shop_id: shop.shopId,
      category_id: resolvedCategoryId,
      name: quickAdd.name.trim(),
      brand: quickAdd.brand.trim() || null,
      barcode: resolvedBarcode,
      sale_price: Number(quickAdd.sale_price),
      wholesale_price: Number(quickAdd.wholesale_price || 0),
      purchase_price: Number(quickAdd.purchase_price || 0),
      stock_quantity: resolvedOpeningStock,
      minimum_stock: Number(quickAdd.minimum_stock || 0),
      unit: quickAdd.unit,
      image_url: imageUrl,
      expiry_date: quickAdd.expiry_date || null,
    };

    const dualQuickPayload = {
      ...baseQuickPayload,
      secondary_unit: hasSecondary ? quickAdd.secondary_unit : null,
      unit_conversion: hasSecondary ? conversion : 1,
      secondary_sale_price: hasSecondary && quickAdd.secondary_sale_price.trim()
        ? Number(quickAdd.secondary_sale_price)
        : null,
    };

    const fullQuickPayload = {
      ...dualQuickPayload,
      secondary_wholesale_price: hasSecondary && quickAdd.secondary_wholesale_price.trim()
        ? Number(quickAdd.secondary_wholesale_price)
        : null,
    };

    let { data, error } = await supabase
      .from('products')
      .insert(fullQuickPayload)
      .select('id,name,brand,barcode,sale_price,wholesale_price,purchase_price,stock_quantity,minimum_stock,unit,secondary_unit,unit_conversion,secondary_sale_price,secondary_wholesale_price,category_id,image_url,expiry_date')
      .single();

    if (error && error.message.toLowerCase().includes('secondary_wholesale_price')) {
      if (hasSecondary && quickAdd.secondary_wholesale_price.trim()) {
        setBusy(false);
        setQuickAddError('Run supabase/migrations/018_secondary_wholesale.sql in Supabase SQL Editor first to save secondary wholesale prices.');
        return;
      }
      const pre018 = await supabase
        .from('products')
        .insert(dualQuickPayload)
        .select('id,name,brand,barcode,sale_price,wholesale_price,purchase_price,stock_quantity,minimum_stock,unit,secondary_unit,unit_conversion,secondary_sale_price,category_id,image_url,expiry_date')
        .single();
      data = pre018.data as typeof data;
      error = pre018.error;
    }

    if (error && error.message.toLowerCase().includes('secondary_unit')) {
      if (hasSecondary) {
        setBusy(false);
        setQuickAddError('Run supabase/migrations/017_dual_units.sql in Supabase SQL Editor first to save secondary units.');
        return;
      }
      const legacy = await supabase
        .from('products')
        .insert(baseQuickPayload)
        .select('id,name,brand,barcode,sale_price,wholesale_price,purchase_price,stock_quantity,minimum_stock,unit,category_id,image_url,expiry_date')
        .single();
      data = legacy.data as typeof data;
      error = legacy.error;
    }

    setBusy(false);
    if (error || !data) {
      setQuickAddError(friendlyDbError(error?.message ?? 'Could not save product.'));
      return;
    }
    const created: Product = {
      id: data.id,
      name: data.name,
      brand: (data as { brand?: string | null }).brand ?? null,
      barcode: data.barcode,
      sale_price: Number(data.sale_price),
      wholesale_price: Number(data.wholesale_price ?? 0),
      purchase_price: Number(data.purchase_price),
      stock_quantity: Number(data.stock_quantity),
      minimum_stock: Number(data.minimum_stock),
      unit: data.unit,
      secondary_unit: (data as { secondary_unit?: string | null }).secondary_unit ?? null,
      unit_conversion: Number((data as { unit_conversion?: number | null }).unit_conversion ?? 1),
      secondary_sale_price: (data as { secondary_sale_price?: number | null }).secondary_sale_price != null
        ? Number((data as { secondary_sale_price?: number | null }).secondary_sale_price)
        : null,
      secondary_wholesale_price: (data as { secondary_wholesale_price?: number | null }).secondary_wholesale_price != null
        ? Number((data as { secondary_wholesale_price?: number | null }).secondary_wholesale_price)
        : null,
      category_id: data.category_id,
      category_name: resolvedCategoryName,
      parent_category_name: mainCategoryName,
      subcategory_name: resolvedSubName,
      image_url: data.image_url ?? null,
      expiry_date: data.expiry_date ?? null,
    };
    setQuickAdd(null);
    setQuickImageFile(null);
    setQuickAddError('');
    if (created.stock_quantity > 0) add(created);
    await onProductAdded();
  }

  async function holdCurrentBill() {
    if (!cart.length) {
      setMessage('Add items to the cart before holding a bill.');
      return;
    }
    if (!supabase || !shop) return;
    const customer = customers.find((c) => c.id === customerId);
    const label = customer ? customer.name : `Bill (${cart.length} items · ${money(totals.total, currency)})`;
    setBusy(true);
    const { error } = await supabase.from('held_bills').insert({
      shop_id: shop.shopId,
      label,
      customer_id: customerId || null,
      items: cart,
      discount: totals.discount,
      note: discountInput ? `${discountType}:${discountInput}` : null,
    });
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    setCart([]);
    setAmountInputs({});
    setRateInputs({});
    setDiscountInput('');
    setCustomerId('');
    setMessage('Bill placed on hold.');
    await onHeldChanged();
  }

  async function resumeHeldBill(bill: HeldBill) {
    setAmountInputs({});
    setRateInputs({});
    const today = localIsoDate();
    const skipped: string[] = [];
    const refreshedLines: CartLine[] = [];

    for (const item of bill.items) {
      const live = products.find((p) => p.id === item.id);
      if (!live || live.stock_quantity <= 0) {
        skipped.push(`${item.name} (out of stock)`);
        continue;
      }
      if (live.expiry_date && live.expiry_date < today) {
        skipped.push(`${item.name} (expired)`);
        continue;
      }
      const baseCart = toCartProduct(live);
      const prim = baseCart.primary_unit ?? live.unit;
      const sec = baseCart.secondary_unit ?? null;
      const conv = baseCart.unit_conversion && baseCart.unit_conversion > 1 ? baseCart.unit_conversion : 1;
      const useSec = Boolean(sec && item.unit === sec);
      const unit = useSec ? sec! : prim;
      const isMetric = isMetricUnitPair(prim, sec);
      const maxStock = useSec ? (isMetric ? live.stock_quantity * conv : Math.round(live.stock_quantity * conv)) : live.stock_quantity;
      const qty = Math.min(maxStock, Math.max(isMetric ? 0.001 : 1, item.qty));
      const mode = item.rate_mode ?? 'retail';
      const candidate: CartLine = {
        ...baseCart,
        unit,
        qty,
        stock: maxStock,
        purchase: useSec ? live.purchase_price / conv : live.purchase_price,
        rate_mode: mode,
        price: item.price,
      };
      const resolvedPrice = mode === 'custom'
        ? item.price
        : (isMetric && useSec ? expectedRateForUnit(candidate, prim, mode) / conv : expectedRateForUnit(candidate, unit, mode));
      refreshedLines.push({ ...candidate, price: resolvedPrice });
    }

    setCart(refreshedLines);
    setCustomerId(bill.customer_id ?? '');
    if (bill.note && bill.note.startsWith('percent:')) {
      setDiscountType('percent');
      setDiscountInput(bill.note.slice('percent:'.length));
    } else if (bill.note && bill.note.startsWith('flat:')) {
      setDiscountType('flat');
      setDiscountInput(bill.note.slice('flat:'.length));
    } else if (bill.discount > 0) {
      setDiscountType('flat');
      setDiscountInput(String(bill.discount));
    } else {
      setDiscountInput('');
    }
    setShowHeld(false);
    if (skipped.length) {
      setMessage(`Skipped unavailable held items: ${skipped.join(', ')}`);
    }
    if (supabase) {
      await supabase.from('held_bills').delete().eq('id', bill.id);
      await onHeldChanged();
    }
  }

  async function discardHeldBill(id: string) {
    if (!supabase) return;
    await supabase.from('held_bills').delete().eq('id', id);
    await onHeldChanged();
  }

  async function saveCustomerDraft() {
    if (!supabase || !shop || !customerDraft.name.trim()) return null;
    setBusy(true);
    const { data, error } = await supabase
      .from('customers')
      .insert({
        shop_id: shop.shopId,
        name: customerDraft.name.trim(),
        phone: customerDraft.phone.trim() || null,
      })
      .select('id')
      .single();
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return null;
    }
    const newId = data?.id ?? null;
    setCustomerDraft({ name: '', phone: '' });
    setSaveToKhata(false);
    setShowCustomerBox(false);
    if (newId) setCustomerId(newId);
    await onCustomerAdded();
    return newId;
  }

  async function complete() {
    if (!ready || !shop) return;
    if (!cart.length && !editingSale) {
      setMessage('Add products before completing a sale.');
      return;
    }

    const wantsCredit = method === 'Credit' || Number(partialCredit) > 0;
    let resolvedCustomerId = customerId;
    let resolvedCustomerName = customers.find((c) => c.id === customerId)?.name ?? (customerDraft.name.trim() || null);
    let resolvedCustomerPhone = customers.find((c) => c.id === customerId)?.phone ?? (customerDraft.phone.trim() || null);

    if (!resolvedCustomerId && customerDraft.name.trim() && (saveToKhata || wantsCredit)) {
      if (!online || !supabase) {
        setMessage('Select an existing customer while offline for credit bills.');
        return;
      }
      const createdId = await saveCustomerDraft();
      if (!createdId) return;
      resolvedCustomerId = createdId;
    }

    const creditAmount = method === 'Credit'
      ? totals.total
      : (resolvedCustomerId && Number(partialCredit) > 0 ? Math.min(totals.total, Number(partialCredit)) : 0);

    if (creditAmount > 0 && !resolvedCustomerId) {
      setShowCustomerBox(true);
      setMessage('Select an existing customer or enter a customer name for credit / khata bills.');
      return;
    }

    const dueAtCheckout = Math.max(0, totals.total - creditAmount);
    const checkoutCash = method === 'Cash'
      ? computeCashChange(dueAtCheckout, Number(cashGivenInput) || 0)
      : { cashGiven: 0, changeDue: 0, shortBy: 0 };

    if (method === 'Cash' && checkoutCash.shortBy > 0) {
      setMessage(`Cash received is short by ${money(checkoutCash.shortBy, currency)}.`);
      return;
    }

    const selectedCustomer = customers.find((c) => c.id === resolvedCustomerId);
    if (selectedCustomer) {
      resolvedCustomerName = selectedCustomer.name;
      resolvedCustomerPhone = selectedCustomer.phone;
    }
    const itemsSnapshot = cart.map((line) => {
      const rate = receiptRate(line);
      return {
        name: line.name,
        qty: line.qty,
        unit: line.unit === 'gram' ? 'g' : line.unit === 'milliliter' ? 'ml' : line.unit,
        rateUnit: rate.unit,
        unitPrice: rate.price,
        lineTotal: Math.round(line.price * line.qty * 100) / 100,
      };
    });

    const buildRpcItems = () => cart.map((line, idx) => {
      const primaryUnitPrice = isOnSecondaryUnit(line)
        ? Math.round(line.price * (isMetricFractionUnit(line) ? 1000 : lineConversion(line)) * 100) / 100
        : Math.round(receiptRate(line).price * 100) / 100;
      const includeDisplay = !isMetricFractionUnit(line);
      return {
        product_id: line.id,
        quantity: storedQuantity(line),
        unit_price: primaryUnitPrice,
        ...(includeDisplay ? {
          display_qty: line.qty,
          display_unit: itemsSnapshot[idx].unit,
          display_unit_price: Math.round(line.price * 100) / 100,
        } : {}),
      };
    });

    const saveAsOfflineSale = async () => {
      const localId = crypto.randomUUID();
      const receiptNumber = getNextOfflineReceiptNumber(shop.userId, shop.shopId);
      const createdAt = new Date().toISOString();
      const rpcItems = buildRpcItems();
      enqueueOfflineSale({
        localId,
        shopId: shop.shopId,
        receiptNumber,
        createdAt,
        items: cart.map((line, idx) => ({
          product_id: line.id,
          product_name: line.name,
          quantity: storedQuantity(line),
          display_qty: line.qty,
          display_unit: itemsSnapshot[idx].unit,
          display_unit_price: itemsSnapshot[idx].unitPrice,
          is_metric_fraction: isMetricFractionUnit(line),
          unit: itemsSnapshot[idx].unit,
          rate_unit: itemsSnapshot[idx].rateUnit,
          unit_price: rpcItems[idx].unit_price,
          purchase_price: line.purchase,
          line_total: itemsSnapshot[idx].lineTotal,
        })),
        paymentMethod: method,
        discount: totals.discount,
        tax: totals.tax,
        customerId: resolvedCustomerId || null,
        customerName: resolvedCustomerName,
        customerPhone: resolvedCustomerPhone,
        creditAmount,
        cashGiven: checkoutCash.cashGiven || undefined,
        changeDue: checkoutCash.cashGiven ? checkoutCash.changeDue : undefined,
        subtotal: totals.subtotal,
        total: totals.total,
        profit: totals.profit,
        itemCount: cart.reduce((sum, line) => sum + countBillLineItems(line.unit, storedQuantity(line), line.qty, line.unit), 0),
      });

      const offlineSale: Sale = {
        id: localId,
        receipt_number: receiptNumber,
        subtotal: totals.subtotal,
        discount: totals.discount,
        tax: totals.tax,
        total: totals.total,
        profit: totals.profit,
        item_count: totals.itemCount,
        payment_method: method,
        customer_id: resolvedCustomerId || null,
        credit_amount: creditAmount,
        paid_amount: totals.total - creditAmount,
        returned_amount: 0,
        status: 'completed',
        created_at: createdAt,
        offline: true,
        customerName: resolvedCustomerName,
        customerPhone: resolvedCustomerPhone,
        cashGiven: checkoutCash.cashGiven || undefined,
        changeDue: checkoutCash.cashGiven ? checkoutCash.changeDue : undefined,
      };

      setCart([]);
      setAmountInputs({});
      setDiscountInput('');
      setPartialCredit('');
      setCashGivenInput('');
      setCustomerId('');
      setCustomerDraft({ name: '', phone: '' });
      setSaveToKhata(false);
      setShowCustomerBox(false);
      setMethod('Cash');

      await onSold(offlineSale, {
        shop,
        sale: offlineSale,
        items: itemsSnapshot,
        customerName: resolvedCustomerName,
        customerPhone: resolvedCustomerPhone,
        cashGiven: checkoutCash.cashGiven || undefined,
        changeDue: checkoutCash.cashGiven ? checkoutCash.changeDue : undefined,
      });
    };

    if (editingSale) {
      if (!online || !supabase) {
        setMessage('Reconnect to the internet to update an existing receipt and sync inventory.');
        return;
      }
      setBusy(true);
      setMessage('');
      const editParams = {
        p_sale_id: editingSale.id,
        p_items: buildRpcItems(),
        p_payment_method: method,
        p_discount: totals.discount,
        p_tax: totals.tax,
        p_customer_id: resolvedCustomerId || null,
        p_credit_amount: creditAmount,
      };
      let { data, error } = await supabase.rpc('edit_sale', {
        ...editParams,
        p_customer_name: resolvedCustomerName || null,
        p_customer_phone: resolvedCustomerPhone || null,
        p_cash_given: checkoutCash.cashGiven > 0 ? checkoutCash.cashGiven : null,
        p_change_due: checkoutCash.cashGiven > 0 ? checkoutCash.changeDue : null,
      });
      if (error && (error.message.toLowerCase().includes('p_customer_name') || error.message.toLowerCase().includes('p_cash_given'))) {
        const legacy = await supabase.rpc('edit_sale', editParams);
        data = legacy.data;
        error = legacy.error;
      }
      setBusy(false);
      if (error) {
        if (error.message.toLowerCase().includes('edit_sale')) {
          setMessage('Run supabase/migrations/015_sale_customer_info.sql in Supabase SQL Editor first to update receipts in place.');
        } else {
          setMessage(error.message);
        }
        return;
      }
      const updatedSale = data as Sale;
      rememberSaleCustomer(shop.shopId, updatedSale.id, resolvedCustomerName, resolvedCustomerPhone);
      setCart([]);
      setAmountInputs({});
      setRateInputs({});
      setDiscountInput('');
      setPartialCredit('');
      setCashGivenInput('');
      setCustomerId('');
      setCustomerDraft({ name: '', phone: '' });
      setSaveToKhata(false);
      setShowCustomerBox(false);
      setMethod('Cash');

      const updatedItems = await loadSaleItems(updatedSale.id).catch(() => []);
      const receiptItems = updatedItems.length ? toReceiptItems(updatedItems, products) : itemsSnapshot;

      const payload: ReceiptPayload = {
        shop,
        sale: updatedSale,
        items: receiptItems,
        customerName: resolvedCustomerName,
        customerPhone: resolvedCustomerPhone,
        cashGiven: checkoutCash.cashGiven || undefined,
        changeDue: checkoutCash.cashGiven ? checkoutCash.changeDue : undefined,
      };
      if (onEdited) {
        await onEdited(updatedSale, payload);
      } else {
        await onSold(updatedSale, payload);
      }
      return;
    }

    if (!online || !supabase) {
      await saveAsOfflineSale();
      return;
    }

    setBusy(true);
    setMessage('');
    const saleParams = {
      p_items: buildRpcItems(),
      p_payment_method: method,
      p_discount: totals.discount,
      p_tax: totals.tax,
      p_customer_id: resolvedCustomerId || null,
      p_credit_amount: creditAmount,
    };
    let { data, error } = await supabase.rpc('complete_sale', {
      ...saleParams,
      p_customer_name: resolvedCustomerName || null,
      p_customer_phone: resolvedCustomerPhone || null,
      p_cash_given: checkoutCash.cashGiven > 0 ? checkoutCash.cashGiven : null,
      p_change_due: checkoutCash.cashGiven > 0 ? checkoutCash.changeDue : null,
    });
    if (error && (error.message.toLowerCase().includes('p_customer_name') || error.message.toLowerCase().includes('p_cash_given'))) {
      const legacy = await supabase.rpc('complete_sale', saleParams);
      data = legacy.data;
      error = legacy.error;
    }
    setBusy(false);

    if (error) {
      const lower = error.message.toLowerCase();
      if (lower.includes('failed to fetch') || lower.includes('network') || lower.includes('load failed')) {
        await saveAsOfflineSale();
        return;
      }
      setMessage(error.message);
      return;
    }

    const sale = data as Sale;
    rememberSaleCustomer(shop.shopId, sale.id, resolvedCustomerName, resolvedCustomerPhone);
    setCart([]);
    setAmountInputs({});
    setRateInputs({});
    setDiscountInput('');
    setPartialCredit('');
    setCashGivenInput('');
    setCustomerId('');
    setCustomerDraft({ name: '', phone: '' });
    setSaveToKhata(false);
    setShowCustomerBox(false);
    setMethod('Cash');

    await onSold(sale, {
      shop,
      sale,
      items: itemsSnapshot,
      customerName: resolvedCustomerName,
      customerPhone: resolvedCustomerPhone,
      cashGiven: checkoutCash.cashGiven || undefined,
      changeDue: checkoutCash.cashGiven ? checkoutCash.changeDue : undefined,
    });
  }

  return (
    <div className="pos">
      <section className="product-panel">
        <InlineBarcodeScanner
          onScan={handleCameraScan}
          onQuickAddBarcode={openQuickAdd}
          onBack={onBack}
          cartCount={cart.length}
          onTypeCode={() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }}
        />

        <div className="pos-sheet-body">
          <form className="search" onSubmit={lookup}>
            <Search size={19} />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search products or enter barcode..."
            />
            <kbd>Enter</kbd>
          </form>
          {message && <p className="pos-message">{message}</p>}

          <div className="pos-category-bar">
            <div className="pos-browse-head">
              <div className="pos-browse-title">
                <b>{activeBrand ? `${activeBrand === '__loose__' ? 'Loose' : activeBrand} Categories` : 'Categories'}</b>
                {(activeBrand || activeCategory || activeSubcategory) && (
                  <button
                    type="button"
                    className="pos-clear-filter"
                    onClick={() => {
                      setActiveBrand('');
                      setActiveCategory('');
                      setActiveSubcategory('');
                      setQuery('');
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
              {brands.length > 0 && (
                <label className={`pos-brand-picker ${activeBrand ? 'active' : ''}`}>
                  <span>Brand</span>
                  <select
                    aria-label="Filter by brand"
                    value={activeBrand}
                    onChange={(e) => {
                      setActiveBrand(e.target.value);
                      setActiveCategory('');
                      setActiveSubcategory('');
                      setQuery('');
                    }}
                  >
                    <option value="">All brands</option>
                    {brands.map((brand) => (
                      <option key={brand} value={brand}>{brand}</option>
                    ))}
                    {hasUnbrandedInStock && <option value="__loose__">Loose / Unbranded</option>}
                  </select>
                </label>
              )}
            </div>

            <div className="pos-category-carousel" aria-label="Product categories">
              {activeBrand && (
                <button
                  type="button"
                  className={!activeCategory ? 'active' : ''}
                  onClick={() => { setActiveCategory(''); setActiveSubcategory(''); setQuery(''); }}
                >
                  All {activeBrand === '__loose__' ? 'Loose' : activeBrand}
                </button>
              )}
              {categories.map((category) => (
                <button
                  key={category}
                  type="button"
                  className={activeCategory === category ? 'active' : ''}
                  onClick={() => {
                    const next = activeCategory === category ? '' : category;
                    setActiveCategory(next);
                    setActiveSubcategory('');
                    setQuery('');
                  }}
                >
                  {category}
                </button>
              ))}
              {!categories.length && (
                <span className="pos-cat-empty">No categories yet</span>
              )}
            </div>

            {subcategories.length > 0 && (
              <div className="pos-subcat-box">
                <span className="pos-subcat-label">Subcategory</span>
                <div className="pos-category-carousel pos-subcat-carousel" aria-label="Subcategories">
                  <button
                    type="button"
                    className={!activeSubcategory ? 'active' : ''}
                    onClick={() => { setActiveSubcategory(''); setQuery(''); }}
                  >
                    All {activeCategory}
                  </button>
                  {subcategories.map((sub) => (
                    <button
                      key={sub}
                      type="button"
                      className={activeSubcategory === sub ? 'active' : ''}
                      onClick={() => { setActiveSubcategory(activeSubcategory === sub ? '' : sub); setQuery(''); }}
                    >
                      {sub}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="product-list" style={{ marginTop: 16 }}>
            <div className="list-head">
              <b>
                {query
                  ? `Search results (${visible.length})`
                  : activeCategory || activeBrand
                    ? `${[activeBrand === '__loose__' ? 'Loose' : activeBrand, activeCategory, activeSubcategory].filter(Boolean).join(' · ')} (${visible.length})`
                    : 'Select a brand or category'}
              </b>
              <button type="button" style={{ color: 'var(--green)', fontSize: 12, fontWeight: 700 }} onClick={() => { location.href = '/products'; }}>
                Manage products
              </button>
            </div>
            <div className="pos-items-scroll">
            {visible.length ? visible.map((product) => (
              <div
                onClick={() => add(product)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    add(product);
                  }
                }}
                role="button"
                tabIndex={0}
                className="list-product pos-product-card"
                key={product.id}
              >
                {product.image_url
                  ? <img src={product.image_url} alt={product.name} className="product-img mini" />
                  : <span className={`product-art mini ${productTone(product.name)}`}>{product.name.slice(0, 1)}</span>}
                <div className="pos-prod-info">
                  <b>{product.name}</b>
                  <small>
                    {product.brand ? `${product.brand} · ` : ''}
                    Sell: {money(product.sale_price, currency)}/{shortUnitLabel(product.unit)}
                    {product.secondary_unit && (product.unit_conversion ?? 1) > 1
                      ? ` (1=${product.unit_conversion} ${shortUnitLabel(product.secondary_unit)})`
                      : ''}
                    {product.wholesale_price > 0 ? ` · WS: ${money(product.wholesale_price, currency)}` : ''}
                    {` · ${formatDualStock(product.stock_quantity, product.unit, product.secondary_unit, product.unit_conversion)}`}
                    {product.barcode ? ` · ${product.barcode}` : ''}
                  </small>
                </div>
                <div className="pos-prod-actions">
                  {(product.wholesale_price > 0 || (product.secondary_wholesale_price ?? 0) > 0) && (() => {
                    const wsDisplay = product.wholesale_price > 0
                      ? product.wholesale_price
                      : Math.round(Number(product.secondary_wholesale_price) * Number(product.unit_conversion ?? 1) * 100) / 100;
                    return (
                      <button
                        type="button"
                        className="pos-ws-add"
                        title={`Add at wholesale rate (${money(wsDisplay, currency)})`}
                        onClick={(e) => {
                          e.stopPropagation();
                          add(product, 'wholesale');
                        }}
                      >
                        WS {money(wsDisplay, currency)}
                      </button>
                    );
                  })()}
                  <span className="round-plus-btn pos-add-pill"><Plus size={16} /></span>
                </div>
              </div>
            )) : <p className="empty-copy">{query ? 'No in-stock products match your search.' : activeCategory ? 'No in-stock items in this category.' : 'Choose a category above, search by name, or scan a barcode.'}</p>}
            </div>
          </div>
        </div>
      </section>

      <aside className="cart">
        <div className="pos-bill-hero">
          {editingSale && (
            <div className="edit-bill-banner">
              <span>Editing #{editingSale.receipt_number}</span>
              <button
                type="button"
                onClick={() => {
                  setCart([]);
                  setAmountInputs({});
                  setRateInputs({});
                  setDiscountInput('');
                  setPartialCredit('');
                  setCashGivenInput('');
                  setCustomerId('');
                  setMethod('Cash');
                  onCancelEdit?.();
                }}
              >
                Cancel edit
              </button>
            </div>
          )}
          <div className="cart-top">
            <div>
              <b>Current bill</b>
              <small>{cart.length} item{cart.length === 1 ? '' : 's'}{cart.length ? ` · ${cartQuantityLabel}` : ''}</small>
            </div>
            <div style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
              <button type="button" className="hold-btn" onClick={() => setShowHeld(true)}>
                <PlayCircle size={14} /> Held ({heldBills.length})
              </button>
              <button type="button" className="hold-btn" onClick={holdCurrentBill} disabled={busy || !cart.length}>
                <PauseCircle size={14} /> Hold
              </button>
              <button type="button" className="bill-clear-btn" onClick={() => { setCart([]); setAmountInputs({}); setRateInputs({}); }} title="Clear bill">
                <Trash2 size={15} />
              </button>
            </div>
          </div>
          <div className="pos-bill-hero-total">
            <span>Total payable</span>
            <b>{money(totals.total, currency)}</b>
          </div>
        </div>

        <div className="cart-items">
          {cart.map((line, index) => {
            const mode = resolvedRateMode(line);
            const hasWholesale = Number(line.wholesale_price ?? 0) > 0 || Number(line.secondary_wholesale_price ?? 0) > 0;
            const currentBaseRate = baseRateValue(line);
            const secUnit = lineSecondaryUnit(line);
            const primUnit = linePrimaryUnit(line);
            const showAmountBox = ['kg', 'gram', 'liter', 'milliliter'].includes(line.unit);
            return (
            <div className="cart-line" key={line.id}>
              <span className={`product-art mini ${line.tone}`}>{line.name.slice(0, 1)}</span>
              <div className="line-name"><b>{line.name}</b><small>{cartRateLabel(line)}</small></div>
              <div className="line-controls">
                <div className="quantity">
                  <button type="button" onClick={() => changeQty(index, -1)}><Minus size={13} /></button>
                  <input aria-label={`${line.name} quantity`} type="number" min={['kg','gram','liter','milliliter'].includes(line.unit) ? '0.001' : '1'} step="any" value={line.qty === 0 ? '' : line.qty} onChange={(e) => setQuantity(index, e.target.value)} onBlur={() => validateQuantity(index)} />
                  <button type="button" onClick={() => changeQty(index, 1)}><Plus size={13} /></button>
                </div>
                {secUnit && (
                  <select className="cart-unit" aria-label={`${line.name} unit`} value={line.unit} onChange={(e) => switchUnit(index, e.target.value)}>
                    <option value={primUnit}>{shortUnitLabel(primUnit)}</option>
                    <option value={secUnit}>{shortUnitLabel(secUnit)}</option>
                  </select>
                )}
                {showAmountBox && (
                  <label className="amount-entry" title="Enter rupees to auto-calculate weight/quantity">
                    <span>Rs</span>
                    <input
                      aria-label={`${line.name} amount in rupees`}
                      inputMode="decimal"
                      placeholder="Rs. amount"
                      value={amountInputs[line.id] ?? ''}
                      onChange={(e) => setAmountQuantity(index, e.target.value)}
                    />
                  </label>
                )}
              </div>
              <div className="line-rate-bar">
                <div className="rate-mode-pills">
                  <button
                    type="button"
                    className={`rate-pill ${mode === 'retail' ? 'active-retail' : ''}`}
                    onClick={() => applyRateMode(index, 'retail')}
                    title={line.retail_price !== undefined ? `Use selling rate (${money(line.retail_price, currency)})` : 'Selling rate'}
                  >
                    Selling
                  </button>
                  {hasWholesale && (
                    <button
                      type="button"
                      className={`rate-pill ${mode === 'wholesale' ? 'active-ws' : ''}`}
                      onClick={() => applyRateMode(index, 'wholesale')}
                      title={`Use wholesale rate (${money(Number(line.wholesale_price), currency)})`}
                    >
                      Wholesale
                    </button>
                  )}
                  {mode === 'custom' && <span className="rate-custom-tag">Custom</span>}
                </div>
                <label className="rate-entry" title="Manually change item rate">
                  <span>Rate</span>
                  <input
                    aria-label={`${line.name} unit rate`}
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={rateInputs[line.id] ?? String(currentBaseRate)}
                    onChange={(e) => setManualRate(index, e.target.value)}
                    onBlur={() => commitManualRate(index)}
                  />
                </label>
              </div>
              <b>{money(line.price * line.qty, currency)}</b>
              <button
                type="button"
                onClick={() => {
                  clearAmountKey(line.id);
                  clearRateKey(line.id);
                  setCart((current) => current.filter((_, lineIndex) => lineIndex !== index));
                }}
              >
                <X size={16} />
              </button>
            </div>
            );
          })}
          {!cart.length && <p className="empty-copy">Scan a barcode or tap a product to add it.</p>}
        </div>

        <div className="cart-bottom">
          <div className="customer-row">
            <UserRound size={17} />
            <select
              aria-label="Customer"
              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value);
                if (e.target.value) setShowCustomerBox(false);
              }}
            >
              <option value="">Walk-in customer{customerDraft.name.trim() ? `: ${customerDraft.name.trim()}` : ''}</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}{c.balance > 0 ? ` (Due: ${money(c.balance, currency)})` : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                if (customerId) {
                  setCustomerId('');
                  setShowCustomerBox(true);
                } else {
                  setShowCustomerBox((v) => !v);
                }
              }}
            >
              {customerId ? '+ New' : showCustomerBox ? 'Done' : '+ Name / New'}
            </button>
          </div>

          {!customerId && (showCustomerBox || method === 'Credit') && (
            <div className="walkin-panel">
              <div className="walkin-fields">
                <input
                  placeholder={method === 'Credit' ? 'Customer name (required for credit)' : 'Customer name (for slip or save)'}
                  value={customerDraft.name}
                  onChange={(e) => setCustomerDraft({ ...customerDraft, name: e.target.value })}
                />
                <input
                  placeholder="Phone (optional)"
                  value={customerDraft.phone}
                  onChange={(e) => setCustomerDraft({ ...customerDraft, phone: e.target.value })}
                />
              </div>
              <div className="walkin-actions">
                <label className="check-label" style={{ fontSize: 11, color: '#45546d', fontWeight: 700 }}>
                  <input
                    type="checkbox"
                    checked={method === 'Credit' || saveToKhata}
                    disabled={method === 'Credit'}
                    onChange={(e) => setSaveToKhata(e.target.checked)}
                  />
                  <span>{method === 'Credit' ? 'Saves to Customers (Khata) for credit' : 'Save to Customers (Khata)'}</span>
                </label>
                {(saveToKhata || method === 'Credit') && customerDraft.name.trim() && (
                  <button type="button" className="mini-btn" disabled={busy} onClick={saveCustomerDraft}>
                    Save now
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="discount-row">
            <span>Discount</span>
            <div className="discount-controls">
              <button type="button" className={discountType === 'flat' ? 'chosen' : ''} onClick={() => setDiscountType('flat')}>Rs.</button>
              <button type="button" className={discountType === 'percent' ? 'chosen' : ''} onClick={() => setDiscountType('percent')}>%</button>
              <input
                type="number"
                min="0"
                step="0.01"
                placeholder="0"
                value={discountInput}
                onChange={(e) => setDiscountInput(e.target.value)}
              />
            </div>
          </div>

          <div className="row"><span>Subtotal</span><b>{money(totals.subtotal, currency)}</b></div>
          {totals.discount > 0 && (
            <div className="row discount"><span>Discount</span><b>-{money(totals.discount, currency)}</b></div>
          )}
          {shop?.taxEnabled && (
            <div className="row"><span>Tax ({shop.taxRate}%)</span><b>{money(totals.tax, currency)}</b></div>
          )}
          <div className="grand"><span>Total</span><b>{money(totals.total, currency)}</b></div>

          <div className="pay-methods" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
            {methods.map((item) => (
              <button key={item} type="button" className={method === item ? 'chosen' : ''} onClick={() => setMethod(item)}>{item}</button>
            ))}
          </div>

          {customerId && method !== 'Credit' && (
            <div className="discount-row" style={{ marginBottom: 10 }}>
              <span>Add to credit (optional)</span>
              <input
                type="number"
                min="0"
                max={totals.total}
                step="0.01"
                placeholder="0"
                value={partialCredit}
                onChange={(e) => setPartialCredit(e.target.value)}
                style={{ width: 92, border: '1px solid #e3e8f0', borderRadius: 6, padding: '5px 8px', textAlign: 'right' }}
              />
            </div>
          )}

          {method === 'Cash' && payableNow > 0 && (
            <div className="cash-tender-box">
              <div className="cash-tender-row">
                <span>Client gave (Rs.)</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder={String(payableNow)}
                  value={cashGivenInput}
                  onChange={(e) => setCashGivenInput(e.target.value)}
                />
              </div>
              <div className="cash-chips">
                <button type="button" onClick={() => setCashGivenInput(String(payableNow))}>Exact</button>
                {[100, 500, 1000, 5000].filter((amt) => amt >= payableNow || amt === 500 || amt === 1000).slice(0, 3).map((amt) => (
                  <button key={amt} type="button" onClick={() => setCashGivenInput(String(amt))}>{amt.toLocaleString()}</button>
                ))}
                {cashGivenInput && (
                  <button type="button" onClick={() => setCashGivenInput('')}>Clear</button>
                )}
              </div>
              {cashCalc.cashGiven > 0 && (
                <div className={`cash-change-row ${cashCalc.shortBy > 0 ? 'short' : ''}`}>
                  <span>{cashCalc.shortBy > 0 ? 'Short by' : 'Return change'}</span>
                  <b>{money(cashCalc.shortBy > 0 ? cashCalc.shortBy : cashCalc.changeDue, currency)}</b>
                </div>
              )}
            </div>
          )}

          <button onClick={complete} className="complete" type="button" disabled={busy}>
            <CreditCard size={20} />{' '}
            {busy
              ? 'Saving…'
              : editingSale
                ? `Update #${editingSale.receipt_number}`
                : online
                  ? 'Complete sale'
                  : 'Save offline bill'}{' '}
            <b>{money(totals.total, currency)}</b>
          </button>
        </div>
      </aside>

      {showHeld && (
        <div className="modal" onClick={() => setShowHeld(false)}>
          <div className="scan-modal" style={{ textAlign: 'left', width: 'min(480px,100%)' }} onClick={(e) => e.stopPropagation()}>
            <button className="close" type="button" onClick={() => setShowHeld(false)}><X /></button>
            <h2 style={{ margin: '0 0 12px' }}>Held bills ({heldBills.length})</h2>
            {heldBills.length ? heldBills.map((bill) => (
              <div key={bill.id} className="held-row">
                <div>
                  <b>{bill.label}</b>
                  <small>{new Date(bill.created_at).toLocaleString()}</small>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="green" style={{ padding: '7px 11px', fontSize: 12 }} onClick={() => resumeHeldBill(bill)}>Resume</button>
                  <button type="button" style={{ color: '#d34e4e', fontSize: 12, fontWeight: 700 }} onClick={() => discardHeldBill(bill.id)}>Delete</button>
                </div>
              </div>
            )) : <p className="empty-copy">No held bills right now.</p>}
          </div>
        </div>
      )}

      {quickAdd && (
        <div className="modal" onClick={() => setQuickAdd(null)}>
          <div
            className="scan-modal"
            style={{ textAlign: 'left', width: 'min(520px,100%)', maxHeight: '90vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <button className="close" type="button" onClick={() => setQuickAdd(null)}><X /></button>
            <p className="eyebrow">QUICK ADD PRODUCT</p>
            <h2 style={{ margin: '4px 0 12px' }}>Add to catalogue & bill</h2>
            {quickAddError && <p className="pos-message" style={{ margin: '0 0 12px' }}>{quickAddError}</p>}
            <form className="stack-form" onSubmit={saveQuickProduct}>
              <label>Product name
                <input
                  required
                  autoFocus
                  placeholder="e.g. Rafhan Cornflour 275g"
                  value={quickAdd.name}
                  onChange={(e) => setQuickAdd({ ...quickAdd, name: e.target.value })}
                />
              </label>

              <div className="pos-class-box">
                <div className="pos-class-step">
                  <div className="pos-class-head">
                    <span><b>1</b> Brand <small>(or Loose)</small></span>
                    <button type="button" className="pos-inline-add-btn" onClick={() => { setQuickAddingField('brand'); setQuickInlineDraft(''); }}>+ Add brand</button>
                  </div>
                  <select
                    aria-label="Brand"
                    value={quickAdd.brand}
                    onChange={(e) => setQuickAdd({ ...quickAdd, brand: e.target.value })}
                  >
                    <option value="">No Brand / Loose Item</option>
                    {brandSuggestions.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                  {quickAddingField === 'brand' && (
                    <div className="pos-inline-add-row">
                      <input
                        autoFocus
                        placeholder="New brand (e.g. Rafhan)"
                        value={quickInlineDraft}
                        onChange={(e) => setQuickInlineDraft(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveQuickInlineClassification(); } }}
                      />
                      <button type="button" className="pos-inline-save-btn" onClick={saveQuickInlineClassification}>Save</button>
                      <button type="button" className="pos-inline-cancel-btn" onClick={() => setQuickAddingField(null)}>Cancel</button>
                    </div>
                  )}
                </div>

                <div className="pos-class-step">
                  <div className="pos-class-head">
                    <span><b>2</b> Category</span>
                    <button type="button" className="pos-inline-add-btn" onClick={() => { setQuickAddingField('category'); setQuickInlineDraft(''); }}>+ Add category</button>
                  </div>
                  <select
                    aria-label="Category"
                    value={quickAdd.category_id}
                    onChange={(e) => setQuickAdd({ ...quickAdd, category_id: e.target.value, subcategory_id: '', new_category: '', new_subcategory: '' })}
                  >
                    <option value="">Uncategorised</option>
                    {mainCategories.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
                  </select>
                  {quickAddingField === 'category' && (
                    <div className="pos-inline-add-row">
                      <input
                        autoFocus
                        placeholder="New category (e.g. Custard, Daal)"
                        value={quickInlineDraft}
                        onChange={(e) => setQuickInlineDraft(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveQuickInlineClassification(); } }}
                      />
                      <button type="button" className="pos-inline-save-btn" onClick={saveQuickInlineClassification}>Save</button>
                      <button type="button" className="pos-inline-cancel-btn" onClick={() => setQuickAddingField(null)}>Cancel</button>
                    </div>
                  )}
                </div>

                {quickAdd.category_id && (
                  <div className="pos-class-step">
                    <div className="pos-class-head">
                      <span><b className="opt">3</b> Subcategory <small>(optional)</small></span>
                      <button type="button" className="pos-inline-add-btn" onClick={() => { setQuickAddingField('subcategory'); setQuickInlineDraft(''); }}>+ Add sub</button>
                    </div>
                    <select
                      aria-label="Subcategory"
                      value={quickAdd.subcategory_id}
                      onChange={(e) => setQuickAdd({ ...quickAdd, subcategory_id: e.target.value, new_subcategory: '' })}
                    >
                      <option value="">None (main category only)</option>
                      {quickSubcategories.map((sub) => <option value={sub.id} key={sub.id}>{sub.name}</option>)}
                    </select>
                    {quickAddingField === 'subcategory' && (
                      <div className="pos-inline-add-row">
                        <input
                          autoFocus
                          placeholder="New subcategory (e.g. Daal Chana)"
                          value={quickInlineDraft}
                          onChange={(e) => setQuickInlineDraft(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveQuickInlineClassification(); } }}
                        />
                        <button type="button" className="pos-inline-save-btn" onClick={saveQuickInlineClassification}>Save</button>
                        <button type="button" className="pos-inline-cancel-btn" onClick={() => setQuickAddingField(null)}>Cancel</button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="two-col">
                <label>Sale price (Retail)
                  <input
                    required
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="250"
                    value={quickAdd.sale_price}
                    onChange={(e) => setQuickAdd({ ...quickAdd, sale_price: e.target.value })}
                  />
                </label>
                <label>Wholesale rate
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Optional"
                    value={quickAdd.wholesale_price}
                    onChange={(e) => setQuickAdd({ ...quickAdd, wholesale_price: e.target.value })}
                  />
                </label>
              </div>

              <div className="two-col">
                <label>Purchase price
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0"
                    value={quickAdd.purchase_price}
                    onChange={(e) => setQuickAdd({ ...quickAdd, purchase_price: e.target.value })}
                  />
                </label>
                <label>Expiry date <small style={{ fontWeight: 400, color: '#7c899c' }}>(optional)</small>
                  <input
                    type="date"
                    value={quickAdd.expiry_date}
                    onChange={(e) => setQuickAdd({ ...quickAdd, expiry_date: e.target.value })}
                  />
                </label>
              </div>

              <div className="pos-class-box">
                <div className="two-col">
                  <label>Primary Unit
                    <select
                      value={quickAdd.unit}
                      onChange={(e) => {
                        const nextUnit = e.target.value;
                        const nextSub = quickAdd.secondary_unit === nextUnit ? '' : quickAdd.secondary_unit;
                        const autoMetric = (nextUnit === 'kg' && nextSub === 'gram') || (nextUnit === 'liter' && nextSub === 'milliliter');
                        setQuickAdd({
                          ...quickAdd,
                          unit: nextUnit,
                          secondary_unit: nextSub,
                          unit_conversion: autoMetric ? '1000' : quickAdd.unit_conversion,
                          stock_entry_unit: 'primary',
                        });
                      }}
                    >
                      {PRODUCT_UNITS.map((unit) => <option key={unit}>{unit}</option>)}
                    </select>
                  </label>
                  <label>Secondary Unit <small style={{ fontWeight: 400, color: '#7c899c' }}>(optional)</small>
                    <select
                      value={quickAdd.secondary_unit}
                      onChange={(e) => {
                        const nextSub = e.target.value;
                        const autoMetric = (quickAdd.unit === 'kg' && nextSub === 'gram') || (quickAdd.unit === 'liter' && nextSub === 'milliliter');
                        setQuickAdd({
                          ...quickAdd,
                          secondary_unit: nextSub,
                          unit_conversion: autoMetric ? '1000' : (quickAdd.unit_conversion === '1000' || !quickAdd.unit_conversion ? '12' : quickAdd.unit_conversion),
                          stock_entry_unit: nextSub ? quickAdd.stock_entry_unit : 'primary',
                        });
                      }}
                    >
                      <option value="">None (Single unit)</option>
                      {PRODUCT_UNITS.filter((u) => u !== quickAdd.unit).map((unit) => <option key={unit}>{unit}</option>)}
                    </select>
                  </label>
                </div>

                {quickAdd.secondary_unit && (
                  <>
                    <div className="pos-conv-formula">
                      <span>1 {quickAdd.unit.toUpperCase()} =</span>
                      <input
                        type="number"
                        min="1.0001"
                        step="any"
                        aria-label="Unit conversion rate"
                        value={quickAdd.unit_conversion}
                        onChange={(e) => setQuickAdd({ ...quickAdd, unit_conversion: e.target.value })}
                      />
                      <span>{quickAdd.secondary_unit.toUpperCase()}</span>
                    </div>
                    <div className="pos-conv-presets">
                      {UNIT_CONVERSION_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className={`pos-conv-preset ${Number(quickAdd.unit_conversion) === preset ? 'active' : ''}`}
                          onClick={() => setQuickAdd({ ...quickAdd, unit_conversion: String(preset) })}
                        >
                          1 = {preset}
                        </button>
                      ))}
                    </div>
                    <div className="two-col">
                      <label>Secondary price (per {quickAdd.secondary_unit}, optional)
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder={
                            Number(quickAdd.sale_price) > 0 && Number(quickAdd.unit_conversion) > 1
                              ? `Auto: Rs. ${(Number(quickAdd.sale_price) / Number(quickAdd.unit_conversion)).toFixed(2)}`
                              : `Optional price per ${quickAdd.secondary_unit}`
                          }
                          value={quickAdd.secondary_sale_price}
                          onChange={(e) => setQuickAdd({ ...quickAdd, secondary_sale_price: e.target.value })}
                        />
                      </label>
                      <label>Secondary wholesale (per {quickAdd.secondary_unit}, optional)
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder={
                            Number(quickAdd.wholesale_price) > 0 && Number(quickAdd.unit_conversion) > 1
                              ? `Auto: Rs. ${(Number(quickAdd.wholesale_price) / Number(quickAdd.unit_conversion)).toFixed(2)}`
                              : `Optional WS per ${quickAdd.secondary_unit}`
                          }
                          value={quickAdd.secondary_wholesale_price}
                          onChange={(e) => setQuickAdd({ ...quickAdd, secondary_wholesale_price: e.target.value })}
                        />
                      </label>
                    </div>
                  </>
                )}
              </div>

              <div className="two-col">
                <label>Opening stock
                  {quickAdd.secondary_unit ? (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        required
                        type="number"
                        min="0"
                        step="0.001"
                        style={{ flex: 1, minWidth: 0 }}
                        value={quickAdd.stock_quantity}
                        onChange={(e) => setQuickAdd({ ...quickAdd, stock_quantity: e.target.value })}
                      />
                      <select
                        aria-label="Opening stock unit"
                        style={{ width: 'auto', minWidth: 84 }}
                        value={quickAdd.stock_entry_unit}
                        onChange={(e) => setQuickAdd({ ...quickAdd, stock_entry_unit: e.target.value as 'primary' | 'secondary' })}
                      >
                        <option value="primary">{quickAdd.unit}</option>
                        <option value="secondary">{quickAdd.secondary_unit}</option>
                      </select>
                    </div>
                  ) : (
                    <input
                      required
                      type="number"
                      min="0"
                      step="0.001"
                      value={quickAdd.stock_quantity}
                      onChange={(e) => setQuickAdd({ ...quickAdd, stock_quantity: e.target.value })}
                    />
                  )}
                </label>
                <label>Minimum stock
                  <input
                    type="number"
                    min="0"
                    step="0.001"
                    value={quickAdd.minimum_stock}
                    onChange={(e) => setQuickAdd({ ...quickAdd, minimum_stock: e.target.value })}
                  />
                </label>
              </div>

              <label>
                <span>Barcode <small style={{ fontWeight: 400, color: '#7c899c' }}>(auto-generated if blank)</small></span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder="Scan or leave blank to auto-generate"
                    value={quickAdd.barcode}
                    onChange={(e) => setQuickAdd({ ...quickAdd, barcode: e.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => setQuickAdd({ ...quickAdd, barcode: generateEan13Barcode(products.map((p) => p.barcode)) })}
                    title="Generate EAN-13 barcode"
                    style={{ background: '#edfbf1', color: '#08a83f', padding: '0 12px', borderRadius: 8, fontWeight: 700, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
                  >
                    <Sparkles size={13} /> Auto
                  </button>
                </div>
              </label>

              <label>Product photo (optional)
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setQuickImageFile(e.target.files?.[0] ?? null)}
                />
              </label>

              <button type="submit" className="green wide" disabled={busy}>
                {busy ? 'Saving…' : 'Save & add to bill'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
