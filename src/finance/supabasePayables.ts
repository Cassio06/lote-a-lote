import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import type { Category } from './expenses'
import type { FinanceService } from './types'

/** Leitura leve para o Início, sem carregar o serviço financeiro inteiro. */
export function createPayablesReader(client: SupabaseClient): NonNullable<FinanceService['queryPayables']> {
  return async (companyId) => {
    const message = 'Não foi possível conferir as contas a pagar.'
    try {
      // A consulta ordena as abertas pelo vencimento: as que interessam vêm primeiro.
      const { data, error } = await client.rpc('query_company_financial_overview', {
        p_company_id: companyId, p_date_from: null, p_date_to: null, p_origin: null,
        p_obligation_status: 'open_or_partial', p_acquisition_id: null,
        p_obligations_limit: 200, p_obligations_offset: 0, p_cash_limit: 1, p_cash_offset: 0,
      })
      if (error) {
        if (isExpiredSessionError(error.code, error.message)) return { ok: false, code: 'session_expired', message }
        return { ok: false, code: error.code === '42501' ? 'forbidden' : 'unknown', message }
      }
      const result = data as {
        company_id?: string
        business_date?: string
        obligations?: readonly { due_date: string | null; expense_category?: string | null }[]
      } | null
      if (!result || result.company_id !== companyId || !/^\d{4}-\d{2}-\d{2}$/.test(result.business_date ?? '') ||
        !Array.isArray(result.obligations)) return { ok: false, code: 'unknown', message }
      return {
        ok: true,
        data: {
          companyId,
          businessDate: result.business_date!,
          items: result.obligations.map((row) => ({
            dueDate: row.due_date,
            category: (row.expense_category ?? null) as Category | null,
          })),
        },
      }
    } catch {
      return { ok: false, code: 'network', message }
    }
  }
}
