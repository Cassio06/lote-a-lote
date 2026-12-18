import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import { MONEY_KEYS, type IncomeStatement, type IncomeStatementReader } from './incomeStatement'

export function createIncomeStatementReader(client: SupabaseClient): IncomeStatementReader {
  return async (companyId, fromMonth, toMonth) => {
    const message = 'Não foi possível calcular o resultado.'
    try {
      const { data: raw, error } = await client.rpc('query_income_statement', {
        p_company_id: companyId, p_from_month: fromMonth, p_to_month: toMonth,
      })
      if (error && isExpiredSessionError(error.code, error.message)) return { ok: false, code: 'session_expired', message }
      const data = raw as IncomeStatement | null
      if (error || data?.companyId !== companyId || !Array.isArray(data.months)
        || !data.months.every(month => month.gaps && month.otherByCategory
          && MONEY_KEYS.every(key => /^-?\d+$/.test(month[key])))) return { ok: false, code: 'unknown', message }
      return { ok: true, data }
    } catch {
      return { ok: false, code: 'network', message }
    }
  }
}
