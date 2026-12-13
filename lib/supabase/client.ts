import { createClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/** Browser client only. Never put the service-role secret in this application. */
export const supabase = url && anonKey ? createClient(url, anonKey) : null;
