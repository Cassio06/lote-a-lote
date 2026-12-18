import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import type { WarrantyCostReportReader, WarrantyCostReport } from './warrantyCosts'

export function createWarrantyCostReportReader(client: SupabaseClient): WarrantyCostReportReader {
  return async (companyId, from, through) => {
    const message = 'Não foi possível consultar o custo das garantias.'
    try {
      const { data: raw, error } = await client.rpc('query_warranty_cost_report', {
        p_company_id: companyId, p_from: from, p_through: through,
      })
      if (error && isExpiredSessionError(error.code, error.message)) return { ok: false, code: 'session_expired', message }
      const data = raw as WarrantyCostReport | null
      if (error || !data || typeof data.totalCents !== 'string' || !Array.isArray(data.byType)
        || !Array.isArray(data.byCategory) || !Array.isArray(data.byProduct)) return { ok: false, code: 'unknown', message }
      return { ok: true, data }
    } catch {
      return { ok: false, code: 'network', message }
    }
  }
}
