'use client';
import { useEffect, useMemo, useState } from 'react';
import { buildCsv, downloadTextFile } from '../../lib/export';
import { clearAppCaches } from '../../lib/offline-queue';
import { supabase } from '../../lib/supabase/client';
import styles from './admin.module.css';

type PaymentRequest = {
  id: string;
  shop_id: string;
  amount: number;
  payment_method: string;
  reference_number: string;
  proof_path: string | null;
  submitted_at: string;
  status: 'pending' | 'approved' | 'rejected';
  rejection_reason: string | null;
  shops: { name: string }[] | { name: string } | null;
};

type ShopSubRow = {
  shop_id: string;
  status: 'pending' | 'active' | 'expired' | 'suspended';
  is_trial?: boolean;
  monthly_price: number;
  starts_at: string | null;
  expires_at: string | null;
  shops: {
    id: string;
    name: string;
    phone: string | null;
    address: string | null;
    created_at: string;
    is_setup_complete?: boolean;
    profiles: { full_name: string; email: string | null; is_platform_admin?: boolean }[] | { full_name: string; email: string | null; is_platform_admin?: boolean } | null;
  } | null;
};

function shopLabel(raw: PaymentRequest['shops']): string {
  if (!raw) return 'Unknown shop';
  if (Array.isArray(raw)) return raw[0]?.name ?? 'Unknown shop';
  return raw.name ?? 'Unknown shop';
}

function ownerInfo(raw: NonNullable<ShopSubRow['shops']>['profiles']) {
  if (!raw) return { full_name: 'Owner', email: '', is_platform_admin: false };
  const p = Array.isArray(raw) ? raw[0] : raw;
  return { full_name: p?.full_name ?? 'Owner', email: p?.email ?? '', is_platform_admin: Boolean(p?.is_platform_admin) };
}

