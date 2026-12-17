import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import { parseAggregateMoneyCents } from '../domain/contracts'
import { fiscalRegimes, fiscalWarnings, type FiscalRevenue } from './fiscalRevenue'
import type { FinanceService } from './types'

export function createFiscalRevenueReader(client: SupabaseClient): NonNullable<FinanceService['queryFiscalRevenue']> {
  return async (companyId, year, alertOnly = false) => {
    const message = 'Não foi possível consultar o limite do regime.'
    try {
      const { data, error } = await client.rpc('query_fiscal_revenue', {
        p_company_id: companyId, p_year: year, p_alert_only: alertOnly,
      })
      if (error) {
        if (isExpiredSessionError(error.code, error.message)) return { ok: false, code: 'session_expired', message }
        return { ok: false, code: error.code === '42501' ? 'forbidden' : 'unknown', message }
      }
      if (alertOnly && data === null) return { ok: true, data: null }
      const result = data as FiscalRevenue
      const month = /^\d{4}-(0[1-9]|1[0-2])$/
      if (!result || result.companyId !== companyId || (year !== null && result.year !== year) ||
        !Number.isInteger(result.year) || result.year < 1970 || result.year > 2100 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(result.businessDate) ||
        (result.regime !== null && !fiscalRegimes.includes(result.regime)) ||
        !fiscalWarnings.includes(result.warning) || typeof result.nearCeiling !== 'boolean' ||
        (result.toleranceBasisPoints !== null && (!Number.isInteger(result.toleranceBasisPoints) ||
          result.toleranceBasisPoints < 0 || result.toleranceBasisPoints > 10000)) ||
        ![result.forecastMonth, result.ceilingForecastMonth].every(value => value === null || month.test(value)) ||
        !Array.isArray(result.months) || result.months.length > 12 ||
        !result.months.every(row => month.test(row.month) && row.month.startsWith(result.year + '-'))) {
        return { ok: false, code: 'unknown', message }
      }
      for (const cents of [result.configuredLimitCents, result.limitCents, result.ceilingCents, result.remainingCents]) {
        if (cents !== null) parseAggregateMoneyCents(cents)
      }
      for (const cents of [result.revenueCents, ...result.months.map(row => row.revenueCents)]) {
        parseAggregateMoneyCents(cents, { allowNegative: true })
      }
      if (result.usedBasisPoints !== null) parseAggregateMoneyCents(result.usedBasisPoints, { allowNegative: true })
      return { ok: true, data: result }
    } catch {
      return { ok: false, code: 'network', message }
    }
  }
}
