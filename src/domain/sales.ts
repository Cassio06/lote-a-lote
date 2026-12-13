import { MAX_SAFE_CENTS } from './acquisitions'
import { parseMoneyCents, type MoneyCents } from './contracts'

/**
 * Domínio compartilhado da NEG-02 (Vendas, conversão de reserva vigente, recebíveis e encargos).
 *
 * Regras estruturais (RF-05, D-04, D-05, D-06 e NEG-02):
 * - A competência gerencial da venda pertence ao mês de `deliveryDate` (entrega/saída confirmada).
 *   A competência da compra de origem e as datas efetivas de caixa permanecem próprias.
 * - Preço de anúncio (`listedPriceCents`) é referência histórica, nunca receita.
 * - Valor cobrado (`chargedAmountCents = gross - discount`) determina o recebível do cliente.
 * - Taxa (`feeAmountCents`) e frete suportado (`sellerFreightAmountCents`) reduzem a receita
 *   líquida uma única vez (`netRevenue = charged - fee - sellerFreight`).
 * - Na retenção na fonte, o recebimento abate `grossAmountCents` do recebível, liquida
 *   `withheldFeeCents` / `withheldFreightCents` dos encargos correspondentes e registra uma
 *   única entrada líquida real no caixa (`netCashInflowCents = gross - withheld`), sem caixa
 *   duplicado nem saída separada fictícia.
 * - Na conversão de reserva vigente, o sinal líquido (`recebido - devolvido`) é reaproveitado
 *   no recebível sem criar novo movimento de caixa; os recibos originais preservam suas datas.
 *   Se `chargedAmountCents < netDepositCents`, a conversão exige tratamento prévio do excedente.
 * - Custo desconhecido permanece `null` (nunca `0`) e torna o lucro indisponível (`null`),
 *   inclusive em kits onde apenas parte das unidades possui custo conhecido, sem bloquear venda,
 *   receita ou recebimento.
 */

export const SALE_PAGE_SIZE = 25
export const MAX_SALE_PAGE_SIZE = 100

/**
 * Valor monetário em centavos exatos que admite sinal (positivo, zero ou negativo),
 * usado exclusivamente em métricas de resultado (`netRevenueAmountCents`, `profitCents`,
 * `netCashEffectCents`) enquanto valores brutos, descontos, encargos e custos seguem `MoneyCents >= 0`.
 */
export type SignedMoneyCents = MoneyCents

export type SaleStatus = 'confirmed'

export type SaleOriginKind = 'direct' | 'reservation_conversion'

export type SaleOriginFilter = 'all' | SaleOriginKind

export type SaleReceivableStatus = 'open' | 'partially_received' | 'received' | 'cancelled'

export type SaleReceivableFilter =
  | 'all'
  | 'open_or_partial'
  | SaleReceivableStatus
  | 'overdue'

export type SaleChargeKind = 'sale_fee' | 'seller_freight'

export type SaleChargeStatus = 'open' | 'partially_settled' | 'settled'

export type SaleChargeSettlementSummaryStatus = 'none' | SaleChargeStatus

export type SaleChargeFilter = 'all' | 'pending' | 'settled' | 'none'

export type SaleInstallmentStatus =
  | 'pending'
  | 'partially_received'
  | 'received'
  | 'overdue'
  | 'cancelled'

export type SaleAdjustmentKind =
  | 'physical_return'
  | 'post_sale_discount'
  | 'receivable_cancellation'

export type SaleAdjustmentCostCompleteness =
  | 'complete'
  | 'partial'
  | 'unknown'
  | 'not_applicable'

export type SaleAdjustmentLineCostState = 'known' | 'unknown' | 'not_applicable'

export type SaleAdjustmentSummaryStatus =
  | 'none'
  | 'partial_return'
  | 'full_return'
  | 'adjusted_no_return'

export type SaleRefundSourceKind = 'sale_receipt' | 'carried_reservation_payment'

export type SaleLineCostState = 'known' | 'unknown'

export type SaleLineCostOrigin =
  | 'acquisition_allocation'
  | 'acquisition_plus_direct_costs'
  | 'exchange_carried_cost'
  | 'exchange_carried_plus_direct_costs'
  | 'direct_costs_without_base'
  | 'unknown'

export type SaleCostCompleteness = 'complete' | 'partial' | 'unknown'

export type SaleCostCompletenessFilter = 'all' | 'complete' | 'incomplete'

export type SaleChannel =
  | 'direct_local'
  | 'whatsapp'
  | 'olx'
  | 'mercado_livre'
  | 'marketplace_other'
  | 'instagram'
  | 'referral'
  | 'other'

/**
 * Novas origens tipadas para evolução aditiva da trilha central `public.cash_entries`
 * (reaproveitando `FIN-01` e `NEG-01`, sem tabela paralela de caixa).
 */
export type SaleCashOrigin =
  | 'sale_receipt'
  | 'sale_fee_settlement'
  | 'sale_freight_settlement'
  | 'sale_refund'
  | 'sale_charge_recovery'

export type ReservationSaleIneligibilityReason =
  | 'expired_pending'
  | 'not_open'
  | 'missing_items'

export const SALE_STATUS_LABELS: Record<SaleStatus, string> = {
  confirmed: 'Confirmada',
}

export const SALE_ORIGIN_LABELS: Record<SaleOriginKind, string> = {
  direct: 'Venda direta',
  reservation_conversion: 'Conversão de reserva',
}

export const SALE_ORIGIN_FILTER_LABELS: Record<SaleOriginFilter, string> = {
  all: 'Todas as origens',
  direct: 'Venda direta',
  reservation_conversion: 'Conversão de reserva',
}

export const SALE_RECEIVABLE_STATUS_LABELS: Record<SaleReceivableStatus, string> = {
  open: 'A receber',
  partially_received: 'Parcialmente recebida',
  received: 'Recebida integralmente',
  cancelled: 'Saldo cancelado',
}

export const SALE_RECEIVABLE_FILTER_LABELS: Record<SaleReceivableFilter, string> = {
  all: 'Todos os recebíveis',
  open_or_partial: 'Com saldo a receber',
  open: 'A receber',
  partially_received: 'Parcialmente recebidas',
  received: 'Recebidas integralmente',
  cancelled: 'Com saldo cancelado',
  overdue: 'Com parcela vencida',
}

export const SALE_CHARGE_KIND_LABELS: Record<SaleChargeKind, string> = {
  sale_fee: 'Taxa de venda / intermediação',
  seller_freight: 'Frete suportado pelo negócio',
}

export const SALE_CHARGE_STATUS_LABELS: Record<SaleChargeStatus, string> = {
  open: 'Em aberto',
  partially_settled: 'Parcialmente liquidado',
  settled: 'Liquidado',
}

export const SALE_CHARGE_SUMMARY_LABELS: Record<SaleChargeSettlementSummaryStatus, string> = {
  none: 'Sem encargos suportados',
  open: 'Encargos em aberto',
  partially_settled: 'Encargos parcialmente liquidados',
  settled: 'Encargos liquidados',
}