export default function AdminPage() {
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [tab, setTab] = useState<'requests' | 'shops'>('requests');
  const [requests, setRequests] = useState<PaymentRequest[]>([]);
  const [shops, setShops] = useState<ShopSubRow[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [priceDraft, setPriceDraft] = useState<Record<string, string>>({});
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [message, setMessage] = useState('Loading FrameX platform data…');
  const [busy, setBusy] = useState('');

  async function load() {
    if (!supabase) {
      setAuthorized(false);
      setMessage('Supabase is not configured.');
      return;
    }
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      location.href = '/login';
      return;
    }
    const { data: me } = await supabase
      .from('profiles')
      .select('is_platform_admin')
      .eq('id', user.id)
      .single();

    if (!me?.is_platform_admin) {
      setAuthorized(false);
      setMessage('Only FrameX Admin can access this panel.');
      return;
    }
    setAuthorized(true);

    const [{ data: reqRows, error: reqErr }, { data: subRows, error: subErr }] = await Promise.all([
      supabase
        .from('subscription_payment_requests')
        .select('id,shop_id,amount,payment_method,reference_number,proof_path,submitted_at,status,rejection_reason,shops(name)')
        .order('submitted_at', { ascending: false }),
      supabase
        .from('subscriptions')
        .select('shop_id,status,is_trial,monthly_price,starts_at,expires_at,shops(id,name,phone,address,created_at,is_setup_complete,profiles(full_name,email,is_platform_admin))')
        .order('updated_at', { ascending: false }),
    ]);

    if (reqErr) {
      setMessage(reqErr.message);
      return;
    }
    if (subErr) {
      setMessage(subErr.message);
      return;
    }

    setRequests((reqRows ?? []) as unknown as PaymentRequest[]);
    // Hide the admin owner's own auto-created placeholder shop and incomplete OAuth rows
    const nextShops = ((subRows ?? []) as unknown as ShopSubRow[]).filter(
      (s) => !(s.shops && ownerInfo(s.shops.profiles).is_platform_admin) && s.shops?.is_setup_complete !== false,
    );
    setShops(nextShops);
    const prices: Record<string, string> = {};
    for (const s of nextShops) prices[s.shop_id] = String(Number(s.monthly_price || 3000));
    setPriceDraft(prices);
    setMessage('');
  }

  useEffect(() => { load(); }, []);

  async function approve(id: string) {
    if (!supabase) return;
    setBusy(id);
    const { error } = await supabase.rpc('approve_subscription_payment', { request_id: id });
    setBusy('');
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage('Payment approved. The shop is active for 30 days.');
    load();
  }

  async function reject() {
    if (!supabase || !rejectId) return;
    setBusy(rejectId);
    const { error } = await supabase.rpc('reject_subscription_payment', {
      request_id: rejectId,
      p_reason: rejectReason.trim() || 'Payment could not be verified',
    });
    setBusy('');
    if (error) {
      setMessage(error.message);
      return;
    }
    setRejectId(null);
    setRejectReason('');
    setMessage('Payment request rejected.');
    load();
  }

  async function viewProof(path: string) {
    if (!supabase) return;
    const { data, error } = await supabase.storage.from('payment-proofs').createSignedUrl(path, 180);
    if (error || !data?.signedUrl) {
      setMessage(error?.message ?? 'Could not open payment proof.');
      return;
    }
    setProofUrl(data.signedUrl);
  }

  async function updateShopSub(
    shopId: string,
    status: 'pending' | 'active' | 'expired' | 'suspended',
    extendDays?: number,
  ) {
    if (!supabase) return;
    setBusy(shopId);
    const customPrice = Number(priceDraft[shopId]);
    const { error } = await supabase.rpc('admin_manage_subscription', {
      p_shop_id: shopId,
      p_status: status,
      p_monthly_price: Number.isFinite(customPrice) && customPrice >= 0 ? customPrice : null,
      p_extend_days: extendDays ?? null,
    });
    setBusy('');
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage(`Updated subscription (${status}).`);
    load();
  }

  function exportSubscriptionsReport() {
    const csv = buildCsv(
      ['Shop', 'Owner', 'Email', 'Phone', 'Status', 'Monthly Price', 'Expires At'],
      shops.map((s) => {
        const owner = s.shops ? ownerInfo(s.shops.profiles) : { full_name: '', email: '' };
        return [
          s.shops?.name ?? '',
          owner.full_name,
          owner.email,
          s.shops?.phone ?? '',
          s.status,
          Number(s.monthly_price),
          s.expires_at ? new Date(s.expires_at).toLocaleDateString() : '',
        ];
      }),
    );
    downloadTextFile(`framex-subscriptions-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8');
  }

  async function signOut() {
    await clearAppCaches();
    await supabase?.auth.signOut();
    location.href = '/login';
  }

  const stats = useMemo(() => {
    const active = shops.filter((s) => s.status === 'active' && (!s.expires_at || new Date(s.expires_at) > new Date()));
    const trials = active.filter((s) => Boolean(s.is_trial));
    const paidActive = active.filter((s) => !s.is_trial);
    const pending = requests.filter((r) => r.status === 'pending');
    const approvedTotal = requests
      .filter((r) => r.status === 'approved')
      .reduce((sum, r) => sum + Number(r.amount || 0), 0);
    const mrr = paidActive.reduce((sum, s) => sum + Number(s.monthly_price || 0), 0);
    return { totalShops: shops.length, activeCount: paidActive.length, trialCount: trials.length, pendingCount: pending.length, approvedTotal, mrr };
  }, [shops, requests]);

  const filteredShops = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return shops.filter((s) => {
      if (statusFilter === 'trial' && !(s.status === 'active' && s.is_trial)) return false;
      if (statusFilter !== 'all' && statusFilter !== 'trial' && s.status !== statusFilter) return false;
      if (!needle) return true;
      const owner = s.shops ? ownerInfo(s.shops.profiles) : { full_name: '', email: '' };
      return `${s.shops?.name ?? ''} ${owner.full_name} ${owner.email} ${s.shops?.phone ?? ''}`.toLowerCase().includes(needle);
    });
  }, [shops, query, statusFilter]);

  if (authorized === null) {
    return (
      <main className={styles.page}>
        <section className="table-card" style={{ maxWidth: 460, margin: '60px auto', padding: 28, textAlign: 'center', display: 'grid', gap: 12 }}>
          <p className="eyebrow">FRAMEX ADMIN ONLY</p>
          <h1 style={{ margin: 0 }}>Checking access…</h1>
          <p className={styles.message}>{message}</p>
        </section>
      </main>
    );
  }

  if (authorized === false) {
    return (
      <main className={styles.page}>
        <section className="table-card" style={{ maxWidth: 460, margin: '60px auto', padding: 28, textAlign: 'center', display: 'grid', gap: 12 }}>
          <p className="eyebrow">FRAMEX ADMIN ONLY</p>
          <h1 style={{ margin: 0 }}>Restricted access</h1>
          <p className={styles.message}>{message}</p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
            <button type="button" className="green" onClick={() => { location.href = '/'; }}>Back to my shop</button>
            <button type="button" className={styles.ghostBtn} onClick={signOut}>Sign out</button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className="eyebrow">FRAMEX PLATFORM ADMIN</p>
          <h1>Subscriptions & shops</h1>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.ghostBtn} onClick={exportSubscriptionsReport}>Export CSV</button>
          <button type="button" className="green" onClick={load}>Refresh</button>
          <button type="button" className={styles.ghostBtn} onClick={signOut}>Sign out</button>
        </div>
      </header>

      <section className={styles.kpis}>
        <div className={styles.kpi}><small>Client shops</small><b>{stats.totalShops}</b></div>
        <div className={styles.kpi}><small>Paid active</small><b>{stats.activeCount}</b></div>
        <div className={styles.kpi}><small>14-day trials</small><b>{stats.trialCount}</b></div>
        <div className={styles.kpi}><small>Pending requests</small><b>{stats.pendingCount}</b></div>
        <div className={styles.kpi}><small>Active MRR</small><b>Rs. {stats.mrr.toLocaleString()}</b></div>
        <div className={styles.kpi}><small>Approved revenue</small><b>Rs. {stats.approvedTotal.toLocaleString()}</b></div>
      </section>

      <div className={styles.tabs}>
        <button type="button" className={tab === 'requests' ? styles.activeTab : ''} onClick={() => setTab('requests')}>
          Payment requests ({stats.pendingCount} pending)
        </button>
        <button type="button" className={tab === 'shops' ? styles.activeTab : ''} onClick={() => setTab('shops')}>
          Shops & pricing ({shops.length})
        </button>
      </div>

      {message && <p className={styles.message}>{message}</p>}

      {tab === 'requests' && (
        <section className={styles.table}>
          <div className={styles.head}>
            <b>Shop</b><b>Amount</b><b>Method</b><b>Reference</b><b>Submitted</b><b>Status</b><b>Action</b>
          </div>
          {requests.map((r) => (
            <div className={styles.row} key={r.id}>
              <span>
                <b>{shopLabel(r.shops)}</b>
                {r.proof_path && (
                  <button type="button" className={styles.linkBtn} onClick={() => viewProof(r.proof_path!)}>
                    View screenshot
                  </button>
                )}
              </span>
              <span>Rs. {Number(r.amount).toLocaleString()}</span>
              <span>{r.payment_method}</span>
              <span>
                {r.reference_number}
                {r.rejection_reason && <small className={styles.rejectNote}>{r.rejection_reason}</small>}
              </span>
              <span>{new Date(r.submitted_at).toLocaleDateString()}</span>
              <span className={styles['status_' + r.status]}>{r.status}</span>
              <span className={styles.actionGroup}>
                {r.status === 'pending' ? (
                  <>
                    <button className="green" disabled={busy === r.id} onClick={() => approve(r.id)}>
                      {busy === r.id ? '…' : 'Approve'}
                    </button>
                    <button type="button" className={styles.dangerBtn} disabled={busy === r.id} onClick={() => { setRejectId(r.id); setRejectReason(''); }}>
                      Reject
                    </button>
                  </>
                ) : <span>—</span>}
              </span>
            </div>
          ))}
          {!requests.length && <p className={styles.empty}>No payment requests yet.</p>}
        </section>
      )}

      {tab === 'shops' && (
        <>
          <div className={styles.toolbar}>
            <input className={styles.search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search shop name, owner, email, or phone…" />
            <select className={styles.filter} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="trial">14-day trial</option>
              <option value="active">Active</option>
              <option value="pending">Pending</option>
              <option value="expired">Expired</option>
              <option value="suspended">Suspended</option>
            </select>
          </div>
          <section className={styles.table}>
            <div className={styles.shopHead}>
              <b>Shop & Owner</b><b>Status</b><b>Monthly price (Rs.)</b><b>Expires</b><b>Actions</b>
            </div>
            {filteredShops.map((s) => {
              const owner = s.shops ? ownerInfo(s.shops.profiles) : { full_name: 'Owner', email: '' };
              const isExpired = s.status === 'active' && s.expires_at && new Date(s.expires_at) < new Date();
              const displayStatus = isExpired ? 'expired' : s.status === 'active' && s.is_trial ? 'trial' : s.status;
              return (
                <div className={styles.shopRow} key={s.shop_id}>
                  <span>
                    <b>{s.shops?.name ?? 'Shop'}</b>
                    <small>{owner.full_name}{owner.email ? ` · ${owner.email}` : ''}{s.shops?.phone ? ` · ${s.shops.phone}` : ''}</small>
                  </span>
                  <span className={styles['status_' + (displayStatus === 'trial' ? 'pending' : displayStatus)]}>{displayStatus}</span>
                  <span>
                    <input
                      type="number"
                      min="0"
                      className={styles.priceInput}
                      value={priceDraft[s.shop_id] ?? String(s.monthly_price)}
                      onChange={(e) => setPriceDraft({ ...priceDraft, [s.shop_id]: e.target.value })}
                    />
                  </span>
                  <span>{s.expires_at ? new Date(s.expires_at).toLocaleDateString() : '—'}</span>
                  <span className={styles.actionGroup}>
                    <button type="button" className={styles.ghostBtn} disabled={busy === s.shop_id} onClick={() => updateShopSub(s.shop_id, s.status)}>Save price</button>
                    <button type="button" className="green" disabled={busy === s.shop_id} onClick={() => updateShopSub(s.shop_id, 'active', 30)}>+30d Active</button>
                    {s.status !== 'suspended'
                      ? <button type="button" className={styles.dangerBtn} disabled={busy === s.shop_id} onClick={() => updateShopSub(s.shop_id, 'suspended')}>Suspend</button>
                      : <button type="button" className={styles.ghostBtn} disabled={busy === s.shop_id} onClick={() => updateShopSub(s.shop_id, 'active')}>Unsuspend</button>}
                  </span>
                </div>
              );
            })}
          </section>
        </>
      )}

      {rejectId && (
        <div className="modal">
          <div className="scan-modal">
            <h2>Reject payment request</h2>
            <p>Explain why this payment proof or reference was rejected.</p>
            <input
              className={styles.search}
              style={{ width: '100%', margin: '14px 0' }}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Transaction ID not found"
            />
            <div className={styles.actionGroup} style={{ justifyContent: 'center' }}>
              <button type="button" className={styles.dangerBtn} onClick={reject}>Confirm reject</button>
              <button type="button" className={styles.ghostBtn} onClick={() => setRejectId(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {proofUrl && (
        <div className="modal" onClick={() => setProofUrl(null)}>
          <div className="scan-modal" style={{ width: 'min(540px,100%)' }} onClick={(e) => e.stopPropagation()}>
            <h2>Payment screenshot</h2>
            <img src={proofUrl} alt="Payment proof" style={{ maxWidth: '100%', maxHeight: '60vh', borderRadius: 10, margin: '12px 0' }} />
            <button type="button" className="green wide" onClick={() => setProofUrl(null)}>Close</button>
          </div>
        </div>
      )}
    </main>
  );
}
