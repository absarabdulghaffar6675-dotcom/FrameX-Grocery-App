'use client';
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Clock,
  PackagePlus,
  Plus,
  ReceiptText,
  RotateCcw,
  ScanLine,
  ShoppingBag,
  ShoppingCart,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { localIsoDate, money, productTone } from '../lib/format';
import type { DashboardData, Sale } from '../lib/types';

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function DashboardPanel({
  data,
  currency = 'PKR',
  onOpenProducts,
  onOpenInventory,
  onOpenReports,
  onOpenPos,
  onOpenBill,
}: {
  data: DashboardData;
  currency?: string;
  onOpenProducts: () => void;
  onOpenInventory: () => void;
  onOpenReports?: () => void;
  onOpenPos?: () => void;
  onOpenBill?: (sale: Sale) => void;
}) {
  const [todayDateLabel, setTodayDateLabel] = useState('');

  useEffect(() => {
    setTodayDateLabel(
      new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
    );
  }, []);

  const maxBar = Math.max(...data.weekBars, 1);
  const activeWeekDays = data.weekBars.filter((v) => v > 0).length || 1;
  const dailyAvg = data.weekSales / activeWeekDays;
  const avgSale = data.todayBills > 0 ? data.todaySales / data.todayBills : 0;
  const change = data.yesterdaySales === 0
    ? (data.todaySales > 0 ? '+100%' : '0%')
    : `${data.todaySales >= data.yesterdaySales ? '+' : ''}${(((data.todaySales - data.yesterdaySales) / data.yesterdaySales) * 100).toFixed(1)}%`;

  const labels = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (6 - index));
    return `${days[(date.getDay() + 6) % 7]} ${date.getDate()}`;
  });

  const todayIso = localIsoDate();
  const expiredCount = data.expiringBatches.filter((b) => b.expiry_date && b.expiry_date <= todayIso).length;

  return (
    <div className="dash-shell">
      <section className="dash-hero-card">
        <div className="dash-hero-top">
          <div className="dash-hero-main">
            <h2>Today</h2>
            <p className="dash-hero-date">{todayDateLabel || 'Live shop overview'}</p>
            <span className="dash-hero-pill">Total sales</span>
            <strong className="dash-hero-amount">{money(data.todaySales, currency)}</strong>
            <span className="dash-hero-avg">
              Avg bill {money(avgSale, currency)} · {change} vs yesterday
            </span>
          </div>

          <div className="dash-hero-art" aria-hidden="true">
            <svg viewBox="0 0 180 140" fill="none">
              <path d="M22 36c0-7 6-12 14-12 3-7 12-10 20-6 5-4 13-2 15 4 6 1 10 6 10 12H22Z" fill="rgba(255,255,255,0.16)" />
              <path d="M126 24c0-5 5-9 11-9 3-5 10-7 15-4 4-3 10-1 11 4 4 1 7 4 7 9h-44Z" fill="rgba(255,255,255,0.14)" />
              <rect x="64" y="48" width="96" height="72" rx="10" fill="rgba(255,255,255,0.18)" />
              <path d="M58 48h108l-7 19H65l-7-19Z" fill="rgba(255,255,255,0.34)" />
              <rect x="78" y="75" width="32" height="24" rx="5" fill="rgba(255,255,255,0.26)" />
              <rect x="118" y="75" width="26" height="45" rx="5" fill="rgba(255,255,255,0.28)" />
              <circle cx="42" cy="88" r="14" fill="rgba(255,255,255,0.18)" />
              <rect x="40" y="96" width="4" height="24" rx="2" fill="rgba(255,255,255,0.26)" />
              <circle cx="24" cy="96" r="10" fill="rgba(255,255,255,0.14)" />
              <rect x="23" y="102" width="3" height="18" rx="1.5" fill="rgba(255,255,255,0.22)" />
            </svg>
          </div>
        </div>

        <div className="hero-mini-grid">
          <div className="hero-mini-stat">
            <span className="hero-mini-ico"><Wallet size={16} /></span>
            <div>
              <small>Profit</small>
              <b>{money(data.todayProfit, currency)}</b>
            </div>
          </div>
          <div className="hero-mini-stat">
            <span className="hero-mini-ico"><ShoppingCart size={16} /></span>
            <div>
              <small>Items</small>
              <b>{Number(Number(data.todayItems || 0).toFixed(3))}</b>
            </div>
          </div>
          <div className="hero-mini-stat">
            <span className="hero-mini-ico"><ShoppingBag size={16} /></span>
            <div>
              <small>Orders</small>
              <b>{data.todayBills}</b>
            </div>
          </div>
          <div className="hero-mini-stat">
            <span className="hero-mini-ico"><RotateCcw size={16} /></span>
            <div>
              <small>Returns</small>
              <b>{money(data.todayReturns, currency)}</b>
            </div>
          </div>
        </div>
      </section>

      <section className="quick-actions-wrap">
        <b className="quick-actions-heading">Quick actions</b>
        <div className="quick-actions-grid">
          <button type="button" className="quick-action-tile" onClick={onOpenPos ?? onOpenProducts}>
            <span><ScanLine size={20} /></span>
            <small>Scan</small>
          </button>
          <button type="button" className="quick-action-tile" onClick={onOpenProducts}>
            <span><PackagePlus size={20} /></span>
            <small>Add Product</small>
          </button>
          <button type="button" className="quick-action-tile" onClick={onOpenInventory}>
            <span><ShoppingBag size={20} /></span>
            <small>Restock</small>
          </button>
          <button type="button" className="quick-action-tile" onClick={onOpenReports ?? onOpenInventory}>
            <span><BarChart3 size={20} /></span>
            <small>Reports</small>
          </button>
        </div>
      </section>

      <div className="dash-grid">
        <section className="chart-card premium-card">
          <div className="card-title">
            <div>
              <b>Sales overview</b>
              <small>Last 7 days net revenue</small>
            </div>
            <span className="avg-badge">Avg {money(dailyAvg, currency)} / day</span>
          </div>
          <div className="chart-summary">
            <b>{money(data.weekSales, currency)}</b>
            <span><TrendingUp size={15} /> 7-day total</span>
          </div>
          <div className="chart">
            <div className="bars">
              {data.weekBars.map((value, index) => (
                <div className="bar-col" key={index} title={`${labels[index]}: ${money(value, currency)}`}>
                  {value > 0 && <em className="bar-val">{money(value, currency).replace('Rs. ', '')}</em>}
                  <i
                    className={value === 0 ? 'zero-bar' : index === 6 ? 'today-bar' : ''}
                    style={{ height: value === 0 ? '0%' : `${Math.max(6, (value / maxBar) * 100)}%` }}
                  />
                </div>
              ))}
            </div>
            <div className="days">{labels.map((day, idx) => <span key={`${day}-${idx}`}>{day}</span>)}</div>
          </div>
        </section>

        <section className="alerts premium-card">
          <div className="card-title">
            <div><b>Needs attention</b><small>Stock &amp; expiry watch</small></div>
            <button type="button" onClick={onOpenProducts}>All products</button>
          </div>

          <button type="button" className="alert premium-alert action-row-card" onClick={onOpenInventory}>
            <span className={`alert-icon ${data.lowStock.length ? 'orange' : 'blue'}`}>
              <AlertTriangle size={16} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{data.lowStock.length} product{data.lowStock.length === 1 ? '' : 's'} low in stock</b>
              <small>{data.lowStock[0] ? `${data.lowStock[0].name} (${data.lowStock[0].stock_quantity} left)` : 'All products are above minimum stock'}</small>
            </div>
            <span className="round-plus-btn"><Plus size={15} /></span>
          </button>

          {data.lowStock.length > 0 && (
            <div className="low-stock-chips">
              {data.lowStock.slice(0, 3).map((item) => (
                <button key={item.id} type="button" onClick={onOpenInventory}>
                  {item.name} · <b>{item.stock_quantity} {item.unit}</b>
                </button>
              ))}
            </div>
          )}

          <button type="button" className="alert premium-alert action-row-card" onClick={onOpenInventory}>
            <span className={`alert-icon ${expiredCount ? 'red' : data.expiringBatches.length ? 'orange' : 'blue'}`}>
              <Clock size={16} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{data.expiringBatches.length} batch{data.expiringBatches.length === 1 ? '' : 'es'} expiring within 30 days</b>
              <small>
                {data.expiringBatches[0]
                  ? `${data.expiringBatches[0].product_name} (${data.expiringBatches[0].expiry_date})`
                  : 'No expiring batches recorded'}
              </small>
            </div>
            <span className="round-plus-btn"><Plus size={15} /></span>
          </button>
        </section>
      </div>

      <div className="dash-grid lower">
        <section className="table-card premium-card">
          <div className="card-title">
            <div><b>Top selling products</b><small>Last 7 days (net of returns)</small></div>
            <button type="button" onClick={onOpenProducts}>Catalogue</button>
          </div>
          {data.topProducts.length ? data.topProducts.map((item, index) => (
            <div className="rank premium-rank" key={item.name}>
              <span className={`rank-num rank-${index + 1}`}>{index + 1}</span>
              <span className={`product-art mini ${productTone(item.name)}`}>{item.name[0]}</span>
              <span className="rank-name">{item.name}</span>
              <em>{item.sold} sold</em>
              <b>{money(item.revenue, currency)}</b>
            </div>
          )) : <p className="empty-copy">No sales in the last 7 days yet.</p>}
        </section>

        <section className="table-card premium-card">
          <div className="card-title">
            <div><b>Today&apos;s receipts</b><small>Scroll vertically to view every bill · tap to open</small></div>
            {onOpenReports && <button type="button" onClick={onOpenReports}>All history</button>}
          </div>
          {data.recentBills.length ? (
            <div className="bill-slider">
              {data.recentBills.map((bill) => (
                <button type="button" className="bill bill-btn" key={bill.id} onClick={() => onOpenBill?.(bill)}>
                  <span className="receipt">{bill.status === 'returned' ? <RotateCcw size={15} /> : <ReceiptText size={15} />}</span>
                  <span>
                    <b>#{bill.receipt_number}</b>
                    <small>
                      {new Date(bill.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      {bill.offline ? ' · Offline (pending sync)' : bill.status !== 'completed' ? ` · ${bill.status === 'returned' ? 'Returned' : 'Partial return'}` : ''}
                    </small>
                  </span>
                  <em>{bill.payment_method}</em>
                  <b>{money(Math.max(0, bill.total - bill.returned_amount), currency)}</b>
                </button>
              ))}
            </div>
          ) : <p className="empty-copy">Today&apos;s completed bills will show here.</p>}
        </section>
      </div>
    </div>
  );
}
