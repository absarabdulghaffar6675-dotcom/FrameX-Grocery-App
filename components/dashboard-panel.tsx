'use client';
import { CalendarDays, ChevronDown, Download, ReceiptText, TrendingUp, WalletCards } from 'lucide-react';
import { money, productTone } from '../lib/format';
import type { DashboardData, Sale } from '../lib/types';

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function DashboardPanel({
  data,
  currency = 'PKR',
  onOpenProducts,
  onOpenInventory,
  onOpenBill,
}: {
  data: DashboardData;
  currency?: string;
  onOpenProducts: () => void;
  onOpenInventory: () => void;
  onOpenBill?: (sale: Sale) => void;
}) {
  const maxBar = Math.max(...data.weekBars, 1);
  const change = data.yesterdaySales === 0
    ? (data.todaySales > 0 ? '+100%' : '0%')
    : `${data.todaySales >= data.yesterdaySales ? '+' : ''}${(((data.todaySales - data.yesterdaySales) / data.yesterdaySales) * 100).toFixed(1)}%`;
  const labels = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (6 - index));
    return days[(date.getDay() + 6) % 7];
  });

  const todayIso = new Date().toISOString().slice(0, 10);
  const expiredCount = data.expiringBatches.filter((b) => b.expiry_date && b.expiry_date <= todayIso).length;

  return (
    <>
      <div className="dash-actions">
        <div className="dash-period"><button className="active">Today</button><button>Yesterday</button><button>Week</button><button>Month</button><button>Year</button></div>
        <button className="dash-calendar"><CalendarDays size={15} /> Calendar</button>
        <button className="dash-export"><Download size={15} /> Export report</button>
      </div>
      <div className="reference-stats">
        <Stat icon="₨" label="Today sales" value={money(data.todaySales, currency)} change={change} />
        <Stat icon="▣" label="Total orders" value={String(data.todayBills)} change="Completed today" />
        <Stat icon="⌁" label="Items sold" value={String(data.todayItems)} change="From today’s receipts" />
      </div>
      <div className="sales-type-cards">
        <section className="sales-type sale-cash"><WalletCards size={25}/><div><small>Cash sales</small><b>{money(data.todaySales, currency)}</b></div></section>
        <section className="sales-type sale-profit"><TrendingUp size={25}/><div><small>Today profit</small><b>{money(data.todayProfit, currency)}</b></div></section>
        <section className="sales-type sale-bills"><ReceiptText size={25}/><div><small>Completed bills</small><b>{data.todayBills}</b></div></section>
      </div>
      <div className="dash-grid dashboard-main-grid">
        <section className="chart-card reference-chart">
          <div className="card-title">
            <div><b>Revenue Analysis</b><small>Last 7 days based on completed receipts</small></div>
            <span className="period-sales"><TrendingUp size={14}/> Period sales: <b>{money(data.weekSales, currency)}</b></span>
          </div>
          <div className="chart-summary">
            <b>{money(data.weekSales, currency)}</b>
            <span><TrendingUp size={15} /> This week</span>
          </div>
          <div className="chart">
            <div className="bars">{data.weekBars.map((value, index) => <i key={index} style={{ height: `${Math.max(6, (value / maxBar) * 100)}%` }} />)}</div>
            <div className="days">{labels.map((day, idx) => <span key={`${day}-${idx}`}>{day}</span>)}</div>
          </div>
        </section>
        <section className="alerts">
          <div className="card-title">
            <div><b>Needs attention</b><small>Inventory & expiry alerts</small></div>
            <button type="button" onClick={onOpenProducts}>View all</button>
          </div>
          <Alert
            color={data.lowStock.length ? 'orange' : 'blue'}
            text={`${data.lowStock.length} products low in stock`}
            sub={data.lowStock[0] ? `${data.lowStock[0].name} needs restocking` : 'All products are above minimum stock'}
            onClick={onOpenInventory}
          />
          <Alert
            color={expiredCount ? 'red' : data.expiringBatches.length ? 'orange' : 'blue'}
            text={`${data.expiringBatches.length} batches expiring within 30 days`}
            sub={data.expiringBatches[0]
              ? `${data.expiringBatches[0].product_name} (${data.expiringBatches[0].expiry_date})`
              : 'No expiring batches recorded'}
            onClick={onOpenInventory}
          />
        </section>
      </div>
      <div className="dash-grid lower">
        <section className="table-card">
          <div className="card-title"><div><b>Top selling products</b><small>Last 7 days</small></div></div>
          {data.topProducts.length ? data.topProducts.map((item, index) => (
            <div className="rank" key={item.name}>
              <b>{index + 1}</b>
              <span className={`product-art mini ${productTone(item.name)}`}>{item.name[0]}</span>
              <span>{item.name}</span>
              <em>{item.sold} sold</em>
              <b>{money(item.revenue, currency)}</b>
            </div>
          )) : <p className="empty-copy">No sales in the last 7 days yet.</p>}
        </section>
        <section className="table-card">
          <div className="card-title"><div><b>Recent bills</b><small>Click any bill to print receipt</small></div></div>
          {data.recentBills.length ? data.recentBills.map((bill) => (
            <button
              type="button"
              className="bill bill-btn"
              key={bill.id}
              onClick={() => onOpenBill?.(bill)}
            >
              <span className="receipt">▤</span>
              <span><b>#{bill.receipt_number}</b><small>{new Date(bill.created_at).toLocaleString()}</small></span>
              <em>{bill.payment_method}</em>
              <b>{money(bill.total, currency)}</b>
            </button>
          )) : <p className="empty-copy">Completed bills will show here.</p>}
        </section>
      </div>
    </>
  );
}

function Stat({ icon, label, value, change }: { icon: string; label: string; value: string; change: string }) {
  return (
    <section className="stat reference-stat">
      <span>{icon}</span>
      <div>
        <small>{label}</small>
        <b>{value}</b>
        <em>↗ {change}</em>
      </div>
    </section>
  );
}

function Alert({ color, text, sub, onClick }: { color: string; text: string; sub: string; onClick?: () => void }) {
  return (
    <button type="button" className="alert" style={{ width: '100%', textAlign: 'left' }} onClick={onClick}>
      <span className={color} />
      <div><b>{text}</b><small>{sub}</small></div>
      <ChevronDown size={16} />
    </button>
  );
}
