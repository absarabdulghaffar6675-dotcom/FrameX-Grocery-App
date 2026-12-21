'use client';
import { ChangeEvent, FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { clearAppCaches } from '../../lib/offline-queue';
import { platform } from '../../lib/platform';
import { validateImageFile } from '../../lib/shop';
import { supabase } from '../../lib/supabase/client';
import styles from './subscription.module.css';

export default function SubscriptionPage() {
  const [shopId, setShopId] = useState('');
  const [shopName, setShopName] = useState('');
  const [monthlyPrice, setMonthlyPrice] = useState<number>(platform.defaultMonthlyPrice);
  const [status, setStatus] = useState('pending');
  const [isTrial, setIsTrial] = useState(false);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [latestRejection, setLatestRejection] = useState<string | null>(null);
  const [method, setMethod] = useState('Easypaisa');
  const [reference, setReference] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      if (!supabase) {
        setMessage('Supabase is not configured.');
        return;
      }
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        location.href = '/login';
        return;
      }
      const { data: shop, error: shopError } = await supabase
        .from('shops')
        .select('id,name')
        .eq('owner_id', user.id)
        .single();
      if (shopError || !shop) {
        setMessage(`Could not load your shop: ${shopError?.message ?? 'no shop is linked to this account'}`);
        return;
      }
      setShopId(shop.id);
      setShopName(shop.name);

      const { data: sub, error: subError } = await supabase
        .from('subscriptions')
        .select('status,monthly_price,expires_at,is_trial')
        .eq('shop_id', shop.id)
        .single();
      if (subError) {
        setMessage(`Could not load subscription: ${subError.message}`);
        return;
      }
      if (sub?.monthly_price && Number(sub.monthly_price) > 0) {
        setMonthlyPrice(Number(sub.monthly_price));
      }
      setIsTrial(Boolean((sub as { is_trial?: boolean } | null)?.is_trial));
      setExpiresAt(sub?.expires_at ?? null);
      const isExpired = sub?.expires_at && new Date(sub.expires_at) < new Date();
      setStatus(sub?.status === 'active' && isExpired ? 'expired' : (sub?.status ?? 'pending'));

      const { data: reqs } = await supabase
        .from('subscription_payment_requests')
        .select('status,rejection_reason')
        .eq('shop_id', shop.id)
        .order('submitted_at', { ascending: false })
        .limit(1);
      if (reqs?.[0]?.status === 'rejected' && reqs[0].rejection_reason) {
        setLatestRejection(reqs[0].rejection_reason);
      }
    })();
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) {
      setMessage('Supabase is not configured.');
      return;
    }
    if (!shopId) {
      setMessage('Your shop is still loading. Refresh the page.');
      return;
    }
    setMessage('');
    setBusy(true);
    let proofPath: string | undefined;
    if (proof) {
      const validationError = validateImageFile(proof);
      if (validationError) {
        setBusy(false);
        setMessage(validationError);
        return;
      }
      const safeName = proof.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      proofPath = `${shopId}/${crypto.randomUUID()}-${safeName}`;
      const upload = await supabase.storage.from('payment-proofs').upload(proofPath, proof, { upsert: false });
      if (upload.error) {
        setBusy(false);
        setMessage(`Screenshot upload failed: ${upload.error.message}`);
        return;
      }
    }
    const { error } = await supabase.from('subscription_payment_requests').insert({
      shop_id: shopId,
      amount: monthlyPrice,
      payment_method: method,
      reference_number: reference,
      proof_path: proofPath,
    });
    setBusy(false);
    if (error) {
      setMessage(`Payment request failed: ${error.message}`);
      return;
    }
    setReference('');
    setProof(null);
    setMessage('Payment request submitted. FrameX Admin will review it shortly.');
  }

  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <img className={styles.logo} src="/framex-logo.png" alt="FrameX" />
        <p className="eyebrow">
          {shopName ? `${shopName.toUpperCase()} · ` : ''}
          {status === 'active' && isTrial ? '14-DAY FREE TRIAL' : `SUBSCRIPTION ${status.toUpperCase()}`}
        </p>
        <h1>
          {status === 'active'
            ? (isTrial ? 'You are on a 14-day free trial' : 'Your subscription is active')
            : status === 'suspended'
              ? 'Your shop subscription is suspended'
              : isTrial
                ? 'Your 14-day free trial has ended'
                : 'Your shop is waiting for activation'}
        </h1>
        <p className={styles.intro}>
          {status === 'active' && expiresAt
            ? `${isTrial ? 'Trial' : 'Active'} until ${new Date(expiresAt).toLocaleDateString()}. You can submit your monthly payment below anytime.`
            : 'Submit your monthly payment request. Access to POS, products, and reports opens as soon as FrameX Admin approves it.'}
        </p>
        {latestRejection && (
          <p className={styles.message}>Last payment request was rejected: {latestRejection}</p>
        )}
        <div className={styles.price}>
          <span>Monthly FrameX plan</span>
          <b>Rs. {monthlyPrice.toLocaleString()}<small> / 30 days</small></b>
        </div>
        <div className={styles.details}>
          <b>Pay using one of these methods</b>
          {platform.payments.map((x) => (
            <div key={x.method}><span>{x.method}</span><strong>{x.account}</strong></div>
          ))}
          <small>Need help? Contact {platform.email}</small>
        </div>
        <form onSubmit={submit}>
          <label>Payment method
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              {platform.payments.map((x) => <option key={x.method}>{x.method}</option>)}
              <option>Bank Transfer</option>
              <option>Other</option>
            </select>
          </label>
          <label>Transaction / reference number
            <input required value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Enter transaction reference" />
          </label>
          <label>Payment screenshot (optional)
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e: ChangeEvent<HTMLInputElement>) => setProof(e.target.files?.[0] ?? null)} />
          </label>
          {message && <p className={styles.message}>{message}</p>}
          <button className={'green ' + styles.submit} disabled={busy}>{busy ? 'Uploading…' : 'Submit payment request'}</button>
        </form>
        <p className={styles.switch}>
          {status === 'active'
            ? <Link href="/">Back to POS & Dashboard</Link>
            : (
              <button
                type="button"
                onClick={async () => {
                  await clearAppCaches();
                  await supabase?.auth.signOut();
                  location.href = '/login';
                }}
                style={{ color: '#08a83f', fontWeight: 700, padding: 0 }}
              >
                Sign out &amp; use a different account
              </button>
            )}
        </p>
      </section>
    </main>
  );
}
