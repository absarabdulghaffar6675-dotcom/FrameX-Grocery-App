'use client';
import { ArrowUpRight, BarChart3, ChevronRight, PackagePlus, RotateCcw, ShoppingBag, TrendingUp, AlertTriangle, Clock } from 'lucide-react';
import { money, productTone } from '../lib/format';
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
  const maxBar = Math.max(...data.weekBars, 1);
  const activeWeekDays = data.weekBars.filter((v) => v > 0).length || 1;
  const dailyAvg = data.weekSales / activeWeekDays;
  const change = data.yesterdaySales === 0
    ? (data.todaySales > 0 ? '+100%' : '0%')
    : `${data.todaySales >= data.yesterdaySales ? '+' : ''}${(((data.todaySales - data.yesterdaySales) / data.yesterdaySales) * 100).toFixed(1)}%`;

  const labels = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (6 - index));
    return `${days[(date.getDay() + 6) % 7]} ${date.getDate()}`;
  });

  const todayIso = new Date().toISOString().slice(0, 10);
  const expiredCount = data.expiringBatches.filter((b) => b.expiry_date && b.expiry_date <= todayIso).length;

  return (
    <div className="dash-shell">
      <div className="dash-quick-bar">
        <div className="dash-quick-pills">
          {onOpenPos && (
            <button type="button" className="dash-pill primary" onClick={onOpenPos}>
              <PackagePlus size={15} /> Start POS bill
            </button>
          )}
          <button type="button" className="dash-pill" onClick={onOpenInventory}>
            <ShoppingBag size={15} /> Restock inventory
          </button>
          {onOpenReports && (
            <button type="button" className="dash-pill" onClick={onOpenReports}>
              <BarChart3 size={15} /> Sales &amp; profit reports
            </button>
          )}
        </div>
      </div>

      <div className="stats premium-stats">
        <Stat
          icon="₨"
          label="Today’s sales"
          value={money(data.todaySales, currency)}
          change={`${change} vs yesterday`}
          tone="green"
        />
        <Stat
          icon="◈"
          label="Today’s profit"
          value={money(data.todayProfit, currency)}
          change="Net after returns"
          tone="blue"
        />
        <Stat
          icon="▣"
          label="Orders completed"
          value={String(data.todayBills)}
          change={`${data.todayBills} active today`}
          tone="amber"
        />
        <Stat
          icon="⌁"
          label="Items sold"
          value={String(data.todayItems)}
          change="Net items sold"
          tone="purple"
        />
        <Stat
          icon="↺"
          label="Returns today"
          value={money(data.todayReturns, currency)}
          change={data.todayReturnedBills || data.todayPartialReturns
            ? `${data.todayReturnedBills} full · ${data.todayPartialReturns} partial`
            : 'No returns today'}
          tone="rose"
          isReturn
        />
      </div>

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

          <button type="button" className="alert premium-alert" onClick={onOpenInventory}>
            <span className={`alert-icon ${data.lowStock.length ? 'orange' : 'blue'}`}>
              <AlertTriangle size={15} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{data.lowStock.length} product{data.lowStock.length === 1 ? '' : 's'} low in stock</b>
              <small>{data.lowStock[0] ? `${data.lowStock[0].name} (${data.lowStock[0].stock_quantity} left)` : 'All products are above minimum stock'}</small>
            </div>
            <ChevronRight size={16} />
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

          <button type="button" className="alert premium-alert" onClick={onOpenInventory}>
            <span className={`alert-icon ${expiredCount ? 'red' : data.expiringBatches.length ? 'orange' : 'blue'}`}>
              <Clock size={15} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{data.expiringBatches.length} batch{data.expiringBatches.length === 1 ? '' : 'es'} expiring within 30 days</b>
              <small>
                {data.expiringBatches[0]
                  ? `${data.expiringBatches[0].product_name} (${data.expiringBatches[0].expiry_date})`
                  : 'No expiring batches recorded'}
              </small>
            </div>
            <ChevronRight size={16} />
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
                  <span className="receipt">{bill.status === 'returned' ? <RotateCcw size={15} /> : '▤'}</span>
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

function Stat({
  icon,
  label,
  value,
  change,
  tone,
  isReturn,
}: {
  icon: string;
  label: string;
  value: string;
  change: string;
  tone: 'green' | 'blue' | 'amber' | 'purple' | 'rose';
  isReturn?: boolean;
}) {
  return (
    <section className={`stat premium-stat tone-${tone} ${isReturn ? 'stat-return' : ''}`}>
      <span>{icon}</span>
      <div>
        <small>{label}</small>
        <b>{value}</b>
        <em><ArrowUpRight size={12} /> {change}</em>
      </div>
    </section>
  );
}