export const SALE_CHARGE_FILTER_LABELS: Record<SaleChargeFilter, string> = {
  all: 'Todos os encargos',
  pending: 'Com encargo pendente',
  settled: 'Encargos liquidados',
  none: 'Sem encargos',
}

export const SALE_INSTALLMENT_STATUS_LABELS: Record<SaleInstallmentStatus, string> = {
  pending: 'Prevista',
  partially_received: 'Parcialmente recebida',
  received: 'Recebida',
  overdue: 'Vencida',
  cancelled: 'Cancelada',
}

export const SALE_ADJUSTMENT_KIND_LABELS: Record<SaleAdjustmentKind, string> = {
  physical_return: 'Devolução física com ajuste gerencial',
  post_sale_discount: 'Desconto / abatimento posterior',
  receivable_cancellation: 'Cancelamento de saldo a receber',
}

export const SALE_ADJUSTMENT_COST_COMPLETENESS_LABELS: Record<
  SaleAdjustmentCostCompleteness,
  string
> = {
  complete: 'Custo reintegrado completo',
  partial: 'Custo parcialmente conhecido — impacto no lucro indisponível',
  unknown: 'Custo desconhecido — impacto no lucro indisponível',
  not_applicable: 'Sem retorno físico (custo inalterado)',
}

export const SALE_ADJUSTMENT_SUMMARY_STATUS_LABELS: Record<SaleAdjustmentSummaryStatus, string> = {
  none: 'Sem ajustes pós-venda',
  partial_return: 'Devolução parcial',
  full_return: 'Devolução integral',
  adjusted_no_return: 'Ajustada sem retorno físico',
}

export const SALE_REFUND_SOURCE_KIND_LABELS: Record<SaleRefundSourceKind, string> = {
  sale_receipt: 'Recebimento direto da venda',
  carried_reservation_payment: 'Sinal reaproveitado de reserva',
}

export const SALE_COST_COMPLETENESS_LABELS: Record<SaleCostCompleteness, string> = {
  complete: 'Custo completo',
  partial: 'Custo parcial — lucro indisponível',
  unknown: 'Custo desconhecido — lucro indisponível',
}

export const SALE_COST_COMPLETENESS_FILTER_LABELS: Record<SaleCostCompletenessFilter, string> = {
  all: 'Todos os custos',
  complete: 'Custo completo',
  incomplete: 'Custo ausente ou parcial',
}

export const SALE_LINE_COST_ORIGIN_LABELS: Record<SaleLineCostOrigin, string> = {
  acquisition_allocation: 'Custo atribuído da aquisição',
  acquisition_plus_direct_costs: 'Custo da aquisição + custos diretos',
  exchange_carried_cost: 'Custo carregado de troca',
  exchange_carried_plus_direct_costs: 'Custo carregado de troca + custos diretos pós-troca',
  direct_costs_without_base: 'Apenas custo direto (custo de entrada desconhecido)',
  unknown: 'Custo desconhecido',
}

export const SALE_CHANNEL_OPTIONS: readonly {
  readonly value: SaleChannel
  readonly label: string
}[] = [
  { value: 'direct_local', label: 'Presencial / venda direta' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'olx', label: 'OLX' },
  { value: 'mercado_livre', label: 'Mercado Livre' },
  { value: 'marketplace_other', label: 'Outro marketplace' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'referral', label: 'Indicação' },
  { value: 'other', label: 'Outro canal' },
] as const

export const SALE_CHANNEL_LABELS: Record<SaleChannel, string> = {
  direct_local: 'Presencial / venda direta',
  whatsapp: 'WhatsApp',
  olx: 'OLX',
  mercado_livre: 'Mercado Livre',
  marketplace_other: 'Outro marketplace',
  instagram: 'Instagram',
  referral: 'Indicação',
  other: 'Outro canal',
}

export const SALE_CASH_ORIGIN_LABELS: Record<SaleCashOrigin, string> = {
  sale_receipt: 'Recebimento líquido de venda',
  sale_fee_settlement: 'Liquidação de taxa de venda',
  sale_freight_settlement: 'Liquidação de frete de venda',
  sale_refund: 'Reembolso efetivo de venda',
  sale_charge_recovery: 'Recuperação documentada de encargo de venda',
}

export const RESERVATION_SALE_INELIGIBILITY_LABELS: Record<
  ReservationSaleIneligibilityReason,
  string
> = {
  expired_pending: 'Reserva vencida — trate o encerramento pela tela de Reservas',
  not_open: 'Reserva não está mais aberta para conversão',
  missing_items: 'Reserva sem unidades vinculadas elegíveis para venda',
}

export interface SaleListQuery {
  readonly receivableStatus: SaleReceivableFilter
  readonly originKind: SaleOriginFilter
  readonly chargeStatus: SaleChargeFilter
  readonly costCompleteness: SaleCostCompletenessFilter
  readonly dateFrom: string
  readonly dateTo: string
  readonly search: string
  readonly page: number
  readonly limit: number
}

export const DEFAULT_SALE_LIST_QUERY: SaleListQuery = {
  receivableStatus: 'all',
  originKind: 'all',
  chargeStatus: 'all',
  costCompleteness: 'all',
  dateFrom: '',
  dateTo: '',
  search: '',
  page: 0,
  limit: SALE_PAGE_SIZE,
}

export function areSaleListQueriesEqual(a: SaleListQuery, b: SaleListQuery): boolean {
  return (
    a.receivableStatus === b.receivableStatus &&
    a.originKind === b.originKind &&
    a.chargeStatus === b.chargeStatus &&
    a.costCompleteness === b.costCompleteness &&
    a.dateFrom === b.dateFrom &&
    a.dateTo === b.dateTo &&
    a.search === b.search &&
    a.page === b.page &&
    a.limit === b.limit
  )
}

/**
 * Deriva ano e mês de competência a partir de uma data ISO `YYYY-MM-DD` (entrega/saída).
 */
export function extractSaleCompetence(deliveryDate: string): {
  readonly competenceYear: number
  readonly competenceMonth: number
} {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(deliveryDate.trim())
  if (!match) {
    throw new RangeError(`Data de entrega inválida para competência: "${deliveryDate}".`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`Data de calendário inválida para competência: "${deliveryDate}".`)
  }
  return { competenceYear: year, competenceMonth: month }
}

/**
 * Distribui `totalCents` entre `weights` não-negativos (com soma > 0) pelo método do maior
 * resto em `BigInt`, com desempate determinístico pelo menor índice (ordem das unidades).
 *
 * Itens com peso `0` recebem exatamente `0` centavos e não entram na disputa pelo resíduo.
 * Quando `totalCents === 0`, todos os itens recebem `0`.
 */
