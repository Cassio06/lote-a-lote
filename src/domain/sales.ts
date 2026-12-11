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

export type SaleReceivableStatus = 'open' | 'partially_received' | 'received'

export type SaleReceivableFilter = 'all' | 'open_or_partial' | SaleReceivableStatus | 'overdue'

export type SaleChargeKind = 'sale_fee' | 'seller_freight'

export type SaleChargeStatus = 'open' | 'partially_settled' | 'settled'

export type SaleChargeSettlementSummaryStatus = 'none' | SaleChargeStatus

export type SaleChargeFilter = 'all' | 'pending' | 'settled' | 'none'

export type SaleInstallmentStatus = 'pending' | 'partially_received' | 'received' | 'overdue'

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
export type SaleCashOrigin = 'sale_receipt' | 'sale_fee_settlement' | 'sale_freight_settlement'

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
}

export const SALE_RECEIVABLE_FILTER_LABELS: Record<SaleReceivableFilter, string> = {
  all: 'Todos os recebíveis',
  open_or_partial: 'Com saldo a receber',
  open: 'A receber',
  partially_received: 'Parcialmente recebidas',
  received: 'Recebidas integralmente',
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
  acquisition_plus_direct_costs: 'Custo da aquisição + custos diretos (EST-03)',
  exchange_carried_cost: 'Custo carregado de troca (NEG-03)',
  exchange_carried_plus_direct_costs: 'Custo carregado de troca + custos diretos pós-troca (EST-03)',
  direct_costs_without_base: 'Apenas custo direto (custo-base desconhecido)',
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
}

export const RESERVATION_SALE_INELIGIBILITY_LABELS: Record<
  ReservationSaleIneligibilityReason,
  string
> = {
  expired_pending: 'Reserva vencida — trate o encerramento pela tela de Reservas (NEG-01)',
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
      'A taxa retida na fonte supera o saldo ainda em aberto do encargo de taxa.',
    )
  }
  if (withheldFreight > freightRemaining) {
    throw new RangeError(
      'O frete retido na fonte supera o saldo ainda em aberto do encargo de frete suportado.',
    )
  }

  const totalWithheldBig = BigInt(withheldFee) + BigInt(withheldFreight)
  if (totalWithheldBig > BigInt(gross)) {
    throw new RangeError(
      'A soma das retenções na fonte não pode superar o valor bruto deste recebimento.',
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
): SaleReceivableStatus {
  const charged = parseMoneyCents(chargedAmountCents)
  const settled = parseMoneyCents(totalReceivableSettledCents)
  if (settled > charged) {
    throw new RangeError('O total liquidado do recebível não pode superar o valor cobrado.')
  }
  if (settled === 0) {
    return 'open'
  }
  if (settled === charged) {
    return 'received'
  }
  return 'partially_received'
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
