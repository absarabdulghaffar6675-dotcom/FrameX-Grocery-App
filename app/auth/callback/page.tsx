'use client';

import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase/client';

function safeNext(raw: string | null) {
  return raw && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
}

export default function AuthCallbackPage() {
  const [message, setMessage] = useState('Completing your secure Google sign-in…');
  useEffect(() => {
    async function finish() {
      if (!supabase) { setMessage('Supabase is not configured for this deployment.'); return; }
      const params = new URLSearchParams(window.location.search);
      const failure = params.get('error_description') || params.get('error');
      if (failure) { setMessage(`Google sign-in failed: ${failure}`); return; }
      const code = params.get('code');
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) { setMessage(`Google sign-in failed: ${error.message}`); return; }
      }
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setMessage('Google did not return a session. Try again, or use email sign-in.'); return; }
      const savedRegistration = sessionStorage.getItem('framex_google_signup');
      if (savedRegistration) {
        try {
          const details = JSON.parse(savedRegistration) as { full_name: string; phone: string; shop_name: string; address: string };
          const { error: profileError } = await supabase.from('profiles').update({ full_name: details.full_name, phone: details.phone }).eq('id', user.id);
          if (profileError) { setMessage(`Google sign-in succeeded, but profile setup failed: ${profileError.message}`); return; }
          const { error: shopError } = await supabase.from('shops').update({ name: details.shop_name, address: details.address, phone: details.phone }).eq('owner_id', user.id);
          if (shopError) { setMessage(`Google sign-in succeeded, but shop setup failed: ${shopError.message}`); return; }
          sessionStorage.removeItem('framex_google_signup');
        } catch { sessionStorage.removeItem('framex_google_signup'); }
      }
      location.replace(safeNext(params.get('next')));
    }
    finish();
  }, []);
  return <main className="auth-callback"><section><img src="/framex-logo.png" alt="FrameX"/><p className="eyebrow">FRAME X GROCERY APP</p><h1>{message}</h1><p>Do not close this page.</p></section></main>;
}
