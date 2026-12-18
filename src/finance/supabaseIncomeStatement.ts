import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import { parseMoneyCents } from '../domain/contracts'
import type { ExpenseStatement } from './expenses'
import { cents, MONEY_KEYS, type IncomeStatement, type IncomeStatementMonth, type IncomeStatementReader } from './incomeStatement'

async function readGeneralCharges(client: SupabaseClient, companyId: string, month: IncomeStatementMonth) {
  if (cents(month.feesCents) <= 0n && cents(month.freightCents) <= 0n) return month
  const { data, error } = await client.rpc('query_expenses', { p_company_id: companyId, p_month: month.month })
  const statement = data as ExpenseStatement | null
  if (error || statement?.companyId !== companyId || statement.month !== month.month ||
    !Array.isArray(statement.expenses)) return month

  let fees = 0n
  let freight = 0n
  for (const expense of statement.expenses) {
    if (expense.status === 'cancelled') continue
    if (expense.category === 'sales_fees') fees += BigInt(parseMoneyCents(expense.amountCents))
    if (expense.category === 'shipping_packaging') freight += BigInt(parseMoneyCents(expense.amountCents))
  }
  return { ...month, generalCharges: { feesCents: String(fees), freightCents: String(freight) } }
}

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
      // O aviso é complementar. Uma falha na consulta de despesas preserva as linhas da DRE.
      const months = await Promise.all(data.months.map(month =>
        readGeneralCharges(client, companyId, month).catch(() => month),
      ))
      return { ok: true, data: { ...data, months } }
    } catch {
      return { ok: false, code: 'network', message }
    }
  }
}