export function allocateSaleAmountDeterministically(
  totalCents: MoneyCents,
  weights: readonly number[],
): MoneyCents[] {
  const normalizedTotal = parseMoneyCents(totalCents)
  if (weights.length < 1) {
    throw new RangeError('Informe ao menos uma unidade para o rateio da venda.')
  }

  const safeWeights = weights.map((weight, index) => {
    if (!Number.isSafeInteger(weight) || weight < 0) {
      throw new RangeError(
        `O peso de rateio da unidade ${index + 1} deve ser inteiro não-negativo (recebido: ${String(weight)}).`,
      )
    }
    return BigInt(weight)
  })

  if (normalizedTotal === 0) {
    return weights.map(() => parseMoneyCents(0))
  }

  const weightSum = safeWeights.reduce((acc, current) => acc + current, 0n)
  if (weightSum <= 0n) {
    throw new RangeError('A soma dos pesos de rateio deve ser maior que zero.')
  }

  const totalBig = BigInt(normalizedTotal)
  const bases: bigint[] = []
  const remainders: { readonly index: number; readonly remainder: bigint }[] = []
  let baseSum = 0n

  for (let index = 0; index < safeWeights.length; index += 1) {
    const weight = safeWeights[index]!
    if (weight === 0n) {
      bases.push(0n)
      continue
    }
    const numerator = totalBig * weight
    const base = numerator / weightSum
    const remainder = numerator % weightSum
    bases.push(base)
    remainders.push({ index, remainder })
    baseSum += base
  }

  const residual = Number(totalBig - baseSum)
  remainders.sort((a, b) => {
    if (a.remainder !== b.remainder) {
      return a.remainder > b.remainder ? -1 : 1
    }
    return a.index - b.index
  })

  for (let i = 0; i < residual; i += 1) {
    const targetIndex = remainders[i]!.index
    bases[targetIndex] = bases[targetIndex]! + 1n
  }

  const finalSum = bases.reduce((acc, current) => acc + current, 0n)
  if (finalSum !== totalBig) {
    throw new Error('Falha interna: o rateio da venda não fechou o valor total exato em centavos.')
  }

  return bases.map((value) => parseMoneyCents(Number(value)))
}

export interface SaleLineCostEvaluation {
  readonly costState: SaleLineCostState
  readonly costOrigin: SaleLineCostOrigin
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly totalCostCents: MoneyCents | null
}

/**
 * Consolida a origem e completude do custo vigente de uma unidade na venda,
 * diferenciando `null` (desconhecido/pendente) de `0` (custo zero confirmado).
 */
export function evaluateSaleLineCost(
  allocatedCostCents: MoneyCents | null,
  directCostCents: MoneyCents,
  originExchangeId?: string | null,
): SaleLineCostEvaluation {
  const direct = parseMoneyCents(directCostCents)

  if (allocatedCostCents === null) {
    return {
      costState: 'unknown',
      costOrigin: direct > 0 ? 'direct_costs_without_base' : 'unknown',
      allocatedCostCents: null,
      directCostCents: direct,
      totalCostCents: null,
    }
  }

  const allocated = parseMoneyCents(allocatedCostCents)
  const totalBig = BigInt(allocated) + BigInt(direct)
  if (totalBig > BigInt(MAX_SAFE_CENTS)) {
    throw new RangeError('O custo total da unidade na venda excede a faixa inteira segura.')
  }

  const fromExchange = typeof originExchangeId === 'string' && originExchangeId.trim().length > 0
  const costOrigin: SaleLineCostOrigin = fromExchange
    ? direct > 0
      ? 'exchange_carried_plus_direct_costs'
      : 'exchange_carried_cost'
    : direct > 0
      ? 'acquisition_plus_direct_costs'
      : 'acquisition_allocation'

  return {
    costState: 'known',
    costOrigin,
    allocatedCostCents: allocated,
    directCostCents: direct,
    totalCostCents: parseMoneyCents(Number(totalBig)),
  }
}

export interface SalePreviewItemInput {
  readonly itemId: string
  readonly grossAmountCents: MoneyCents
  readonly discountAmountCents?: MoneyCents | null
  readonly feeAmountCents?: MoneyCents | null
  readonly sellerFreightAmountCents?: MoneyCents | null
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly originExchangeId?: string | null
}

export interface SalePreviewLineBreakdown {
  readonly itemId: string
  readonly grossAmountCents: MoneyCents
  readonly discountAmountCents: MoneyCents
  readonly chargedAmountCents: MoneyCents
  readonly feeAmountCents: MoneyCents
  readonly sellerFreightAmountCents: MoneyCents
  readonly allocatedChargesCents: MoneyCents
  readonly netRevenueAmountCents: SignedMoneyCents
  readonly costState: SaleLineCostState
  readonly costOrigin: SaleLineCostOrigin
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly totalCostCents: MoneyCents | null
  readonly profitCents: SignedMoneyCents | null
}

export interface SalePreviewBreakdown {
  readonly lines: readonly SalePreviewLineBreakdown[]
  readonly grossAmountCents: MoneyCents
  readonly discountAmountCents: MoneyCents
  readonly chargedAmountCents: MoneyCents
  readonly feeAmountCents: MoneyCents
  readonly sellerFreightAmountCents: MoneyCents
  readonly totalChargesCents: MoneyCents
  readonly netRevenueAmountCents: SignedMoneyCents
  readonly costCompleteness: SaleCostCompleteness
  readonly knownCostItemCount: number
  readonly unknownCostItemCount: number
  readonly totalCostCents: MoneyCents | null
  readonly profitCents: SignedMoneyCents | null
  readonly marginPercent: number | null
  readonly roiPercent: number | null
}

function resolveLineAllocations(
  fieldName: string,
  totalCents: MoneyCents,
  manualValues: readonly (MoneyCents | null | undefined)[],
  weights: readonly number[],
): MoneyCents[] {
  const hasAnyManual = manualValues.some((value) => value !== null && value !== undefined)
  if (!hasAnyManual) {
    return allocateSaleAmountDeterministically(totalCents, weights)
  }

  const hasMissingManual = manualValues.some((value) => value === null || value === undefined)
  if (hasMissingManual) {
    throw new RangeError(
      `Informe ${fieldName} em todas as unidades ou deixe em branco para rateio proporcional determinístico.`,
    )
  }

  const parsed = manualValues.map((value) => parseMoneyCents(value!))
  const sum = parsed.reduce((acc, current) => acc + BigInt(current), 0n)
  if (sum !== BigInt(totalCents)) {
    throw new RangeError(
      `A soma de ${fieldName} por unidade (${sum.toString()}) deve fechar o total informado (${totalCents}).`,
    )
  }
  return parsed
}

function sumSafeMoneyCents(values: readonly MoneyCents[], label: string): MoneyCents {
  const sum = values.reduce((acc, current) => acc + BigInt(parseMoneyCents(current)), 0n)
  if (sum > BigInt(MAX_SAFE_CENTS)) {
    throw new RangeError(`${label} excede a faixa inteira segura em centavos.`)
  }
  return parseMoneyCents(Number(sum))
}

