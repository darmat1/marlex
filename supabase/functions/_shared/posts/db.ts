import { createClient } from 'npm:@supabase/supabase-js@2';
import { requireEnv } from './env.ts';

// Service-role client. The post tables have RLS on and no policies, so only Edge Functions reach them.
export const db = createClient(requireEnv('SUPABASE_URL'), requireEnv('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

export const COVERS = 'post-covers'; // public: Telegram needs the URL for the large preview
export const REFS = 'post-cover-refs'; // private: the site gets signed URLs

/**
 * Unwraps a supabase-js result or throws its error. The client has no generated Database types,
 * so rows come back untyped and callers annotate them (`const rows: Post[] = must(...)`).
 */
// deno-lint-ignore no-explicit-any
export function must(result: { data: unknown; error: { message: string } | null }): any {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}
