import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import {
  EQUITY_EXPLAINED_KEYS, EQUITY_MONEY_KEYS, EQUITY_OPTIONAL_KEYS,
  type EquityMonth, type MonthlyEquity, type MonthlyEquityReader,
} from './monthlyEquity'

const isCents = (value: unknown) => typeof value === 'string' && /^-?\d+$/.test(value)

function isMonth(month: EquityMonth): boolean {
  if (month.status !== 'available') return ['before_cutoff', 'future', 'no_opening'].includes(month.status)
  return Boolean(month.gaps && month.explained)
    && EQUITY_MONEY_KEYS.every(key => isCents(month[key]))
    && EQUITY_OPTIONAL_KEYS.every(key => month[key] === null || isCents(month[key]))
    && EQUITY_EXPLAINED_KEYS.every(key => isCents(month.explained[key]))
}

export function createMonthlyEquityReader(client: SupabaseClient): MonthlyEquityReader {
  return async (companyId, fromMonth, toMonth) => {
    const message = 'Não foi possível calcular o patrimônio.'
    try {
      const { data: raw, error } = await client.rpc('query_monthly_equity', {
        p_company_id: companyId, p_from_month: fromMonth, p_to_month: toMonth,
      })
      if (error && isExpiredSessionError(error.code, error.message)) return { ok: false, code: 'session_expired', message }
      const data = raw as MonthlyEquity | null
      if (error || data?.companyId !== companyId || !Array.isArray(data.months) || !data.months.every(isMonth)) {
        return { ok: false, code: 'unknown', message }
      }
      return { ok: true, data }
    } catch {
      return { ok: false, code: 'network', message }
    }
  }
}
