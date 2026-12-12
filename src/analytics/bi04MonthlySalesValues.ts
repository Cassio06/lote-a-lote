/**
 * BI-04 · Apuração mensal de vendas dos meses pré-corte sem ambiguidade, somente leitura.
 *
 * Adapta a resposta de `public.query_opening_monthly_sales_values(p_company_id, p_from_month, p_to_month)`
 * para um cartão do "Consolidado conciliado". Este módulo NÃO soma meses, NÃO libera mês no consolidado,
 * NÃO promove `snapshotFreshness`, NÃO alimenta `byMonth` e NÃO mistura lucro após despesas, patrimônio,
 * recordes ou fechamento. Cada mês vai para o cartão e para a exportação com o valor apurado pelo
 * servidor ou com o motivo de não haver valor.
 *
 * Forma esperada:
 *   - `{ companyId, status: 'proof_unverified' }`;
 *   - `{ companyId, status: 'ready', openingId, referenceDate, boundReviewVersion, months }`, em que cada
 *     mês é `candidate` (receita líquida, custo reconhecido e lucro de vendas como string decimal inteira
 *     exata e com sinal; lucro = receita - custo), `no_data` (sem valores) ou `blocked` (sem valores, com
 *     um motivo conhecido). Só meses inteiros anteriores ao corte, dentro do pedido, em ordem, até 120.
 */
import { parseAggregateMoneyCents, type AggregateMoneyCents } from '../domain/contracts'
import type { PersistedOpeningState } from '../migration/openingTypes'
import type { Bi04SourceInput, Bi04SourceUnavailableReason } from './bi04Types'
import { compareCompetenceMonthKeys, parseCompetenceMonthKey } from './domain'
import type { CompetenceMonthKey } from './types'

export const BI04_MONTHLY_SALES_VALUES_RPC = 'query_opening_monthly_sales_values' as const
export const BI04_MONTHLY_SALES_VALUES_CONTRACT_VERSION = 'bi04-monthly-sales-values.v1' as const
export const BI04_MONTHLY_SALES_VALUES_MAX_MONTHS = 120

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const SIGNED_EXACT_INTEGER = /^-?(0|[1-9][0-9]*)$/
const VALUE_KEYS = ['netRevenueCents', 'recognizedCostCents', 'salesProfitCents'] as const

export const BI04_MONTHLY_SALES_BLOCK_REASONS = [
  'month_outside_attested_window',
  'overlap_unresolved',
  'linked_values_pending',
  'operational_value_basis_pending',
  'incomplete_cost_or_revenue',
] as const

export type Bi04MonthlySalesBlockReason = (typeof BI04_MONTHLY_SALES_BLOCK_REASONS)[number]

export const BI04_MONTHLY_SALES_BLOCK_LABELS: Record<Bi04MonthlySalesBlockReason, string> = {
  month_outside_attested_window: 'Fora da janela atestada na abertura',
  overlap_unresolved: 'Sobreposição entre legado e aplicativo sem decisão',
  linked_values_pending: 'Vínculo entre as fontes sem equivalência comprovada',
  operational_value_basis_pending: 'Ajuste, encargo ou descarte aguarda decisão da base de valores',
  incomplete_cost_or_revenue: 'Custo ou receita incompleto',
}

export const BI04_MONTHLY_SALES_NO_DATA_LABEL = 'Sem vendas no mês'
export const BI04_MONTHLY_SALES_SCOPE_NOTE =
  'Cada mês é apurado sozinho, só com vendas em meses inteiros anteriores ao corte. Não inclui despesas, patrimônio nem caixa, não soma meses e não altera os totais do consolidado.'

// -----------------------------------------------------------------------------
// Leitura validada da RPC
// -----------------------------------------------------------------------------

export type Bi04MonthlySalesValuesMonthRead =
  | {
      readonly competenceKey: CompetenceMonthKey
      readonly status: 'candidate'
      readonly netRevenueCents: AggregateMoneyCents
      readonly recognizedCostCents: AggregateMoneyCents
      readonly salesProfitCents: AggregateMoneyCents
    }
  | { readonly competenceKey: CompetenceMonthKey; readonly status: 'no_data' }
  | {
      readonly competenceKey: CompetenceMonthKey
      readonly status: 'blocked'
      readonly reason: Bi04MonthlySalesBlockReason
    }

export type Bi04MonthlySalesValuesRead =
  | { readonly status: 'proof_unverified'; readonly companyId: string }
  | {
      readonly status: 'ready'
      readonly companyId: string
      readonly openingId: string
      readonly referenceDate: string
      readonly boundReviewVersion: string
      readonly months: readonly Bi04MonthlySalesValuesMonthRead[]
    }

type Raw = Record<string, unknown>

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value === value.trim() ? value : null
}

