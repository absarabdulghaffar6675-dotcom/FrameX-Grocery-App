'use client';

import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase/client';

function safeNext(raw: string | null) {
  return raw && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
}

export default function AuthCallbackPage() {
  const [message, setMessage] = useState('Completing your secure sign-in…');
  useEffect(() => {
    async function finish() {
      if (!supabase) { setMessage('Supabase is not configured for this deployment.'); return; }
      const params = new URLSearchParams(window.location.search);
      const failure = params.get('error_description') || params.get('error');
      if (failure) { setMessage(`Sign-in failed: ${failure}`); return; }

      const code = params.get('code');
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) { setMessage(`Verification failed: ${error.message}`); return; }
      }

      const type = params.get('type');
      const nextTarget = type === 'recovery' ? '/reset-password' : safeNext(params.get('next'));
      if (nextTarget === '/reset-password') {
        location.replace('/reset-password');
        return;
      }

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setMessage('Session was not returned. Try again, or use email sign-in.'); return; }

      const { data: profile } = await supabase
        .from('profiles')
        .select('is_platform_admin')
        .eq('id', user.id)
        .single();
      if (profile?.is_platform_admin) {
        sessionStorage.removeItem('framex_google_signup');
        location.replace('/admin');
        return;
      }

      const { data: shop } = await supabase
        .from('shops')
        .select('is_setup_complete')
        .eq('owner_id', user.id)
        .single();

      const savedRegistration = sessionStorage.getItem('framex_google_signup');
      if (savedRegistration && shop?.is_setup_complete === false) {
        try {
          const details = JSON.parse(savedRegistration) as { full_name: string; phone: string; shop_name: string; address: string };
          const { error: profileError } = await supabase
            .from('profiles')
            .update({ full_name: details.full_name, phone: details.phone })
            .eq('id', user.id);
          if (profileError) { setMessage(`Google sign-in succeeded, but profile setup failed: ${profileError.message}`); return; }
          const { error: shopError } = await supabase
            .from('shops')
            .update({
              name: details.shop_name,
              address: details.address,
              phone: details.phone,
              is_setup_complete: true,
            })
            .eq('owner_id', user.id);
          if (shopError) { setMessage(`Google sign-in succeeded, but shop setup failed: ${shopError.message}`); return; }
          sessionStorage.removeItem('framex_google_signup');
        } catch {
          sessionStorage.removeItem('framex_google_signup');
        }
        location.replace(nextTarget);
        return;
      }
      sessionStorage.removeItem('framex_google_signup');

      if (!shop || shop.is_setup_complete === false) {
        await supabase.rpc('cleanup_incomplete_google_user');
        await supabase.auth.signOut();
        location.replace('/signup?notice=create-first');
        return;
      }

      location.replace(nextTarget);
    }
    finish();
  }, []);
  return <main className="auth-callback"><section><img src="/framex-logo.png" alt="FrameX"/><p className="eyebrow">FRAME X GROCERY APP</p><h1>{message}</h1><p>Do not close this page.</p></section></main>;
}
