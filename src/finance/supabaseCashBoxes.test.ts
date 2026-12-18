import type { SupabaseClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import type { BoxStatement } from './cashBoxes'
import { createCashBoxesReader } from './supabaseCashBoxes'

const totals = { recommended: '10', received: '100', saved: '5', used: '0' }
const statement: BoxStatement = {
  companyId: 'empresa', month: '2026-12',
  balances: { free: '1000', tax_reserve: '50', warranty_reserve: '0', emergency_reserve: '0', available_profit: '0' },
  basisPoints: 400, januaryRate: 400, period: totals, year: totals, missing: '5', events: [],
}
const client = (response: { data?: unknown; error?: { code?: string; message?: string } }) =>
  ({ rpc: vi.fn(async () => ({ data: null, error: null, ...response })) }) as unknown as SupabaseClient

it('lê as caixinhas do mês pedido', async () => {
  const supabase = client({ data: statement })
  expect(await createCashBoxesReader(supabase)('empresa', '2026-12')).toEqual({ ok: true, data: statement })
  expect(supabase.rpc).toHaveBeenCalledWith('query_cash_boxes', { p_company_id: 'empresa', p_month: '2026-12-01' })
})

it.each([
  [null, false],
  [{ companyId: 'empresa', openingCashBalanceCents: '0' }, true],
  [{ companyId: 'outra', openingCashBalanceCents: '1000' }, false],
])('verifica o saldo de abertura para o Início (%j)', async (opening, expected) => {
  const rpc = vi.fn(async (name: string) => ({
    data: name === 'query_cash_boxes' ? statement : { companyId: 'empresa', opening },
    error: null,
  }))
  const supabase = { rpc } as unknown as SupabaseClient
  expect(await createCashBoxesReader(supabase, { checkOpeningCash: true })('empresa', '2026-12'))
    .toMatchObject({ ok: true, data: { hasConfirmedOpeningCash: expected } })
  expect(rpc.mock.calls.map(([name]) => name)).toEqual(['query_opening_cash_position', 'query_cash_boxes'])
})

it('distingue sessão expirada, falta de permissão e resposta de outra empresa', async () => {
  expect(await createCashBoxesReader(client({ error: { code: 'PGRST301' } }))('empresa', '2026-12'))
    .toMatchObject({ ok: false, code: 'session_expired' })
  expect(await createCashBoxesReader(client({ error: { code: '42501' } }))('empresa', '2026-12'))
    .toMatchObject({ ok: false, code: 'forbidden' })
  expect(await createCashBoxesReader(client({ data: { ...statement, companyId: 'outra' } }))('empresa', '2026-12'))
    .toMatchObject({ ok: false, code: 'unknown' })
  expect(await createCashBoxesReader(client({ data: { ...statement, balances: { ...statement.balances, tax_reserve: 'x' } } }))('empresa', '2026-12'))
    .toMatchObject({ ok: false, code: 'network' })
})
