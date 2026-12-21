'use client';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, CheckCircle2, Download, Minus, Plus, ReceiptText, RotateCcw, Trash2, TrendingUp, Wallet, X } from 'lucide-react';
import { buildCsv, buildExcelWorkbookXml, downloadTextFile } from '../lib/export';
import { daysAgo, isMetricUnitPair, money, resolveDualUnit, shortUnitLabel, todayIsoDate } from '../lib/format';
import { loadExpenses, loadReturnItemsForSales, loadSaleItems, loadSales, toReceiptItems } from '../lib/shop';
import { summarizeSalesWithReturns, type ReturnItemSummary } from '../lib/sales-summary';
import { supabase } from '../lib/supabase/client';
import type { ReceiptPayload } from '../lib/printer';
import type { Customer, Expense, Product, Sale, SaleItem, ShopContext } from '../lib/types';

export function ReportsPanel({
  shop,
  products,
  customers,
  onOpenReceipt,
  onEditSale,
  onRefreshShop,
}: {
  shop: ShopContext;
  products: Product[];
  customers: Customer[];
  onOpenReceipt: (payload: ReceiptPayload) => void;
  onEditSale: (sale: Sale) => void;
  onRefreshShop: () => Promise<void> | void;
}) {
  const [range, setRange] = useState<'today' | 'day' | '7d' | '30d' | 'custom'>('today');
  const [selectedDay, setSelectedDay] = useState(() => todayIsoDate());
  const [fromDate, setFromDate] = useState(() => daysAgo(6).toISOString().slice(0, 10));
  const [toDate, setToDate] = useState(() => todayIsoDate());
  const [sales, setSales] = useState<Sale[]>([]);
  const [returnItemRows, setReturnItemRows] = useState<ReturnItemSummary[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [billSearch, setBillSearch] = useState('');
  const [expenseForm, setExpenseForm] = useState({ title: '', category: 'Utilities', amount: '', date: todayIsoDate(), note: '' });
  const [returnSale, setReturnSale] = useState<Sale | null>(null);
  const [returnItems, setReturnItems] = useState<SaleItem[]>([]);
  const [returnQty, setReturnQty] = useState<Record<string, string>>({});
  const [refundMethod, setRefundMethod] = useState('Cash');
  const [returnReason, setReturnReason] = useState('');
  const [returnError, setReturnError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const effectiveRange = useMemo(() => {
    const today = todayIsoDate();
    if (range === 'today') return { from: today, to: today };
    if (range === 'day') return { from: selectedDay, to: selectedDay };
    if (range === '7d') return { from: daysAgo(6).toISOString().slice(0, 10), to: today };
    if (range === '30d') return { from: daysAgo(29).toISOString().slice(0, 10), to: today };
    return { from: fromDate, to: toDate };
  }, [range, selectedDay, fromDate, toDate]);

  const load = useCallback(async () => {
    const fromIso = new Date(`${effectiveRange.from}T00:00:00`).toISOString();
    const toIso = new Date(`${effectiveRange.to}T23:59:59.999`).toISOString();
    const [nextSales, nextExpenses] = await Promise.all([
      loadSales(fromIso, toIso, shop.shopId),
      loadExpenses(effectiveRange.from, effectiveRange.to),
    ]);
    setSales(nextSales);
    setExpenses(nextExpenses);
    setReturnItemRows(await loadReturnItemsForSales(nextSales.filter((s) => !s.offline).map((s) => s.id)));
  }, [effectiveRange, shop.shopId]);

  useEffect(() => { load(); }, [load]);

  const summary = useMemo(() => {
    const stats = summarizeSalesWithReturns(sales, returnItemRows);
    const totalExpenses = expenses.reduce((s, row) => s + row.amount, 0);
    const netProfit = Math.round((stats.netProfit - totalExpenses) * 100) / 100;
    const byMethod = new Map<string, number>();
    for (const s of sales) {
      const net = Math.max(0, s.total - s.returned_amount);
      if (net > 0 || s.status !== 'returned') {
        byMethod.set(s.payment_method, (byMethod.get(s.payment_method) ?? 0) + net);
      }
    }
    return { ...stats, totalExpenses, netProfit, byMethod };
  }, [sales, returnItemRows, expenses]);

  const filteredSales = useMemo(() => {
    const needle = billSearch.trim().toLowerCase();
    if (!needle) return sales;
    return sales.filter((s) => `${s.receipt_number} ${s.payment_method} ${s.status}`.toLowerCase().includes(needle));
  }, [sales, billSearch]);

  async function addExpense(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setMessage('');
    const { error } = await supabase.from('expenses').insert({
      shop_id: shop.shopId,
      title: expenseForm.title.trim(),
      category: expenseForm.category,
      amount: Number(expenseForm.amount),
      expense_date: expenseForm.date,
      note: expenseForm.note.trim() || null,
    });
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    setExpenseForm({ title: '', category: 'Utilities', amount: '', date: todayIsoDate(), note: '' });
    setMessage('Expense recorded.');
    await load();
  }

  async function deleteExpense(id: string) {
    if (!supabase || !confirm('Delete this expense entry?')) return;
    await supabase.from('expenses').delete().eq('id', id);
    await load();
  }

  async function viewReceipt(sale: Sale) {
    if (sale.offline && sale.items) {
      const customer = customers.find((c) => c.id === sale.customer_id);
      onOpenReceipt({
        shop,
        sale,
        items: sale.items.map((i) => ({
          name: i.product_name,
          qty: i.display_qty ?? i.quantity,
          unit: i.display_unit ?? products.find((p) => p.id === i.product_id)?.unit,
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
    onOpenReceipt({
      shop,
      sale,
      items: toReceiptItems(items, products),
      customerName: sale.customerName ?? customer?.name ?? null,
      customerPhone: sale.customerPhone ?? customer?.phone ?? null,
      cashGiven: sale.cashGiven,
      changeDue: sale.changeDue,
    });
  }

  const resolvedReturnRows = useMemo(() => {
    const billRatio = returnSale && returnSale.subtotal > 0
      ? Math.max(0, returnSale.total / returnSale.subtotal)
      : 1;
    return returnItems.map((item) => {
      const product = products.find((p) => p.id === item.product_id);
      const dual = product ? resolveDualUnit(product) : null;
      const hasDisplay = Boolean(item.display_qty && item.display_unit && item.display_unit_price != null);
      const isDiscreteSec = Boolean(
        hasDisplay && dual && item.display_unit === dual.secondaryUnit
        && !isMetricUnitPair(dual.primaryUnit, dual.secondaryUnit),
      );
      const conv = isDiscreteSec && dual ? dual.conversion : 1;
      const soldDisplay = hasDisplay ? Number(item.display_qty) : item.quantity;
      const returnedPrimary = item.returned_qty ?? 0;
      const returnedDisplay = isDiscreteSec
        ? Math.round(returnedPrimary * conv * 1000) / 1000
        : Math.round(returnedPrimary * 1000) / 1000;
      const leftPrimary = Math.max(0, item.quantity - returnedPrimary);
      const leftDisplay = isDiscreteSec
        ? Math.max(0, Math.round((soldDisplay - returnedDisplay) * 1000) / 1000)
        : Math.max(0, Math.round(leftPrimary * 1000) / 1000);
      const unitLabel = shortUnitLabel(hasDisplay ? item.display_unit! : (product?.unit ?? ''));
      const displayPrice = hasDisplay ? Number(item.display_unit_price) : item.unit_price;
      const isMetric = ['kg', 'liter', 'gram', 'milliliter'].includes(hasDisplay ? item.display_unit! : (product?.unit ?? ''));
      const rawVal = returnQty[item.id] ?? '0';
      const parsedQty = Number(rawVal);
      const selectedDisplay = Number.isFinite(parsedQty) && parsedQty > 0
        ? Math.min(leftDisplay, parsedQty)
        : 0;
      const selectedPrimary = selectedDisplay <= 0
        ? 0
        : Math.abs(selectedDisplay - leftDisplay) < 0.0005
          ? leftPrimary
          : (isDiscreteSec ? Number((selectedDisplay / conv).toFixed(6)) : selectedDisplay);
      const lineRefund = Math.round(item.unit_price * selectedPrimary * billRatio * 100) / 100;
      return {
        item,
        unitLabel,
        displayPrice,
        soldDisplay,
        returnedDisplay,
        leftDisplay,
        leftPrimary,
        isMetric,
        rawVal,
        selectedDisplay,
        selectedPrimary,
        lineRefund,
      };
    });
  }, [returnItems, returnQty, returnSale, products]);

  const returnSummary = useMemo(() => {
    const returnableCount = resolvedReturnRows.filter((r) => r.leftDisplay > 0).length;
    const selectedCount = resolvedReturnRows.filter((r) => r.selectedDisplay > 0).length;
    const allSelected = returnableCount > 0 && resolvedReturnRows
      .filter((r) => r.leftDisplay > 0)
      .every((r) => Math.abs(r.selectedDisplay - r.leftDisplay) < 0.0005);
    const rawRefund = resolvedReturnRows.reduce((s, r) => s + r.lineRefund, 0);
    const maxBillRefund = returnSale ? Math.max(0, returnSale.total - returnSale.returned_amount) : rawRefund;
    const totalRefund = Math.min(maxBillRefund, Math.round(rawRefund * 100) / 100);
    return { returnableCount, selectedCount, allSelected, totalRefund, maxBillRefund };
  }, [resolvedReturnRows, returnSale]);

  async function openReturn(sale: Sale) {
    setReturnSale(sale);
    setReturnError('');
    setReturnItems([]);
    const items = await loadSaleItems(sale.id);
    setReturnItems(items);
    const defaults: Record<string, string> = {};
    for (const item of items) {
      defaults[item.id] = '0';
    }
    setReturnQty(defaults);
    setRefundMethod(sale.credit_amount > 0 && sale.customer_id ? 'Credit Adjustment' : 'Cash');
    setReturnReason('');
  }

  function setLineReturnQty(itemId: string, nextDisplay: number, maxDisplay: number) {
    setReturnError('');
    const clamped = Math.max(0, Math.min(maxDisplay, Number(nextDisplay.toFixed(3))));
    setReturnQty((prev) => ({ ...prev, [itemId]: clamped === 0 ? '0' : String(clamped) }));
  }

  async function submitReturn(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !returnSale) return;
    const payloadItems = resolvedReturnRows
      .filter((r) => r.selectedPrimary > 0)
      .map((r) => ({ sale_item_id: r.item.id, quantity: r.selectedPrimary }));
    if (!payloadItems.length) {
      setReturnError('Choose at least 1 item above to return.');
      return;
    }
    setBusy(true);
    setReturnError('');
    const { error } = await supabase.rpc('process_sale_return', {
      p_sale_id: returnSale.id,
      p_items: payloadItems,
      p_refund_method: refundMethod,
      p_reason: returnReason.trim() || null,
    });
    setBusy(false);
    if (error) {
      setReturnError(error.message);
      return;
    }
    setReturnSale(null);
    setMessage('Return processed. Stock and sale totals updated.');
    await Promise.all([load(), onRefreshShop()]);
  }

  function exportExcel() {
    const xml = buildExcelWorkbookXml([
      {
        name: 'Sales',
        headers: ['Receipt #', 'Date', 'Payment', 'Subtotal', 'Discount', 'Tax', 'Total', 'Returned', 'Profit', 'Status'],
        rows: sales.map((s) => [
          s.receipt_number,
          new Date(s.created_at).toLocaleString(),
          s.payment_method,
          s.subtotal,
          s.discount,
          s.tax,
          s.total,
          s.returned_amount,
          s.profit,
          s.status,
        ]),
      },
      {
        name: 'Expenses',
        headers: ['Date', 'Title', 'Category', 'Amount', 'Note'],
        rows: expenses.map((e) => [e.expense_date, e.title, e.category, e.amount, e.note ?? '']),
      },
      {
        name: 'Inventory',
        headers: ['Product', 'Category', 'Barcode', 'Unit', 'Sale Price', 'Purchase Price', 'Stock', 'Min Stock'],
        rows: products.map((p) => [
          p.name,
          p.category_name ?? 'Uncategorised',
          p.barcode ?? '',
          p.unit,
          p.sale_price,
          p.purchase_price,
          p.stock_quantity,
          p.minimum_stock,
        ]),
      },
    ]);
    downloadTextFile(`framex-report-${effectiveRange.from}-to-${effectiveRange.to}.xls`, xml, 'application/vnd.ms-excel');
  }

  function exportSalesCsv() {
    const csv = buildCsv(
      ['Receipt #', 'Date', 'Payment', 'Subtotal', 'Discount', 'Tax', 'Total', 'Returned', 'Profit', 'Status'],
      sales.map((s) => [
        s.receipt_number,
        new Date(s.created_at).toLocaleString(),
        s.payment_method,
        s.subtotal,
        s.discount,
        s.tax,
        s.total,
        s.returned_amount,
        s.profit,
        s.status,
      ]),
    );
    downloadTextFile(`framex-sales-${effectiveRange.from}-to-${effectiveRange.to}.csv`, csv, 'text/csv;charset=utf-8');
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div className="report-toolbar">
        <div className="range-pills">
          {(['today', 'day', '7d', '30d', 'custom'] as const).map((r) => (
            <button key={r} type="button" className={range === r ? 'chosen' : ''} onClick={() => setRange(r)}>
              {r === 'today' ? 'Today' : r === 'day' ? 'Selected day' : r === '7d' ? 'Last 7 days' : r === '30d' ? 'Last 30 days' : 'Custom'}
            </button>
          ))}
          {range === 'day' && (
            <input type="date" aria-label="Selected day" value={selectedDay} onChange={(e) => setSelectedDay(e.target.value)} />
          )}
          {range === 'custom' && (
            <>
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="bt-btn" onClick={exportSalesCsv}><Download size={15} /> CSV</button>
          <button type="button" className="green" onClick={exportExcel}><Download size={15} /> Export Excel</button>
        </div>
      </div>

      {message && <p className="pos-message">{message}</p>}

      <div className="dash-hero-card">
        <div className="dash-hero-top">
          <div className="dash-hero-main">
            <h2>{range === 'today' ? 'Today’s Report' : range === '7d' ? 'Last 7 Days' : range === '30d' ? 'Last 30 Days' : effectiveRange.from === effectiveRange.to ? effectiveRange.from : `${effectiveRange.from} → ${effectiveRange.to}`}</h2>
            <p className="dash-hero-date">Sales, profit, returns &amp; expenses summary</p>
            <span className="dash-hero-pill">Net sales</span>
            <strong className="dash-hero-amount">{money(summary.netSales, shop.currency)}</strong>
            <span className="dash-hero-avg">{summary.activeBills} active orders · {expenses.length} expense entries</span>
          </div>
          <div className="dash-hero-art" aria-hidden="true">
            <svg viewBox="0 0 180 140" fill="none">
              <rect x="34" y="24" width="112" height="92" rx="14" fill="rgba(255,255,255,0.16)" />
              <rect x="52" y="76" width="16" height="28" rx="4" fill="rgba(255,255,255,0.34)" />
              <rect x="76" y="58" width="16" height="46" rx="4" fill="rgba(255,255,255,0.38)" />
              <rect x="100" y="42" width="16" height="62" rx="4" fill="rgba(255,255,255,0.45)" />
              <circle cx="132" cy="40" r="14" fill="rgba(255,255,255,0.25)" />
            </svg>
          </div>
        </div>
        <div className="hero-mini-grid">
          <div className="hero-mini-stat">
            <span className="hero-mini-ico"><TrendingUp size={16} /></span>
            <div><small>Gross profit</small><b>{money(summary.netProfit + summary.totalExpenses, shop.currency)}</b></div>
          </div>
          <div className="hero-mini-stat">
            <span className="hero-mini-ico"><BarChart3 size={16} /></span>
            <div><small>Net profit</small><b>{money(summary.netProfit, shop.currency)}</b></div>
          </div>
          <div className="hero-mini-stat">
            <span className="hero-mini-ico"><RotateCcw size={16} /></span>
            <div><small>Returns ({summary.returnedOrders + summary.partialReturnedOrders})</small><b>{money(summary.totalReturns, shop.currency)}</b></div>
          </div>
          <div className="hero-mini-stat">
            <span className="hero-mini-ico"><Wallet size={16} /></span>
            <div><small>Expenses</small><b>{money(summary.totalExpenses, shop.currency)}</b></div>
          </div>
        </div>
      </div>

      <div className="panel-split">
        <section className="table-card">
          <div className="card-title" style={{ marginBottom: 12 }}>
            <div><b>Sales & Returns</b><small>Click receipt to print, or process a return</small></div>
            <input className="inline-search" value={billSearch} onChange={(e) => setBillSearch(e.target.value)} placeholder="Search receipt #…" />
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
            {[...summary.byMethod.entries()].map(([m, amt]) => (
              <span key={m} className="method-pill">{m}: <b>{money(amt, shop.currency)}</b></span>
            ))}
          </div>
          <div className="report-bills-scroll">
          {filteredSales.length ? filteredSales.map((s) => (
            <div key={s.id} className="report-bill report-card-row">
              <div className="report-card-main">
                <span className={`alert-icon ${s.status === 'returned' ? 'red' : 'blue'}`}>
                  {s.status === 'returned' ? <RotateCcw size={15} /> : <ReceiptText size={15} />}
                </span>
                <div className="report-card-info">
                  <b className="report-receipt-no">#{s.receipt_number}</b>
                  <small>{new Date(s.created_at).toLocaleString()} · {s.payment_method}{s.offline ? ' · Offline (pending sync)' : s.status !== 'completed' ? ` · ${s.status}` : ''}</small>
                </div>
                <b className="report-card-amt">{money(s.total - s.returned_amount, shop.currency)}</b>
              </div>
              <div className="report-card-actions">
                <button type="button" className="mini-btn" onClick={() => viewReceipt(s)}><ReceiptText size={14} /> Receipt</button>
                {!s.offline && s.status !== 'returned' && (s.returned_amount ?? 0) <= 0 && (
                  <button type="button" className="mini-btn" onClick={() => onEditSale(s)}>Edit</button>
                )}
                {!s.offline && s.status !== 'returned' && (
                  <button type="button" className="mini-btn warn" onClick={() => openReturn(s)}><RotateCcw size={14} /> Return</button>
                )}
              </div>
            </div>
          )) : <p className="empty-copy">No bills found for {effectiveRange.from === effectiveRange.to ? effectiveRange.from : 'this date range'}.</p>}
          </div>
        </section>

        <section className="table-card">
          <div className="card-title" style={{ marginBottom: 12 }}>
            <div><b>Shop Expenses</b><small>Rent, electricity, salaries, supplies</small></div>
          </div>
          <form className="stack-form" onSubmit={addExpense} style={{ marginBottom: 16 }}>
            <input required placeholder="Expense title (e.g. Electricity bill)" value={expenseForm.title} onChange={(e) => setExpenseForm({ ...expenseForm, title: e.target.value })} />
            <div className="two-col">
              <select value={expenseForm.category} onChange={(e) => setExpenseForm({ ...expenseForm, category: e.target.value })}>
                <option>Utilities</option>
                <option>Rent</option>
                <option>Salaries</option>
                <option>Transport</option>
                <option>Supplies</option>
                <option>General</option>
              </select>
              <input required type="number" min="0" step="0.01" placeholder="Amount" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} />
            </div>
            <div className="two-col">
              <input type="date" value={expenseForm.date} onChange={(e) => setExpenseForm({ ...expenseForm, date: e.target.value })} />
              <input placeholder="Note (optional)" value={expenseForm.note} onChange={(e) => setExpenseForm({ ...expenseForm, note: e.target.value })} />
            </div>
            <button type="submit" className="green" disabled={busy}>Add expense</button>
          </form>
          <div className="report-bills-scroll" style={{ maxHeight: 260 }}>
          {expenses.length ? expenses.map((ex) => (
            <div key={ex.id} className="report-bill report-card-row">
              <div className="report-card-main">
                <span className="alert-icon orange"><Wallet size={15} /></span>
                <div className="report-card-info">
                  <b>{ex.title}</b>
                  <small>{ex.expense_date} · {ex.category}{ex.note ? ` · ${ex.note}` : ''}</small>
                </div>
                <b className="report-card-amt">{money(ex.amount, shop.currency)}</b>
                <button type="button" onClick={() => deleteExpense(ex.id)} style={{ color: '#c84545', flexShrink: 0 }}><Trash2 size={15} /></button>
              </div>
            </div>
          )) : <p className="empty-copy">No expenses recorded in this period.</p>}
          </div>
        </section>
      </div>

      {returnSale && (
        <div className="modal" onClick={() => setReturnSale(null)}>
          <div className="scan-modal return-modal" onClick={(e) => e.stopPropagation()}>
            <button className="close" type="button" aria-label="Close return panel" onClick={() => setReturnSale(null)}><X size={18} /></button>

            <div className="return-modal-head">
              <span className="return-head-ico"><RotateCcw size={20} /></span>
              <div>
                <div className="return-title-row">
                  <h2>Process Return</h2>
                  <span className="return-receipt-pill">#{returnSale.receipt_number}</span>
                </div>
                <p>
                  Bill: <b>{money(returnSale.total, shop.currency)}</b>
                  {returnSale.returned_amount > 0 && <> · Left: <b>{money(returnSummary.maxBillRefund, shop.currency)}</b></>}
                  {' · '}Items return straight to stock.
                </p>
              </div>
            </div>

            <form className="return-form" onSubmit={submitReturn}>
              <div className="return-toolbar">
                <span>
                  {returnSummary.selectedCount > 0
                    ? `${returnSummary.selectedCount} item${returnSummary.selectedCount === 1 ? '' : 's'} selected to return`
                    : returnSummary.returnableCount > 0
                      ? 'Choose which items the customer returned'
                      : 'All items on this bill were already returned'}
                </span>
                {returnSummary.returnableCount > 0 && (
                  <div className="return-toolbar-btns">
                    <button
                      type="button"
                      className={`return-quick-btn ${returnSummary.allSelected ? 'active' : ''}`}
                      onClick={() => {
                        setReturnError('');
                        setReturnQty(Object.fromEntries(
                          resolvedReturnRows.map((r) => [r.item.id, String(r.leftDisplay)]),
                        ));
                      }}
                    >
                      Return all left
                    </button>
                    {returnSummary.selectedCount > 0 && (
                      <button
                        type="button"
                        className="return-quick-btn clear"
                        onClick={() => {
                          setReturnError('');
                          setReturnQty(Object.fromEntries(resolvedReturnRows.map((r) => [r.item.id, '0'])));
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="return-items-list">
                {resolvedReturnRows.map((row) => {
                  const { item, unitLabel, displayPrice, soldDisplay, returnedDisplay, leftDisplay, isMetric, rawVal, selectedDisplay, lineRefund } = row;
                  const unitSuffix = unitLabel ? ` ${unitLabel}` : '';
                  const stepSize = isMetric ? 0.5 : 1;

                  if (leftDisplay <= 0) {
                    return (
                      <div key={item.id} className="return-card is-done">
                        <div className="return-card-info">
                          <b>{item.product_name}</b>
                          <small>Sold: {soldDisplay}{unitSuffix} · {money(displayPrice, shop.currency)}{unitLabel ? `/${unitLabel}` : ''}</small>
                        </div>
                        <span className="return-done-pill">
                          <CheckCircle2 size={14} /> Already returned ({returnedDisplay}{unitSuffix})
                        </span>
                      </div>
                    );
                  }

                  const atMax = Math.abs(selectedDisplay - leftDisplay) < 0.0005;
                  return (
                    <div key={item.id} className={`return-card ${selectedDisplay > 0 ? 'is-selected' : ''}`}>
                      <div className="return-card-info">
                        <b>{item.product_name}</b>
                        <div className="return-meta-tags">
                          <span>Sold: {soldDisplay}{unitSuffix}</span>
                          <span>{money(displayPrice, shop.currency)}{unitLabel ? `/${unitLabel}` : ''}</span>
                          {returnedDisplay > 0 && <span className="warn">Returned: {returnedDisplay}</span>}
                          <span className="left">Max return: {leftDisplay}{unitSuffix}</span>
                        </div>
                      </div>
                      <div className="return-card-ctrl">
                        <div className="return-ctrl-row">
                          <div className="return-stepper">
                            <button
                              type="button"
                              aria-label={`Decrease ${item.product_name} return`}
                              disabled={selectedDisplay <= 0}
                              onClick={() => setLineReturnQty(item.id, selectedDisplay - stepSize, leftDisplay)}
                            >
                              <Minus size={14} />
                            </button>
                            <input
                              aria-label={`${item.product_name} return quantity`}
                              type="number"
                              min="0"
                              max={leftDisplay}
                              step="any"
                              value={rawVal}
                              onChange={(e) => {
                                setReturnError('');
                                const next = e.target.value;
                                if (next === '') {
                                  setReturnQty((prev) => ({ ...prev, [item.id]: '' }));
                                  return;
                                }
                                const num = Number(next);
                                if (!Number.isFinite(num) || num < 0) return;
                                setReturnQty((prev) => ({ ...prev, [item.id]: String(Math.min(leftDisplay, num)) }));
                              }}
                              onBlur={() => {
                                if (!rawVal.trim()) setReturnQty((prev) => ({ ...prev, [item.id]: '0' }));
                              }}
                            />
                            <button
                              type="button"
                              aria-label={`Increase ${item.product_name} return`}
                              disabled={atMax}
                              onClick={() => setLineReturnQty(item.id, selectedDisplay + stepSize, leftDisplay)}
                            >
                              <Plus size={14} />
                            </button>
                          </div>
                          <button
                            type="button"
                            className={`return-max-btn ${atMax ? 'active' : ''}`}
                            onClick={() => setLineReturnQty(item.id, atMax ? 0 : leftDisplay, leftDisplay)}
                          >
                            {atMax ? 'All ✓' : 'Max'}
                          </button>
                        </div>
                        <small className={`return-line-refund ${selectedDisplay > 0 ? 'active' : ''}`}>
                          {selectedDisplay > 0
                            ? `Refund: ${money(lineRefund, shop.currency)}`
                            : `Tap + or Max to return${unitSuffix}`}
                        </small>
                      </div>
                    </div>
                  );
                })}
                {!returnItems.length && <p className="empty-copy">Loading bill items…</p>}
              </div>

              <div className={`return-summary-box ${returnSummary.totalRefund > 0 ? 'active' : ''}`}>
                <div>
                  <small>Total refund to customer</small>
                  <b>
                    {refundMethod === 'Credit Adjustment'
                      ? 'Deducted from customer Khata balance'
                      : `Give ${money(returnSummary.totalRefund, shop.currency)} back via ${refundMethod}`}
                  </b>
                  {returnSale.discount > 0 && <small className="note">Proportional bill discount applied</small>}
                </div>
                <strong className="return-total-amt">{money(returnSummary.totalRefund, shop.currency)}</strong>
              </div>

              <div className="two-col">
                <label>How are you refunding?
                  <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)}>
                    <option value="Cash">Cash</option>
                    <option value="JazzCash">JazzCash</option>
                    <option value="Card">Card</option>
                    {returnSale.customer_id && <option value="Credit Adjustment">Credit Adjustment (Reduce Khata)</option>}
                  </select>
                </label>
                <label>Reason (optional)
                  <input value={returnReason} onChange={(e) => setReturnReason(e.target.value)} placeholder="Damaged / expired / changed mind" />
                </label>
              </div>

              {returnError && <p className="return-error">{returnError}</p>}

              <button
                type="submit"
                className="green wide"
                disabled={busy || returnSummary.selectedCount === 0}
              >
                {busy
                  ? 'Processing return…'
                  : returnSummary.selectedCount === 0
                    ? 'Select items above to return'
                    : `Confirm Return · ${money(returnSummary.totalRefund, shop.currency)}`}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