function toSignedMoneyCents(value: bigint, label: string): SignedMoneyCents {
  if (value > BigInt(MAX_SAFE_CENTS) || value < BigInt(-MAX_SAFE_CENTS)) {
    throw new RangeError(`${label} excede a faixa inteira segura em centavos.`)
  }
  return parseMoneyCents(Number(value), { allowNegative: true })
}

/**
 * Calcula a decomposição financeira exata da venda (por unidade e consolidada),
 * garantindo soma exata em centavos, desempate determinístico e preservação de custos nulos.
 * Espelha a regra de rateio que o backend PostgreSQL aplicará em `confirm_sale`.
 */
export function computeSaleFinancialBreakdown(input: {
  readonly items: readonly SalePreviewItemInput[]
  readonly discountAmountCents?: MoneyCents
  readonly feeAmountCents?: MoneyCents
  readonly sellerFreightAmountCents?: MoneyCents
}): SalePreviewBreakdown {
  if (input.items.length < 1) {
    throw new RangeError('A venda exige ao menos uma unidade física.')
  }

  const grossPerItem = input.items.map((item) => parseMoneyCents(item.grossAmountCents))
  const grossAmountCents = sumSafeMoneyCents(grossPerItem, 'Valor bruto da venda')
  if (grossAmountCents <= 0) {
    throw new RangeError('O valor bruto total da venda deve ser maior que zero.')
  }

  const discountAmountCents = parseMoneyCents(input.discountAmountCents ?? 0)
  if (discountAmountCents >= grossAmountCents) {
    throw new RangeError(
      'O desconto não pode ser igual ou superior ao valor bruto (o valor cobrado deve ser positivo).',
    )
  }

  const feeAmountCents = parseMoneyCents(input.feeAmountCents ?? 0)
  const sellerFreightAmountCents = parseMoneyCents(input.sellerFreightAmountCents ?? 0)
  const totalChargesCents = sumSafeMoneyCents(
    [feeAmountCents, sellerFreightAmountCents],
    'Total de encargos da venda',
  )

  const discountsPerItem = resolveLineAllocations(
    'desconto',
    discountAmountCents,
    input.items.map((item) => item.discountAmountCents),
    grossPerItem,
  )

  const chargedPerItem = grossPerItem.map((gross, index) => {
    const discount = discountsPerItem[index]!
    if (discount > gross) {
      throw new RangeError(
        `O desconto da unidade ${index + 1} (${discount}) não pode superar seu valor bruto (${gross}).`,
      )
    }
    return parseMoneyCents(gross - discount)
  })

  const chargedAmountCents = parseMoneyCents(grossAmountCents - discountAmountCents)

  const feesPerItem = resolveLineAllocations(
    'taxa',
    feeAmountCents,
    input.items.map((item) => item.feeAmountCents),
    chargedPerItem,
  )

  const freightsPerItem = resolveLineAllocations(
    'frete suportado',
    sellerFreightAmountCents,
    input.items.map((item) => item.sellerFreightAmountCents),
    chargedPerItem,
  )

  let knownCostItemCount = 0
  let unknownCostItemCount = 0
  let knownCostSumBig = 0n

  const lines: SalePreviewLineBreakdown[] = input.items.map((item, index) => {
    const gross = grossPerItem[index]!
    const discount = discountsPerItem[index]!
    const charged = chargedPerItem[index]!
    const fee = feesPerItem[index]!
    const freight = freightsPerItem[index]!
    const allocatedCharges = sumSafeMoneyCents([fee, freight], 'Encargos atribuídos à unidade')
    const netRevenueBig = BigInt(charged) - BigInt(allocatedCharges)
    const netRevenueAmountCents = toSignedMoneyCents(
      netRevenueBig,
      'Receita líquida da unidade',
    )

    const costEval = evaluateSaleLineCost(
      item.allocatedCostCents,
      item.directCostCents,
      item.originExchangeId,
    )
    let profitCents: SignedMoneyCents | null = null
    if (costEval.totalCostCents !== null) {
      knownCostItemCount += 1
      knownCostSumBig += BigInt(costEval.totalCostCents)
      profitCents = toSignedMoneyCents(
        netRevenueBig - BigInt(costEval.totalCostCents),
        'Lucro da unidade',
      )
    } else {
      unknownCostItemCount += 1
    }

    return {
      itemId: item.itemId,
      grossAmountCents: gross,
      discountAmountCents: discount,
      chargedAmountCents: charged,
      feeAmountCents: fee,
      sellerFreightAmountCents: freight,
      allocatedChargesCents: allocatedCharges,
      netRevenueAmountCents,
      costState: costEval.costState,
      costOrigin: costEval.costOrigin,
      allocatedCostCents: costEval.allocatedCostCents,
      directCostCents: costEval.directCostCents,
      totalCostCents: costEval.totalCostCents,
      profitCents,
    }
  })

  const netRevenueBig = BigInt(chargedAmountCents) - BigInt(totalChargesCents)
  const netRevenueAmountCents = toSignedMoneyCents(netRevenueBig, 'Receita líquida da venda')

  let costCompleteness: SaleCostCompleteness
  if (unknownCostItemCount === 0) {
    costCompleteness = 'complete'
  } else if (knownCostItemCount === 0) {
    costCompleteness = 'unknown'
  } else {
    costCompleteness = 'partial'
  }

  let totalCostCents: MoneyCents | null = null
  let profitCents: SignedMoneyCents | null = null
  if (costCompleteness === 'complete') {
    if (knownCostSumBig > BigInt(MAX_SAFE_CENTS)) {
      throw new RangeError('O custo total da venda excede a faixa inteira segura em centavos.')
    }
    totalCostCents = parseMoneyCents(Number(knownCostSumBig))
    profitCents = toSignedMoneyCents(netRevenueBig - knownCostSumBig, 'Lucro total da venda')
  }

  const marginPercent = computeSaleMarginPercent(profitCents, netRevenueAmountCents)
  const roiPercent = computeSaleRoiPercent(profitCents, totalCostCents)

  return {
    lines,
    grossAmountCents,
    discountAmountCents,
    chargedAmountCents,
    feeAmountCents,
    sellerFreightAmountCents,
    totalChargesCents,
    netRevenueAmountCents,
    costCompleteness,
    knownCostItemCount,
    unknownCostItemCount,
    totalCostCents,
    profitCents,
    marginPercent,
    roiPercent,
  }
}

/**
 * Margem sobre receita líquida (`lucro / receita líquida × 100`), disponível apenas
 * quando o lucro é conhecido e a receita líquida é estritamente positiva.
 */
export function computeSaleMarginPercent(
  profitCents: SignedMoneyCents | null,
  netRevenueAmountCents: SignedMoneyCents,
): number | null {
  if (profitCents === null || netRevenueAmountCents <= 0) {
    return null
  }
  return Math.round((profitCents / netRevenueAmountCents) * 10000) / 100
}

/**
 * Retorno sobre custo (`lucro / custo total × 100`), disponível apenas quando o lucro
 * é conhecido e o custo total é estritamente positivo.
 */
