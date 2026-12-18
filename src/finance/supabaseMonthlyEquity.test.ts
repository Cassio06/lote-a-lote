import type { SupabaseClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import { valuedMonth, type MonthlyEquity } from './monthlyEquity'
import { createMonthlyEquityReader } from './supabaseMonthlyEquity'

const reader = (response: object) => {
  const rpc = vi.fn().mockResolvedValue(response)
  return { rpc, read: createMonthlyEquityReader({ rpc } as unknown as SupabaseClient) }
}

const report: MonthlyEquity = {
  companyId: 'empresa', businessDate: '2026-12-18', cutoffDate: '2026-11-18',
  months: [{ month: '2026-10-01', status: 'before_cutoff' }, valuedMonth('2026-12-01', { equityCents: null, stockCents: null })],
}

it('consulta os meses da empresa', async () => {
  const { rpc, read } = reader({ data: report, error: null })
  expect(await read('empresa', '2026-10-01', '2026-12-01')).toEqual({ ok: true, data: report })
  expect(rpc).toHaveBeenCalledWith('query_monthly_equity', {
    p_company_id: 'empresa', p_from_month: '2026-10-01', p_to_month: '2026-12-01',
  })
})

it('recusa resposta de outra empresa ou incompleta e reconhece sessão expirada', async () => {
  const broken = { ...valuedMonth('2026-12-01'), reservesCents: undefined }
  for (const data of [{ ...report, companyId: 'outra' }, { companyId: 'empresa' }, { ...report, months: [broken] }]) {
    expect(await reader({ data, error: null }).read('empresa', '2026-12-01', '2026-12-01'))
      .toMatchObject({ ok: false, code: 'unknown' })
  }
  expect(await reader({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } })
    .read('empresa', '2026-12-01', '2026-12-01')).toMatchObject({ ok: false, code: 'session_expired' })
})
