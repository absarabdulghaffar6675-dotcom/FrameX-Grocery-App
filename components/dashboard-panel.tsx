'use client';
import { ChevronDown, TrendingUp } from 'lucide-react';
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
    return `${days[(date.getDay() + 6) % 7]} ${date.getDate()}`;
  });

  return (
    <>
      <div className="stats">
        <Stat icon="₨" label="Today’s sales" value={money(data.todaySales, currency)} change={change} />
        <Stat icon="◈" label="Today’s profit" value={money(data.todayProfit, currency)} change="Net after returns" />
        <Stat icon="▣" label="Orders completed" value={String(data.todayBills)} change={`${data.todayBills} active today`} />
        <Stat icon="⌁" label="Items sold" value={String(data.todayItems)} change="Net items today" />
        <Stat
          icon="↺"
          label="Returns today"
          value={money(data.todayReturns, currency)}
          change={data.todayReturnedBills || data.todayPartialReturns
            ? `${data.todayReturnedBills} full · ${data.todayPartialReturns} partial`
            : 'No returns today'}
        />
      </div>
      <div className="dash-grid">
        <section className="chart-card">
          <div className="card-title">
            <div><b>Sales overview</b><small>Last 7 days</small></div>
          </div>
          <div className="chart-summary">
            <b>{money(data.weekSales, currency)}</b>
            <span><TrendingUp size={15} /> This week</span>
          </div>
          <div className="chart">
            <div className="bars">{data.weekBars.map((value, index) => <i key={index} title={`${labels[index]}: ${money(value, currency)}`} className={value === 0 ? 'zero-bar' : ''} style={{ height: value === 0 ? '0%' : `${Math.max(3, (value / maxBar) * 100)}%` }} />)}</div>
            <div className="days">{labels.map((day, idx) => <span key={`${day}-${idx}`}>{day}</span>)}</div>
          </div>
        </section>
        <section className="alerts">
          <div className="card-title">
            <div><b>Needs attention</b><small>Inventory alerts</small></div>
            <button type="button" onClick={onOpenProducts}>View all</button>
          </div>
          <Alert
            color={data.lowStock.length ? 'orange' : 'blue'}
            text={`${data.lowStock.length} products low in stock`}
            sub={data.lowStock[0] ? `${data.lowStock[0].name} needs restocking` : 'All products are above minimum stock'}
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
          <div className="card-title"><div><b>Today&apos;s receipts</b><small>Scroll vertically to view every bill · tap to open</small></div></div>
          {data.recentBills.length ? <div className="bill-slider">{data.recentBills.map((bill) => (
            <button type="button" className="bill bill-btn" key={bill.id} onClick={() => onOpenBill?.(bill)}>
              <span className="receipt">▤</span>
              <span>
                <b>#{bill.receipt_number}</b>
                <small>
                  {new Date(bill.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  {bill.status !== 'completed' ? ` · ${bill.status === 'returned' ? 'Returned' : 'Partial return'}` : ''}
                </small>
              </span>
              <em>{bill.payment_method}</em>
              <b>{money(Math.max(0, bill.total - bill.returned_amount), currency)}</b>
            </button>
          ))}</div> : <p className="empty-copy">Today&apos;s completed bills will show here.</p>}
        </section>
      </div>
    </>
  );
}

function Stat({ icon, label, value, change }: { icon: string; label: string; value: string; change: string }) {
  return (
    <section className="stat">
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