export function computeSaleRoiPercent(
  profitCents: SignedMoneyCents | null,
  totalCostCents: MoneyCents | null,
): number | null {
  if (profitCents === null || totalCostCents === null || totalCostCents <= 0) {
    return null
  }
  return Math.round((profitCents / totalCostCents) * 10000) / 100
}

export interface SaleReceiptCashBreakdown {
  readonly grossAmountCents: MoneyCents
  readonly withheldFeeCents: MoneyCents
  readonly withheldFreightCents: MoneyCents
  readonly totalWithheldCents: MoneyCents
  readonly netCashInflowCents: MoneyCents
  readonly createsCashEntry: boolean
}

/**
 * Valida e decompõe um recebimento efetivo de venda (com eventual retenção na fonte
 * de taxa e/ou frete suportado), garantindo que o líquido do caixa seja a entrada real
 * única (`gross - withheld`), respeitando o saldo do recebível e o saldo de cada encargo.
 */
export function computeSaleReceiptBreakdown(input: {
  readonly grossAmountCents: MoneyCents
  readonly receivableRemainingCents: MoneyCents
  readonly withheldFeeCents?: MoneyCents
  readonly feeRemainingCents?: MoneyCents
  readonly withheldFreightCents?: MoneyCents
  readonly freightRemainingCents?: MoneyCents
}): SaleReceiptCashBreakdown {
  const gross = parseMoneyCents(input.grossAmountCents)
  const receivableRemaining = parseMoneyCents(input.receivableRemainingCents)
  const withheldFee = parseMoneyCents(input.withheldFeeCents ?? 0)
  const feeRemaining = parseMoneyCents(input.feeRemainingCents ?? 0)
  const withheldFreight = parseMoneyCents(input.withheldFreightCents ?? 0)
  const freightRemaining = parseMoneyCents(input.freightRemainingCents ?? 0)

  if (gross <= 0) {
    throw new RangeError('O valor bruto do recebimento deve ser maior que zero.')
  }
  if (gross > receivableRemaining) {
    throw new RangeError(
      'O valor recebido supera o saldo ainda a receber desta venda (sobrepagamento bloqueado).',
    )
  }
  if (withheldFee > feeRemaining) {
    throw new RangeError(
      'A taxa descontada do pagamento supera o saldo ainda em aberto do encargo de taxa.',
    )
  }
  if (withheldFreight > freightRemaining) {
    throw new RangeError(
      'O frete descontado do pagamento supera o saldo ainda em aberto do encargo de frete suportado.',
    )
  }

  const totalWithheldBig = BigInt(withheldFee) + BigInt(withheldFreight)
  if (totalWithheldBig > BigInt(gross)) {
    throw new RangeError(
      'A soma da taxa e do frete descontados do pagamento não pode superar o valor bruto deste recebimento.',
    )
  }

  const totalWithheldCents = parseMoneyCents(Number(totalWithheldBig))
  const netCashInflowCents = parseMoneyCents(gross - totalWithheldCents)

  return {
    grossAmountCents: gross,
    withheldFeeCents: withheldFee,
    withheldFreightCents: withheldFreight,
    totalWithheldCents,
    netCashInflowCents,
    createsCashEntry: netCashInflowCents > 0,
  }
}

export interface ReservationConversionReceivablePreview {
  readonly chargedAmountCents: MoneyCents
  readonly netDepositCents: MoneyCents
  readonly exceedsSaleCharged: boolean
  readonly excessDepositCents: MoneyCents
  readonly receivableRemainingAfterDepositCents: MoneyCents
}

/**
 * Avalia o aproveitamento do sinal líquido de uma reserva vigente ao convertê-la em venda.
 * Quando `netDepositCents > chargedAmountCents`, sinaliza excedente bloqueante para exigir
 * tratamento explícito na reserva antes da conversão.
 */
export function evaluateReservationConversionDeposit(
  chargedAmountCents: MoneyCents,
  netDepositCents: MoneyCents,
): ReservationConversionReceivablePreview {
  const charged = parseMoneyCents(chargedAmountCents)
  const deposit = parseMoneyCents(netDepositCents)

  if (deposit > charged) {
    return {
      chargedAmountCents: charged,
      netDepositCents: deposit,
      exceedsSaleCharged: true,
      excessDepositCents: parseMoneyCents(deposit - charged),
      receivableRemainingAfterDepositCents: parseMoneyCents(0),
    }
  }

  return {
    chargedAmountCents: charged,
    netDepositCents: deposit,
    exceedsSaleCharged: false,
    excessDepositCents: parseMoneyCents(0),
    receivableRemainingAfterDepositCents: parseMoneyCents(charged - deposit),
  }
}

export function deriveSaleReceivableStatus(
  chargedAmountCents: MoneyCents,
  totalReceivableSettledCents: MoneyCents,
  cancelledReceivableCents: MoneyCents = parseMoneyCents(0),
): SaleReceivableStatus {
  const charged = parseMoneyCents(chargedAmountCents)
  const settled = parseMoneyCents(totalReceivableSettledCents)
  const cancelled = parseMoneyCents(cancelledReceivableCents)
  const settledPlusCancelled = BigInt(settled) + BigInt(cancelled)
  if (settledPlusCancelled > BigInt(charged)) {
    throw new RangeError(
      'A soma do valor liquidado com o saldo cancelado não pode superar o valor cobrado.',
    )
  }
  const effectiveTarget = BigInt(charged) - BigInt(cancelled)
  if (effectiveTarget === 0n) {
    return 'cancelled'
  }
  if (BigInt(settled) === 0n) {
    return 'open'
  }
  if (BigInt(settled) === effectiveTarget) {
    return 'received'
  }
  return 'partially_received'
}

export interface SaleReceivableState {
  readonly totalReceivableSettledCents: MoneyCents
  readonly cancelledReceivableCents: MoneyCents
  readonly receivableRemainingCents: MoneyCents
  readonly receivableStatus: SaleReceivableStatus
}

/**
 * Calcula o estado consolidado do recebível da venda respeitando sinais reaproveitados,
 * recebimentos diretos brutos e cancelamentos compensatórios de saldo (sem gerar caixa).
 */
export function computeSaleReceivableState(input: {
  readonly chargedAmountCents: MoneyCents
  readonly carriedReservationDepositCents: MoneyCents
  readonly directReceiptsGrossCents: MoneyCents
  readonly cancelledReceivableCents?: MoneyCents
}): SaleReceivableState {
  const charged = parseMoneyCents(input.chargedAmountCents)
  const carried = parseMoneyCents(input.carriedReservationDepositCents)
  const directGross = parseMoneyCents(input.directReceiptsGrossCents)
  const cancelled = parseMoneyCents(input.cancelledReceivableCents ?? 0)

  const settledBig = BigInt(carried) + BigInt(directGross)
  const totalCommitted = settledBig + BigInt(cancelled)
  if (totalCommitted > BigInt(charged)) {
    throw new RangeError(
      'A soma de sinal, recebimentos e saldo cancelado supera o valor cobrado da venda.',
    )
  }

  const totalReceivableSettledCents = parseMoneyCents(Number(settledBig))
  const receivableRemainingCents = parseMoneyCents(Number(BigInt(charged) - totalCommitted))
  const receivableStatus = deriveSaleReceivableStatus(
    charged,
    totalReceivableSettledCents,
    cancelled,
  )

  return {
    totalReceivableSettledCents,
    cancelledReceivableCents: cancelled,
    receivableRemainingCents,
    receivableStatus,
  }
}

