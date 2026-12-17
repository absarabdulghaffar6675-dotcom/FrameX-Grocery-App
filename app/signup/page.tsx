'use client';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase/client';
import styles from '../auth.module.css';

export default function SignupPage() {
  const [form, setForm] = useState({ name: '', phone: '', shop: '', address: '', email: '', password: '' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const notice = new URLSearchParams(window.location.search).get('notice');
    if (notice === 'create-first') {
      setMessage('No FrameX shop account was found for that Google email. Enter your shop details below to create your account first.');
    }
  }, []);

  const field = (key: keyof typeof form, label: string, type = 'text') => (
    <label>{label}
      <input
        required
        type={type}
        minLength={key === 'password' ? 6 : undefined}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </label>
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return setMessage('Supabase is not configured.');
    setBusy(true);
    setMessage('');
    const { data, error } = await supabase.auth.signUp({
      email: form.email,
      password: form.password,
      options: {
        data: {
          full_name: form.name,
          phone: form.phone,
          shop_name: form.shop,
          address: form.address,
        },
      },
    });
    setBusy(false);
    if (error) return setMessage(error.message);
    if (!data.session) return setMessage('Account created. Check your email and confirm it, then sign in.');
    location.href = '/';
  }

  async function signUpWithGoogle() {
    if (!supabase) return setMessage('Supabase is not configured.');
    if (!form.name.trim() || !form.phone.trim() || !form.shop.trim() || !form.address.trim()) {
      setMessage('Enter your name, phone, shop name, and address before continuing with Google.');
      return;
    }
    setBusy(true);
    setMessage('');
    sessionStorage.setItem('framex_google_signup', JSON.stringify({
      full_name: form.name.trim(), phone: form.phone.trim(), shop_name: form.shop.trim(), address: form.address.trim(),
    }));
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/auth/callback?flow=signup&next=/`,
        queryParams: { prompt: 'select_account' },
      },
    });
    if (error) {
      setBusy(false);
      setMessage(error.message);
    }
  }

  return (
    <main className={styles.page}>
      <section className={styles.brand}>
        <img src="/framex-logo.png" alt="FrameX logo" />
        <h1>Frame<span>X</span></h1>
        <p>Set up your grocery shop in a few minutes.</p>
        <div className={styles.plan}>
          <b>14-day free trial included</b>
          <strong>Rs. 3,000 <small>/ month after trial</small></strong>
          <span>Full POS, inventory, and reports unlocked right away.</span>
        </div>
      </section>
      <section className={styles.card}>
        <div>
          <p className="eyebrow">CREATE YOUR SHOP</p>
          <h2>Start your 14-day free trial</h2>
          <p className={styles.sub}>Get instant access to FrameX POS for 14 days. Subscribe anytime to continue after your trial.</p>
        </div>
        <button type="button" className={styles.google} disabled={busy} onClick={signUpWithGoogle}>
          <span>G</span> Sign up with Google
        </button>
        <div className={styles.divider}><span>or register with email</span></div>
        <form onSubmit={submit}>
          <div className={styles.grid}>
            {field('name', 'Your full name')}
            {field('phone', 'Phone number', 'tel')}
            {field('shop', 'Shop name')}
            {field('address', 'Shop address')}
            {field('email', 'Email address', 'email')}
            {field('password', 'Password', 'password')}
          </div>
          {message && <p className={styles.message}>{message}</p>}
          <button className={'green ' + styles.submit} disabled={busy}>{busy ? 'Creating account…' : 'Create shop account'}</button>
        </form>
        <p className={styles.switch}>Already have an account? <Link href="/login">Sign in</Link></p>
      </section>
    </main>
  );
}