function isoDate(value: unknown): string | null {
  const candidate = text(value)
  if (!candidate || !ISO_DATE.test(candidate)) return null
  const parsed = new Date(`${candidate}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== candidate ? null : candidate
}

function monthKey(value: unknown): CompetenceMonthKey | null {
  if (typeof value !== 'string') return null
  try {
    const parsed = parseCompetenceMonthKey(value)
    return parsed.competenceKey === value && parsed.competenceYear >= 1970 && parsed.competenceYear <= 2100
      ? parsed.competenceKey
      : null
  } catch {
    return null
  }
}

function signedCents(value: unknown): AggregateMoneyCents | null {
  if (typeof value !== 'string' || value === '-0' || !SIGNED_EXACT_INTEGER.test(value)) return null
  return parseAggregateMoneyCents(value, { allowNegative: true })
}

function isBlockReason(value: unknown): value is Bi04MonthlySalesBlockReason {
  return typeof value === 'string' && (BI04_MONTHLY_SALES_BLOCK_REASONS as readonly string[]).includes(value)
}

function parseMonth(raw: unknown): Bi04MonthlySalesValuesMonthRead | null {
  if (!isRecord(raw)) return null
  const competenceKey = monthKey(raw.competenceKey)
  if (!competenceKey) return null
  const hasValues = VALUE_KEYS.some((key) => key in raw)

  switch (raw.status) {
    case 'candidate': {
      const netRevenueCents = signedCents(raw.netRevenueCents)
      const recognizedCostCents = signedCents(raw.recognizedCostCents)
      const salesProfitCents = signedCents(raw.salesProfitCents)
      if (netRevenueCents === null || recognizedCostCents === null || salesProfitCents === null) return null
      if ('reason' in raw || salesProfitCents !== netRevenueCents - recognizedCostCents) return null
      return { competenceKey, status: 'candidate', netRevenueCents, recognizedCostCents, salesProfitCents }
    }
    case 'no_data':
      return hasValues || 'reason' in raw ? null : { competenceKey, status: 'no_data' }
    case 'blocked':
      return hasValues || !isBlockReason(raw.reason) ? null : { competenceKey, status: 'blocked', reason: raw.reason }
    default:
      return null
  }
}

/** `null` para qualquer resposta que não tenha exatamente a forma e a coerência esperadas. */
export function parseOpeningMonthlySalesValues(raw: unknown): Bi04MonthlySalesValuesRead | null {
  if (!isRecord(raw)) return null
  const companyId = text(raw.companyId)
  if (!companyId) return null

  if (raw.status === 'proof_unverified') {
    return 'months' in raw ? null : { status: 'proof_unverified', companyId }
  }
  if (raw.status !== 'ready') return null

  const openingId = text(raw.openingId)
  const referenceDate = isoDate(raw.referenceDate)
  const boundReviewVersion = text(raw.boundReviewVersion)
  if (!openingId || !referenceDate || !boundReviewVersion) return null
  if (!Array.isArray(raw.months) || raw.months.length > BI04_MONTHLY_SALES_VALUES_MAX_MONTHS) return null

  const months: Bi04MonthlySalesValuesMonthRead[] = []
  for (const item of raw.months) {
    const month = parseMonth(item)
    const previous = months.at(-1)
    // Em ordem estrita: sem repetição nem mês fora de lugar.
    if (!month || (previous && compareCompetenceMonthKeys(previous.competenceKey, month.competenceKey) >= 0)) {
      return null
    }
    months.push(month)
  }
  return { status: 'ready', companyId, openingId, referenceDate, boundReviewVersion, months }
}

// -----------------------------------------------------------------------------
// Apuração para o Painel
// -----------------------------------------------------------------------------

export type Bi04MonthlySalesValuesStatus = 'ready' | 'proof_unverified' | 'read_unavailable'
export type Bi04MonthlySalesValuesUnreadableReason = Bi04SourceUnavailableReason | 'inconsistent_response'

/** Recorte pedido ao servidor: o domínio confere que a resposta ficou dentro dele. */
export interface Bi04MonthlySalesValuesRequest {
  readonly fromMonth: CompetenceMonthKey
  readonly toMonth: CompetenceMonthKey
}

export interface Bi04MonthlySalesValuesInput extends Bi04MonthlySalesValuesRequest {
  readonly evidence: Bi04SourceInput<Bi04MonthlySalesValuesRead>
}

export interface Bi04MonthlySalesValues {
  readonly contractVersion: typeof BI04_MONTHLY_SALES_VALUES_CONTRACT_VERSION
  readonly status: Bi04MonthlySalesValuesStatus
  /** Escopo fixo: só vendas, só meses inteiros antes do corte. */
  readonly scope: 'pre_cutoff_sales_only'
  /** Invariantes: este cartão nunca libera mês, nunca entra em total e nunca soma meses. */
  readonly releasesMonths: false
  readonly affectsTotals: false
  readonly referenceDate: string | null
  readonly fromMonth: CompetenceMonthKey
  readonly toMonth: CompetenceMonthKey
  readonly months: readonly Bi04MonthlySalesValuesMonthRead[]
  readonly candidateMonthCount: number
  readonly noDataMonthCount: number
  readonly blockedMonthCount: number
  readonly unreadableReason: Bi04MonthlySalesValuesUnreadableReason | null
}

function view(
  request: Bi04MonthlySalesValuesRequest,
  status: Bi04MonthlySalesValuesStatus,
  overrides: Partial<Pick<Bi04MonthlySalesValues, 'referenceDate' | 'months' | 'unreadableReason'>> = {},
): Bi04MonthlySalesValues {
  const months = overrides.months ?? []
  const count = (kind: Bi04MonthlySalesValuesMonthRead['status']) => months.filter((month) => month.status === kind).length
  return {
    contractVersion: BI04_MONTHLY_SALES_VALUES_CONTRACT_VERSION,
    status,
    scope: 'pre_cutoff_sales_only',
    releasesMonths: false,
    affectsTotals: false,
    referenceDate: overrides.referenceDate ?? null,
    fromMonth: request.fromMonth,
    toMonth: request.toMonth,
    months,
    candidateMonthCount: count('candidate'),
    noDataMonthCount: count('no_data'),
    blockedMonthCount: count('blocked'),
    unreadableReason: overrides.unreadableReason ?? null,
  }
}

function unreadable(request: Bi04MonthlySalesValuesRequest, reason: Bi04MonthlySalesValuesUnreadableReason) {
  return view(request, 'read_unavailable', { unreadableReason: reason })
}

/** O mês só é "totalmente pré-corte" se o último dia dele não passa do corte (inclusive). */
function endsOnOrBefore(key: CompetenceMonthKey, referenceDate: string): boolean {
  const { competenceYear, competenceMonth } = parseCompetenceMonthKey(key)
  const lastDay = new Date(Date.UTC(competenceYear, competenceMonth, 0)).getUTCDate()
  return `${key}-${String(lastDay).padStart(2, '0')}` <= referenceDate
}

/**
 * Confere a resposta contra a empresa, a abertura confirmada, o corte, a versão da revisão e o pedido.
 * Resposta de outra empresa, de outra abertura ou incoerente degrada o cartão; nunca vira valor.
 */
export function evaluateBi04MonthlySalesValues(params: {
  readonly companyId: string
  readonly persistedOpening: PersistedOpeningState
  readonly input: Bi04MonthlySalesValuesInput
}): Bi04MonthlySalesValues {
  const { companyId, persistedOpening, input } = params
  const request = { fromMonth: input.fromMonth, toMonth: input.toMonth }
  if (input.evidence.status !== 'loaded') return unreadable(request, input.evidence.reason)
  const read = input.evidence.data
  if (read.companyId !== companyId) return unreadable(request, 'scope_mismatch')
  if (read.status === 'proof_unverified') return view(request, 'proof_unverified')

  if (
    read.openingId !== persistedOpening.openingId ||
    read.referenceDate !== persistedOpening.referenceDate ||
    read.boundReviewVersion !== persistedOpening.reviewVersion
  ) {
    return unreadable(request, 'scope_mismatch')
  }
  const outsideRequest = read.months.some(
    (month) =>
      compareCompetenceMonthKeys(month.competenceKey, request.fromMonth) < 0 ||
      compareCompetenceMonthKeys(month.competenceKey, request.toMonth) > 0 ||
      !endsOnOrBefore(month.competenceKey, read.referenceDate),
  )
  if (outsideRequest) return unreadable(request, 'inconsistent_response')
  return view(request, 'ready', { referenceDate: read.referenceDate, months: read.months })
}

function monthIndex(key: CompetenceMonthKey): number {
  const { competenceYear, competenceMonth } = parseCompetenceMonthKey(key)
  return competenceYear * 12 + (competenceMonth - 1)
}

function keyOfIndex(index: number): CompetenceMonthKey {
  const year = Math.floor(index / 12)
  return `${String(year).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}` as CompetenceMonthKey
}

/**
 * Recorte a pedir ao servidor: o período do Painel limitado aos meses inteiros anteriores ao corte e a
 * no máximo 120 meses (os mais recentes). `null` quando o período não tem nenhum mês pré-corte.
 */
export function resolveBi04MonthlySalesValuesRequest(
  period: { readonly startMonth: CompetenceMonthKey; readonly endMonth: CompetenceMonthKey },
  referenceDate: string,
): Bi04MonthlySalesValuesRequest | null {
  const cutoffMonth = referenceDate.slice(0, 7) as CompetenceMonthKey
  const lastPreCutoff = endsOnOrBefore(cutoffMonth, referenceDate) ? monthIndex(cutoffMonth) : monthIndex(cutoffMonth) - 1
  const to = Math.min(monthIndex(period.endMonth), lastPreCutoff)
  const from = Math.max(monthIndex(period.startMonth), to - (BI04_MONTHLY_SALES_VALUES_MAX_MONTHS - 1))
  return from > to ? null : { fromMonth: keyOfIndex(from), toMonth: keyOfIndex(to) }
}
