import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import { parseAggregateMoneyCents } from '../domain/contracts'
import type { MeiObligations } from './meiObligations'
import type { FinanceService } from './types'

export function createMeiObligationsReader(client: SupabaseClient): NonNullable<FinanceService['queryMeiObligations']> {
  return async (companyId, { month, year, home } = {}) => {
    const message = 'Não foi possível consultar as obrigações do MEI.'
    try {
      const { data, error } = await client.rpc('query_mei_obligations', {
        p_company_id: companyId, p_month: month ? month + '-01' : null, p_year: year ?? null, p_home: home ?? false,
      })
      if (error) {
        if (isExpiredSessionError(error.code, error.message)) return { ok: false, code: 'session_expired', message }
        return { ok: false, code: error.code === '42501' ? 'forbidden' : 'unknown', message }
      }
      const result = data as MeiObligations
      if (!result || result.companyId !== companyId || !Array.isArray(result.items) ||
        !Array.isArray(result.reminders) || !Array.isArray(result.confirmations)) return { ok: false, code: 'unknown', message }
      if (result.monthReport) {
        for (const amount of [result.monthReport.withInvoiceCents, result.monthReport.withoutInvoiceCents, result.monthReport.totalCents]) {
          parseAggregateMoneyCents(amount, { allowNegative: true })
        }
      }
      if (result.annualReport) parseAggregateMoneyCents(result.annualReport.commerceCents, { allowNegative: true })
      return { ok: true, data: result }
    } catch {
      return { ok: false, code: 'network', message }
    }
  }
}
