import type { SupabaseClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import { emptyMonth } from './incomeStatement'
import { createIncomeStatementReader } from './supabaseIncomeStatement'

const reader = (response: object) => {
  const rpc = vi.fn().mockResolvedValue(response)
  return { rpc, read: createIncomeStatementReader({ rpc } as unknown as SupabaseClient) }
}

it('consulta os meses da empresa', async () => {
  const data = { companyId: 'empresa', months: [emptyMonth('2026-12-01')] }
  const { rpc, read } = reader({ data, error: null })
  expect(await read('empresa', '2026-12-01', '2026-12-01')).toEqual({ ok: true, data })
  expect(rpc).toHaveBeenCalledWith('query_income_statement', {
    p_company_id: 'empresa', p_from_month: '2026-12-01', p_to_month: '2026-12-01',
  })
})

it('usa somente despesas das duas categorias, vigentes no mês, para complementar o aviso', async () => {
  const month = { ...emptyMonth('2026-12-01'), feesCents: '600', freightCents: '800', resultCents: '1200' }
  const { rpc, read } = reader({ data: { companyId: 'empresa', months: [month] }, error: null })
  rpc.mockResolvedValueOnce({ data: { companyId: 'empresa', months: [month] }, error: null })
    .mockResolvedValueOnce({
      data: {
        companyId: 'empresa', month: month.month,
        expenses: [
          { category: 'sales_fees', amountCents: 100, status: 'open' },
          { category: 'sales_fees', amountCents: 200, status: 'cancelled' },
          { category: 'shipping_packaging', amountCents: 300, status: 'paid' },
          { category: 'marketing', amountCents: 500, status: 'open' },
        ],
      },
      error: null,
    })
  expect(await read('empresa', month.month, month.month)).toEqual({
    ok: true,
    data: { companyId: 'empresa', months: [{ ...month, generalCharges: { feesCents: '100', freightCents: '300' } }] },
  })
  expect(rpc).toHaveBeenNthCalledWith(2, 'query_expenses', { p_company_id: 'empresa', p_month: month.month })
})

it('recusa resposta de outra empresa ou incompleta e reconhece sessão expirada', async () => {
  for (const data of [{ companyId: 'outra', months: [] }, { companyId: 'empresa' },
    { companyId: 'empresa', months: [{ month: '2026-12-01' }] }]) {
    expect(await reader({ data, error: null }).read('empresa', '2026-12-01', '2026-12-01'))
      .toMatchObject({ ok: false, code: 'unknown' })
  }
  expect(await reader({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } })
    .read('empresa', '2026-12-01', '2026-12-01')).toMatchObject({ ok: false, code: 'session_expired' })
})
