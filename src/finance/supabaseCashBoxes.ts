import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import { parseAggregateMoneyCents, parseMoneyCents } from '../domain/contracts'
import { boxes, type BoxStatement } from './cashBoxes'
import type { FinanceService } from './types'

/** Leitura das caixinhas; usada pelo Financeiro e pelos indicadores do Início. */
export function createCashBoxesReader(
  client: SupabaseClient,
  { checkOpeningCash = false } = {},
): NonNullable<FinanceService['queryCashBoxes']> {
  return async (companyId, month) => {
    const failure = 'Não foi possível consultar as caixinhas.'
    try {
      let hasConfirmedOpeningCash = false
      // As duas leituras saem juntas, como uma só ida ao servidor do ponto de vista da tela.
      const [position, boxesRead] = await Promise.all([
        checkOpeningCash ? client.rpc('query_opening_cash_position', { p_company_id: companyId }) : Promise.resolve(null),
        client.rpc('query_cash_boxes', { p_company_id: companyId, p_month: month + '-01' }),
      ])
      if (position) {
        if (position.error && isExpiredSessionError(position.error.code, position.error.message)) {
          return { ok: false, code: 'session_expired', message: 'Sua sessão expirou. Entre novamente para continuar.' }
        }
        const opening = position.data?.opening
        hasConfirmedOpeningCash = !position.error && position.data?.companyId === companyId &&
          opening?.companyId === companyId && typeof opening.openingCashBalanceCents === 'string' &&
          /^\d+$/.test(opening.openingCashBalanceCents)
      }
      const { data, error } = boxesRead
      if (error) {
        if (isExpiredSessionError(error.code, error.message)) {
          return { ok: false, code: 'session_expired', message: 'Sua sessão expirou. Entre novamente para continuar.' }
        }
        return { ok: false, code: error.code === '42501' ? 'forbidden' : 'unknown', message: failure }
      }
      const result = data as BoxStatement
      if (result.companyId !== companyId || result.month !== month ||
        ![result.basisPoints, result.januaryRate].every(rate => rate === null ||
          (Number.isInteger(rate) && rate >= 0 && rate <= 10000)) ||
        !Array.isArray(result.events) || !result.events.every(row => row.id && boxes.includes(row.source) &&
          boxes.includes(row.target) && row.source !== row.target && row.effectiveDate.startsWith(month + '-') &&
          (row.kind === 'transfer' || row.kind === 'use') && parseMoneyCents(row.amountCents) > 0)) {
        return { ok: false, code: 'unknown', message: failure }
      }
      for (const box of boxes) parseAggregateMoneyCents(result.balances[box], { allowNegative: box === 'free' })
      for (const totals of [result.period, result.year]) {
        if (totals.recommended !== null) parseAggregateMoneyCents(totals.recommended, { allowNegative: true })
        parseAggregateMoneyCents(totals.saved, { allowNegative: true })
        parseAggregateMoneyCents(totals.used)
        parseAggregateMoneyCents(totals.received)
      }
      parseAggregateMoneyCents(result.missing)
      return { ok: true, data: checkOpeningCash ? { ...result, hasConfirmedOpeningCash } : result }
    } catch {
      return { ok: false, code: 'network', message: failure }
    }
  }
}
