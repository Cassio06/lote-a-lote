import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { SupabasePublicConfig } from '../app/config'

export function createAppSupabaseClient(config: SupabasePublicConfig): SupabaseClient {
  return createClient(config.url, config.publishableKey, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  })
}