export function deriveSaleAdjustmentSummaryStatus(input: {
  readonly itemCount: number
  readonly returnedItemCount: number
  readonly adjustedRevenueTotalCents: MoneyCents
}): SaleAdjustmentSummaryStatus {
  const itemCount = Math.max(0, Math.trunc(input.itemCount))
  const returnedItemCount = Math.max(0, Math.trunc(input.returnedItemCount))
  const adjustedRevenue = parseMoneyCents(input.adjustedRevenueTotalCents)

  if (returnedItemCount > 0) {
    return itemCount > 0 && returnedItemCount >= itemCount ? 'full_return' : 'partial_return'
  }
  if (adjustedRevenue > 0) {
    return 'adjusted_no_return'
  }
  return 'none'
}

export interface SaleAdjustmentPreviewLineInput {
  readonly saleLineId: string
  readonly itemId: string
  readonly originalChargedAmountCents: MoneyCents
  readonly alreadyAdjustedRevenueCents: MoneyCents
  readonly alreadyPhysicallyReturned: boolean
  readonly originalTotalCostCents: MoneyCents | null
  readonly physicalReturn: boolean
  readonly revenueAdjustmentCents: MoneyCents
}

export interface SaleAdjustmentPreviewLineBreakdown {
  readonly saleLineId: string
  readonly itemId: string
  readonly physicalReturn: boolean
  readonly revenueAdjustmentCents: MoneyCents
  readonly costState: SaleAdjustmentLineCostState
  readonly reintegratedCostCents: MoneyCents | null
  readonly profitImpactCents: SignedMoneyCents | null
  readonly remainingAdjustableRevenueAfterCents: MoneyCents
}

export interface SaleAdjustmentPreviewBreakdown {
  readonly adjustmentKind: SaleAdjustmentKind
  readonly effectiveDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly affectedLineCount: number
  readonly returnedItemCount: number
  readonly revenueAdjustmentCents: MoneyCents
  readonly cancelledReceivableCents: MoneyCents
  readonly costCompleteness: SaleAdjustmentCostCompleteness
  readonly reintegratedCostCents: MoneyCents | null
  readonly profitImpactCents: SignedMoneyCents | null
  readonly receivableRemainingBeforeCents: MoneyCents
  readonly receivableRemainingAfterCents: MoneyCents
  readonly receivableStatusAfter: SaleReceivableStatus
  readonly refundableExcessDeltaCents: MoneyCents
  readonly cashImpactCents: MoneyCents
  readonly lines: readonly SaleAdjustmentPreviewLineBreakdown[]
}

/**
 * Calcula a prévia autoritativa de um ajuste gerencial pós-venda (D-14 / CA-16 / CA-36):
 * - A competência do ajuste pertence ao mês de `effectiveDate` (nunca reescreve o mês da venda).
 * - Cancelar saldo a receber reduz o recebível sem gerar lançamento de caixa (`cashImpactCents = 0`).
 * - Na devolução física, reintegra o custo total original da linha (`null` permanece `null`,
 *   tornando `profitImpactCents` indisponível quando parcial ou desconhecido).
 * - Encargos efetivos (taxa/frete) NÃO são revertidos automaticamente: a contra-receita incide
 *   sobre `chargedAmountCents`, preservando o encargo como custo até recuperação documentada.
 */
