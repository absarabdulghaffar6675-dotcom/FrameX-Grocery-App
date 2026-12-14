'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { supabase } from '../../lib/supabase/client';
import styles from '../auth.module.css';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return setMessage('Supabase is not configured.');
    setBusy(true);
    setMessage('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) return setMessage(error.message);
    location.href = '/';
  }

  async function signInWithGoogle() {
    if (!supabase) return setMessage('Supabase is not configured.');
    setBusy(true);
    setMessage('');
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/auth/callback?next=/` },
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
        <p>Fast, reliable grocery management for modern shops.</p>
        <ul>
          <li>Fast touch-first POS billing</li>
          <li>Inventory, FEFO batches, and khata</li>
          <li>Offline-ready with instant sync</li>
        </ul>
      </section>
      <section className={styles.card}>
        <div>
          <p className="eyebrow">WELCOME BACK</p>
          <h2>Sign in to FrameX</h2>
          <p className={styles.sub}>Use your owner account to manage your grocery shop.</p>
        </div>
        <button type="button" className={styles.google} disabled={busy} onClick={signInWithGoogle}>
          <span>G</span> Continue with Google
        </button>
        <div className={styles.divider}><span>or sign in with email</span></div>
        <form onSubmit={submit}>
          <label>Email address
            <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </label>
          <label>Password
            <input required type="password" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
          </label>
          {message && <p className={styles.message}>{message}</p>}
          <button className={'green ' + styles.submit} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
        <p className={styles.switch}>New to FrameX? <Link href="/signup">Create your shop account</Link></p>
      </section>
    </main>
  );
}
