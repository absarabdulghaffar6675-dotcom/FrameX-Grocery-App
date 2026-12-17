'use client';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { clearLegacySharedOfflineStorage, clearOfflineSnapshot } from '../../lib/offline-queue';
import { supabase } from '../../lib/supabase/client';
import styles from '../auth.module.css';

export default function LoginPage() {
  const [mode, setMode] = useState<'login' | 'forgot'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signedInUser, setSignedInUser] = useState<{ id: string; email: string } | null>(null);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    clearLegacySharedOfflineStorage();
    sessionStorage.removeItem('framex_google_signup');
    supabase?.auth.getUser().then(({ data: { user } }) => {
      if (user) {
        setSignedInUser({ id: user.id, email: user.email || 'Active session' });
      }
    }).catch(() => {});
  }, []);

  async function switchAccount() {
    if (!supabase) return;
    setBusy(true);
    clearOfflineSnapshot(signedInUser?.id);
    sessionStorage.removeItem('framex_google_signup');
    await supabase.auth.signOut();
    setSignedInUser(null);
    setEmail('');
    setPassword('');
    setBusy(false);
    setNotice('Signed out. You can now sign in with another account.');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return setMessage('Supabase is not configured.');
    setBusy(true);
    setMessage('');
    setNotice('');

    if (mode === 'forgot') {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/auth/callback?next=/reset-password`,
      });
      setBusy(false);
      if (error) return setMessage(error.message);
      setNotice('Password reset link sent! Check your email inbox (and spam folder) to set a new password.');
      return;
    }

    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) return setMessage(error.message);
    location.href = '/';
  }

  async function signInWithGoogle() {
    if (!supabase) return setMessage('Supabase is not configured.');
    setBusy(true);
    setMessage('');
    setNotice('');
    sessionStorage.removeItem('framex_google_signup');
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/auth/callback?flow=login&next=/`,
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
        <p>Fast, reliable grocery management for modern shops.</p>
        <ul>
          <li>Fast touch-first POS billing</li>
          <li>Inventory, FEFO batches, and khata</li>
          <li>Offline-ready with instant sync</li>
        </ul>
      </section>
      <section className={styles.card}>
        <div>
          <p className="eyebrow">{mode === 'forgot' ? 'RESET ACCESS' : 'WELCOME BACK'}</p>
          <h2>{mode === 'forgot' ? 'Reset your password' : 'Sign in to FrameX'}</h2>
          <p className={styles.sub}>
            {mode === 'forgot'
              ? 'Enter your account email and we will send you a secure reset link.'
              : 'Use your owner account to manage your grocery shop.'}
          </p>
        </div>

        {signedInUser && (
          <div style={{ background: '#f3f7fb', border: '1px solid #dbe4ef', borderRadius: 10, padding: '10px 12px', marginBottom: 14, fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span>Signed in as <b>{signedInUser.email}</b></span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => { location.href = '/'; }} style={{ color: '#08a83f', fontWeight: 700, padding: 0 }}>Open app</button>
              <button type="button" disabled={busy} onClick={switchAccount} style={{ color: '#1477e8', fontWeight: 700, padding: 0 }}>Switch account</button>
            </div>
          </div>
        )}

        {mode === 'login' && (
          <>
            <button type="button" className={styles.google} disabled={busy} onClick={signInWithGoogle}>
              <span>G</span> Continue with Google
            </button>
            <div className={styles.divider}><span>or sign in with email</span></div>
          </>
        )}

        <form onSubmit={submit}>
          <label>Email address
            <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </label>
          {mode === 'login' && (
            <label>Password
              <input required type="password" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
            </label>
          )}
          {mode === 'login' && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: -6 }}>
              <button
                type="button"
                onClick={() => { setMode('forgot'); setMessage(''); setNotice(''); }}
                style={{ color: '#08a83f', fontSize: 12, fontWeight: 700, padding: 0 }}
              >
                Forgot password?
              </button>
            </div>
          )}
          {message && <p className={styles.message}>{message}</p>}
          {notice && <p style={{ margin: 0, color: '#087630', background: '#edfbf1', padding: '10px 12px', borderRadius: 8, fontSize: 13, fontWeight: 600 }}>{notice}</p>}
          <button className={'green ' + styles.submit} disabled={busy}>
            {busy ? (mode === 'forgot' ? 'Sending link…' : 'Signing in…') : (mode === 'forgot' ? 'Send reset link' : 'Sign in')}
          </button>
          {mode === 'forgot' && (
            <button
              type="button"
              onClick={() => { setMode('login'); setMessage(''); setNotice(''); }}
              style={{ color: '#5b6a80', fontSize: 13, fontWeight: 700, padding: '6px 0' }}
            >
              Back to sign in
            </button>
          )}
        </form>
        <p className={styles.switch}>New to FrameX? <Link href="/signup">Create your shop account</Link></p>
      </section>
    </main>
  );
}
