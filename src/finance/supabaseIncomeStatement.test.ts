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

it('recusa resposta de outra empresa ou incompleta e reconhece sessão expirada', async () => {
  for (const data of [{ companyId: 'outra', months: [] }, { companyId: 'empresa' },
    { companyId: 'empresa', months: [{ month: '2026-12-01' }] }]) {
    expect(await reader({ data, error: null }).read('empresa', '2026-12-01', '2026-12-01'))
      .toMatchObject({ ok: false, code: 'unknown' })
  }
  expect(await reader({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } })
    .read('empresa', '2026-12-01', '2026-12-01')).toMatchObject({ ok: false, code: 'session_expired' })
})
