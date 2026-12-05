import { createClient } from '@supabase/supabase-js'
import { env } from '../env'

/**
 * Service-role client. Only ever used on the server; it bypasses RLS
 * and must never be bundled into the browser application.
 */
export const supabaseAdmin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
})