export function computeSaleAdjustmentPreview(input: {
  readonly adjustmentKind: SaleAdjustmentKind
  readonly effectiveDate: string
  readonly saleChargedAmountCents: MoneyCents
  readonly totalReceivableSettledCents: MoneyCents
  readonly priorCancelledReceivableCents: MoneyCents
  readonly priorAdjustedRevenueTotalCents: MoneyCents
  readonly cancelReceivableCents?: MoneyCents | null
  readonly lines: readonly SaleAdjustmentPreviewLineInput[]
}): SaleAdjustmentPreviewBreakdown {
  if (input.lines.length < 1) {
    throw new RangeError('Informe ao menos uma linha original da venda para o ajuste.')
  }

  const { competenceYear, competenceMonth } = extractSaleCompetence(input.effectiveDate)
  const saleCharged = parseMoneyCents(input.saleChargedAmountCents)
  const totalSettled = parseMoneyCents(input.totalReceivableSettledCents)
  const priorCancelled = parseMoneyCents(input.priorCancelledReceivableCents)
  const priorAdjusted = parseMoneyCents(input.priorAdjustedRevenueTotalCents)

  const receivableBeforeBig = BigInt(saleCharged) - BigInt(totalSettled) - BigInt(priorCancelled)
  if (receivableBeforeBig < 0n) {
    throw new RangeError('Estado inválido do recebível antes do ajuste.')
  }
  const receivableRemainingBeforeCents = parseMoneyCents(Number(receivableBeforeBig))

  const seenLineIds = new Set<string>()
  let returnedItemCount = 0
  let knownReturnCostCount = 0
  let unknownReturnCostCount = 0
  let revenueAdjustmentSumBig = 0n
  let knownReintegratedCostSumBig = 0n

  const breakdownLines: SaleAdjustmentPreviewLineBreakdown[] = input.lines.map((line, index) => {
    if (seenLineIds.has(line.saleLineId)) {
      throw new RangeError(`Linha original duplicada no ajuste (índice ${index + 1}).`)
    }
    seenLineIds.add(line.saleLineId)

    const origCharged = parseMoneyCents(line.originalChargedAmountCents)
    const alreadyAdj = parseMoneyCents(line.alreadyAdjustedRevenueCents)
    if (alreadyAdj > origCharged) {
      throw new RangeError(`Ajuste acumulado inválido na linha ${index + 1}.`)
    }
    const remainingAdjustable = parseMoneyCents(origCharged - alreadyAdj)
    const revAdj = parseMoneyCents(line.revenueAdjustmentCents)
    if (revAdj > remainingAdjustable) {
      throw new RangeError(
        `O ajuste de receita na linha ${index + 1} supera o valor cobrado ainda ajustável.`,
      )
    }

    if (line.physicalReturn) {
      if (input.adjustmentKind !== 'physical_return') {
        throw new RangeError(
          'Retorno físico de unidade só é permitido em ajustes do tipo devolução física.',
        )
      }
      if (line.alreadyPhysicallyReturned) {
        throw new RangeError(`A unidade da linha ${index + 1} já foi devolvida anteriormente.`)
      }
      returnedItemCount += 1
      revenueAdjustmentSumBig += BigInt(revAdj)

      if (line.originalTotalCostCents === null) {
        unknownReturnCostCount += 1
        return {
          saleLineId: line.saleLineId,
          itemId: line.itemId,
          physicalReturn: true,
          revenueAdjustmentCents: revAdj,
          costState: 'unknown',
          reintegratedCostCents: null,
          profitImpactCents: null,
          remainingAdjustableRevenueAfterCents: parseMoneyCents(remainingAdjustable - revAdj),
        }
      }

      const reintegratedCost = parseMoneyCents(line.originalTotalCostCents)
      knownReturnCostCount += 1
      knownReintegratedCostSumBig += BigInt(reintegratedCost)
      const profitImpact = toSignedMoneyCents(
        BigInt(reintegratedCost) - BigInt(revAdj),
        'Impacto gerencial da linha devolvida',
      )

      return {
        saleLineId: line.saleLineId,
        itemId: line.itemId,
        physicalReturn: true,
        revenueAdjustmentCents: revAdj,
        costState: 'known',
        reintegratedCostCents: reintegratedCost,
        profitImpactCents: profitImpact,
        remainingAdjustableRevenueAfterCents: parseMoneyCents(remainingAdjustable - revAdj),
      }
    }

    if (revAdj <= 0) {
      throw new RangeError(
        `Linha ${index + 1} sem retorno físico exige ajuste de receita maior que zero.`,
      )
    }

    revenueAdjustmentSumBig += BigInt(revAdj)
    const profitImpact = toSignedMoneyCents(
      -BigInt(revAdj),
      'Impacto gerencial do abatimento na linha',
    )

    return {
      saleLineId: line.saleLineId,
      itemId: line.itemId,
      physicalReturn: false,
      revenueAdjustmentCents: revAdj,
      costState: 'not_applicable',
      reintegratedCostCents: parseMoneyCents(0),
      profitImpactCents: profitImpact,
      remainingAdjustableRevenueAfterCents: parseMoneyCents(remainingAdjustable - revAdj),
    }
  })

  if (input.adjustmentKind === 'physical_return' && returnedItemCount < 1) {
    throw new RangeError('Devolução física exige ao menos uma unidade marcada para retorno.')
  }
  if (input.adjustmentKind !== 'physical_return' && returnedItemCount > 0) {
    throw new RangeError('Ajuste sem devolução física não pode retornar unidades ao estoque.')
  }

  if (revenueAdjustmentSumBig > BigInt(MAX_SAFE_CENTS)) {
    throw new RangeError('O valor total de ajuste excede a faixa inteira segura.')
  }
  const revenueAdjustmentCents = parseMoneyCents(Number(revenueAdjustmentSumBig))
  if (input.adjustmentKind !== 'physical_return' && revenueAdjustmentCents <= 0) {
    throw new RangeError('Informe valor de ajuste maior que zero.')
  }

  const effectiveChargedAfterBig =
    BigInt(saleCharged) - (BigInt(priorAdjusted) + revenueAdjustmentSumBig)
  if (effectiveChargedAfterBig < 0n) {
    throw new RangeError('O ajuste acumulado de receita supera o valor cobrado da venda.')
  }

  const maxLegitimateReceivableAfterBig =
    effectiveChargedAfterBig > BigInt(totalSettled)
      ? effectiveChargedAfterBig - BigInt(totalSettled)
      : 0n
  const minRequiredCancelBig =
    receivableBeforeBig > maxLegitimateReceivableAfterBig
      ? receivableBeforeBig - maxLegitimateReceivableAfterBig
      : 0n
  const maxAllowedCancelBig =
    revenueAdjustmentSumBig < receivableBeforeBig ? revenueAdjustmentSumBig : receivableBeforeBig

  let cancelledReceivableBig: bigint
  if (input.adjustmentKind === 'receivable_cancellation') {
    if (revenueAdjustmentSumBig > receivableBeforeBig) {
      throw new RangeError(
        'O cancelamento de saldo supera o saldo ainda a receber desta venda.',
      )
    }
    if (
      input.cancelReceivableCents !== undefined &&
      input.cancelReceivableCents !== null &&
      BigInt(parseMoneyCents(input.cancelReceivableCents)) !== revenueAdjustmentSumBig
    ) {
      throw new RangeError(
        'No cancelamento de saldo, o valor cancelado deve coincidir com o ajuste das linhas.',
      )
    }
    cancelledReceivableBig = revenueAdjustmentSumBig
  } else if (input.cancelReceivableCents !== undefined && input.cancelReceivableCents !== null) {
    cancelledReceivableBig = BigInt(parseMoneyCents(input.cancelReceivableCents))
    if (cancelledReceivableBig > maxAllowedCancelBig) {
      throw new RangeError(
        'O cancelamento de saldo não pode superar nem o saldo em aberto nem o valor ajustado.',
      )
    }
    if (cancelledReceivableBig < minRequiredCancelBig) {
      throw new RangeError(
        'O cancelamento de saldo precisa cobrir a redução que deixaria o saldo acima do novo valor líquido da venda.',
      )
    }
  } else {
    cancelledReceivableBig = maxAllowedCancelBig
  }

  const cancelledReceivableCents = parseMoneyCents(Number(cancelledReceivableBig))
  const newCancelledTotalCents = parseMoneyCents(Number(BigInt(priorCancelled) + cancelledReceivableBig))
  const receivableRemainingAfterCents = parseMoneyCents(
    Number(receivableBeforeBig - cancelledReceivableBig),
  )
  const receivableStatusAfter = deriveSaleReceivableStatus(
    saleCharged,
    totalSettled,
    newCancelledTotalCents,
  )

  let costCompleteness: SaleAdjustmentCostCompleteness
  let reintegratedCostCents: MoneyCents | null
  let profitImpactCents: SignedMoneyCents | null

  if (returnedItemCount === 0) {
    costCompleteness = 'not_applicable'
    reintegratedCostCents = parseMoneyCents(0)
    profitImpactCents = toSignedMoneyCents(
      -revenueAdjustmentSumBig,
      'Impacto gerencial do ajuste sem devolução',
    )
  } else if (unknownReturnCostCount === 0) {
    costCompleteness = 'complete'
    if (knownReintegratedCostSumBig > BigInt(MAX_SAFE_CENTS)) {
      throw new RangeError('O custo reintegrado excede a faixa inteira segura.')
    }
    reintegratedCostCents = parseMoneyCents(Number(knownReintegratedCostSumBig))
    profitImpactCents = toSignedMoneyCents(
      knownReintegratedCostSumBig - revenueAdjustmentSumBig,
      'Impacto gerencial da devolução',
    )
  } else if (knownReturnCostCount === 0) {
    costCompleteness = 'unknown'
    reintegratedCostCents = null
    profitImpactCents = null
  } else {
    costCompleteness = 'partial'
    reintegratedCostCents = null
    profitImpactCents = null
  }

  const refundableExcessDeltaCents = parseMoneyCents(
    Number(revenueAdjustmentSumBig - cancelledReceivableBig),
  )

  return {
    adjustmentKind: input.adjustmentKind,
    effectiveDate: input.effectiveDate,
    competenceYear,
    competenceMonth,
    affectedLineCount: breakdownLines.length,
    returnedItemCount,
    revenueAdjustmentCents,
    cancelledReceivableCents,
    costCompleteness,
    reintegratedCostCents,
    profitImpactCents,
    receivableRemainingBeforeCents,
    receivableRemainingAfterCents,
    receivableStatusAfter,
    refundableExcessDeltaCents,
    cashImpactCents: parseMoneyCents(0),
    lines: breakdownLines,
  }
}

