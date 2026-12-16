'use client';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase/client';
import styles from '../auth.module.css';

export default function ResetPasswordPage() {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ready, setReady] = useState(false);
  const [checking, setChecking] = useState(true);
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!supabase) {
        setMessage('Supabase is not configured.');
        setChecking(false);
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error && active) {
          setMessage(`Reset link expired or invalid: ${error.message}`);
          setChecking(false);
          return;
        }
      }
      const { data: { session } } = await supabase.auth.getSession();
      if (!active) return;
      if (session) {
        setReady(true);
      } else {
        setMessage('Your password reset link is missing or expired. Request a new reset link from Sign in.');
      }
      setChecking(false);
    }
    init();

    const sub = supabase?.auth.onAuthStateChange((event, session) => {
      if ((event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN') && session) {
        setReady(true);
        setChecking(false);
        setMessage('');
      }
    });

    return () => {
      active = false;
      sub?.data.subscription.unsubscribe();
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    if (password.length < 6) {
      setMessage('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirm) {
      setMessage('Passwords do not match.');
      return;
    }
    setBusy(true);
    setMessage('');
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    setDone(true);
  }

  return (
    <main className={styles.page}>
      <section className={styles.brand}>
        <img src="/framex-logo.png" alt="FrameX logo" />
        <h1>Frame<span>X</span></h1>
        <p>Set a new password for your shop account.</p>
      </section>
      <section className={styles.card}>
        <div>
          <p className="eyebrow">ACCOUNT RECOVERY</p>
          <h2>Choose a new password</h2>
          <p className={styles.sub}>Use at least 6 characters that you do not share with other stores.</p>
        </div>

        {checking ? (
          <p className={styles.sub}>Verifying reset link…</p>
        ) : done ? (
          <div style={{ display: 'grid', gap: 14 }}>
            <p style={{ margin: 0, color: '#087630', background: '#edfbf1', padding: '12px 14px', borderRadius: 9, fontSize: 13, fontWeight: 700 }}>
              Password updated successfully.
            </p>
            <button type="button" className={'green ' + styles.submit} onClick={() => { location.href = '/'; }}>
              Continue to FrameX
            </button>
          </div>
        ) : ready ? (
          <form onSubmit={submit}>
            <label>New password
              <input required type="password" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
            </label>
            <label>Confirm new password
              <input required type="password" minLength={6} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="••••••••" />
            </label>
            {message && <p className={styles.message}>{message}</p>}
            <button className={'green ' + styles.submit} disabled={busy}>{busy ? 'Updating…' : 'Update password'}</button>
          </form>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            {message && <p className={styles.message}>{message}</p>}
            <Link href="/login" className={'green ' + styles.submit} style={{ textAlign: 'center', textDecoration: 'none' }}>
              Back to Sign in
            </Link>
          </div>
        )}
      </section>
    </main>
  );
}