export interface SaleRefundPreviewBreakdown {
  readonly sourceKind: SaleRefundSourceKind
  readonly amountCents: MoneyCents
  readonly sourceCapCents: MoneyCents
  readonly sourceRefundedBeforeCents: MoneyCents
  readonly sourceRefundedAfterCents: MoneyCents
  readonly sourceRefundableRemainingAfterCents: MoneyCents
  readonly saleCustomerPaidGrossCents: MoneyCents
  readonly saleRefundedBeforeCents: MoneyCents
  readonly saleRefundedAfterCents: MoneyCents
  readonly saleRefundableRemainingAfterCents: MoneyCents
  readonly cashOutflowCents: MoneyCents
}

/**
 * Valida o teto cumulativo por origem e por venda para um reembolso efetivo (D-14 / CA-36).
 * A base do teto é sempre o valor bruto efetivamente pago pelo cliente naquela origem
 * (incluindo sinal líquido reaproveitado de reserva convertida), nunca o líquido pós-taxa.
 */
export function computeSaleRefundPreview(input: {
  readonly sourceKind: SaleRefundSourceKind
  readonly amountCents: MoneyCents
  readonly sourceCapCents: MoneyCents
  readonly sourceAlreadyRefundedCents: MoneyCents
  readonly saleCustomerPaidGrossCents: MoneyCents
  readonly saleAlreadyRefundedCents: MoneyCents
}): SaleRefundPreviewBreakdown {
  const amount = parseMoneyCents(input.amountCents)
  const sourceCap = parseMoneyCents(input.sourceCapCents)
  const sourcePrior = parseMoneyCents(input.sourceAlreadyRefundedCents)
  const salePaid = parseMoneyCents(input.saleCustomerPaidGrossCents)
  const salePrior = parseMoneyCents(input.saleAlreadyRefundedCents)

  if (amount <= 0) {
    throw new RangeError('O valor do reembolso deve ser maior que zero.')
  }
  if (sourcePrior > sourceCap) {
    throw new RangeError('O histórico de reembolsos da origem supera seu teto bruto.')
  }
  const sourceRemainingBefore = sourceCap - sourcePrior
  if (amount > sourceRemainingBefore) {
    throw new RangeError(
      'O reembolso supera o saldo ainda reembolsável desta origem de pagamento.',
    )
  }
  if (salePrior > salePaid) {
    throw new RangeError('O histórico de reembolsos da venda supera o total pago pelo cliente.')
  }
  const saleRemainingBefore = salePaid - salePrior
  if (amount > saleRemainingBefore) {
    throw new RangeError(
      'O reembolso supera o total efetivamente pago pelo cliente nesta venda.',
    )
  }

  return {
    sourceKind: input.sourceKind,
    amountCents: amount,
    sourceCapCents: sourceCap,
    sourceRefundedBeforeCents: sourcePrior,
    sourceRefundedAfterCents: parseMoneyCents(sourcePrior + amount),
    sourceRefundableRemainingAfterCents: parseMoneyCents(sourceRemainingBefore - amount),
    saleCustomerPaidGrossCents: salePaid,
    saleRefundedBeforeCents: salePrior,
    saleRefundedAfterCents: parseMoneyCents(salePrior + amount),
    saleRefundableRemainingAfterCents: parseMoneyCents(saleRemainingBefore - amount),
    cashOutflowCents: amount,
  }
}

export interface SaleChargeRecoveryPreviewBreakdown {
  readonly chargeKind: SaleChargeKind
  readonly amountCents: MoneyCents
  readonly effectiveSettledCents: MoneyCents
  readonly alreadyRecoveredCents: MoneyCents
  readonly recoveredAfterCents: MoneyCents
  readonly recoverableRemainingAfterCents: MoneyCents
  readonly cashInflowCents: MoneyCents
}

/**
 * Valida a recuperação explícita e documentada de uma taxa ou frete efetivamente suportado
 * (retido na fonte ou pago em separado), sem presumir devolução automática.
 */
export function computeSaleChargeRecoveryPreview(input: {
  readonly chargeKind: SaleChargeKind
  readonly amountCents: MoneyCents
  readonly withheldAmountCents: MoneyCents
  readonly paidSeparatelyCents: MoneyCents
  readonly alreadyRecoveredCents: MoneyCents
}): SaleChargeRecoveryPreviewBreakdown {
  const amount = parseMoneyCents(input.amountCents)
  const withheld = parseMoneyCents(input.withheldAmountCents)
  const paidSep = parseMoneyCents(input.paidSeparatelyCents)
  const priorRecovered = parseMoneyCents(input.alreadyRecoveredCents)

  if (amount <= 0) {
    throw new RangeError('O valor da recuperação de encargo deve ser maior que zero.')
  }

  const effectiveSettledBig = BigInt(withheld) + BigInt(paidSep)
  if (effectiveSettledBig > BigInt(MAX_SAFE_CENTS)) {
    throw new RangeError('Total liquidado do encargo excede a faixa segura.')
  }
  const effectiveSettledCents = parseMoneyCents(Number(effectiveSettledBig))
  if (priorRecovered > effectiveSettledCents) {
    throw new RangeError('Recuperação acumulada excede o encargo efetivamente liquidado.')
  }
  const remainingBefore = effectiveSettledCents - priorRecovered
  if (amount > remainingBefore) {
    throw new RangeError(
      'A recuperação informada supera o valor efetivamente pago ou descontado do pagamento ainda recuperável deste encargo.',
    )
  }

  return {
    chargeKind: input.chargeKind,
    amountCents: amount,
    effectiveSettledCents,
    alreadyRecoveredCents: priorRecovered,
    recoveredAfterCents: parseMoneyCents(priorRecovered + amount),
    recoverableRemainingAfterCents: parseMoneyCents(remainingBefore - amount),
    cashInflowCents: amount,
  }
}

export function deriveSaleChargeStatus(
  originalAmountCents: MoneyCents,
  withheldAmountCents: MoneyCents,
  paidSeparatelyCents: MoneyCents,
): SaleChargeStatus {
  const original = parseMoneyCents(originalAmountCents)
  const settledBig =
    BigInt(parseMoneyCents(withheldAmountCents)) + BigInt(parseMoneyCents(paidSeparatelyCents))
  if (settledBig > BigInt(original)) {
    throw new RangeError('O valor liquidado do encargo não pode superar seu valor original.')
  }
  if (settledBig === 0n) {
    return 'open'
  }
  if (settledBig === BigInt(original)) {
    return 'settled'
  }
  return 'partially_settled'
}
