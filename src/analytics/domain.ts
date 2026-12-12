import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  type AggregateMoneyCents,
  type CurrencyCode,
  type LegacyBusinessDate,
  type LegacyDatePrecision,
  type MoneyCents,
} from '../domain/contracts'
import type { CashEntryOrigin, ManagerialLossCoverage } from '../domain/finance'
import {
  computeSaleAdjustmentPreview,
  computeSaleMarginPercent,
  computeSaleRoiPercent,
  extractSaleCompetence,
  type SaleChannel,
  type SaleLineCostState,
  type SignedMoneyCents,
} from '../domain/sales'
import type {
  CashEntrySummary,
  ManagerialChargeRecoveryEntry,
  ManagerialDisposalLossItem,
  ManagerialMonthlyResultSlice,
} from '../finance/types'
import type { SaleAdjustmentItem, SaleLineItem } from '../sales/types'
import {
  BI01_CONTRACT_VERSION,
  BI01_PENDING_POLICIES_SNAPSHOT,
  MAX_ANALYTICS_MONTH_SPAN,
  type AcquisitionMonthlyContribution,
  type AcquisitionOriginRollup,
  type AnalyticsDataSource,
  type CompetenceMonthKey,
  type ConcreteAnalyticsDataSource,
  type CrossSourceOverlapDiagnostic,
  type ExplicitPeriodClosingState,
  type LegacyAnalyticsDataset,
  type LegacyMonthlyAnalyticsReport,
  type LegacyMonthlyCompetencePoint,
  type LegacyMonthlyExpenseRecord,
  type LegacyMonthlySaleRecord,
  type MetricValue,
  type MonthlyAnalyticsQuery,
  type MonthlyCashPoint,
  type MonthlyCashSeries,
  type MonthlyProfitRecordSummary,
  type MonthlyRecordExclusion,
  type MonthlyRecordWinner,
  type OperationalAnalyticsDataset,
  type OperationalCashEntryRecord,
  type OperationalChargeRecoveryRecord,
  type OperationalDisposalRecord,
  type OperationalGeneralExpenseReferenceRecord,
  type OperationalMonthlyAnalyticsReport,
  type OperationalMonthlyCompetencePoint,
  type OperationalSaleAdjustmentRecord,
  type OperationalSaleUnitRecord,
  type PartialMonthFractionComparisonResult,
  type PartialMonthHighlight,
  type PeriodClosingStatus,
  type PeriodCoverageStatus,
  type ReconciledMonthlyAnalyticsUnavailable,
  type RecordEligibilityEvaluation,
  type UnitCostBasisState,
  type UnitOriginDetail,
} from './types'

const COMPETENCE_MONTH_KEY_REGEX = /^(\d{4})-(\d{2})$/
const ISO_DATE_DAY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/

const CANONICAL_CASH_DIRECTION_BY_ORIGIN: Record<CashEntryOrigin, 'inflow' | 'outflow'> = {
  acquisition_supplier: 'outflow',
  acquisition_freight: 'outflow',
  direct_item_cost: 'outflow',
  general_expense: 'outflow',
  reservation_receipt: 'inflow',
  reservation_refund: 'outflow',
  sale_receipt: 'inflow',
  sale_fee_settlement: 'outflow',
  sale_freight_settlement: 'outflow',
  sale_refund: 'outflow',
  sale_charge_recovery: 'inflow',
  exchange_boot_receipt: 'inflow',
}

// =============================================================================
// Competência mensal, validação de consulta e utilitários determinísticos
// =============================================================================

export interface ParsedCompetenceMonth {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
}

export function formatCompetenceMonthKey(
  competenceYear: number,
  competenceMonth: number,
): CompetenceMonthKey {
  if (
    !Number.isInteger(competenceYear) ||
    competenceYear < 1970 ||
    competenceYear > 2100 ||
    !Number.isInteger(competenceMonth) ||
    competenceMonth < 1 ||
    competenceMonth > 12
  ) {
    throw new RangeError(
      `Competência mensal inválida: ano=${String(competenceYear)}, mês=${String(competenceMonth)}.`,
    )
  }
  return `${competenceYear}-${String(competenceMonth).padStart(2, '0')}` as CompetenceMonthKey
}

export function parseCompetenceMonthKey(raw: string): ParsedCompetenceMonth {
  const match = COMPETENCE_MONTH_KEY_REGEX.exec(raw.trim())
  if (!match) {
    throw new RangeError(`Chave de competência inválida (esperado YYYY-MM): "${raw}".`)
  }
  const competenceYear = Number(match[1])
  const competenceMonth = Number(match[2])
  const competenceKey = formatCompetenceMonthKey(competenceYear, competenceMonth)
  return { competenceKey, competenceYear, competenceMonth }
}

export function compareCompetenceMonthKeys(a: CompetenceMonthKey, b: CompetenceMonthKey): number {
  const pa = parseCompetenceMonthKey(a)
  const pb = parseCompetenceMonthKey(b)
  if (pa.competenceYear !== pb.competenceYear) {
    return pa.competenceYear - pb.competenceYear
  }
  return pa.competenceMonth - pb.competenceMonth
}

export function enumerateCompetenceMonths(
  startMonth: CompetenceMonthKey,
  endMonth: CompetenceMonthKey,
): readonly ParsedCompetenceMonth[] {
  const start = parseCompetenceMonthKey(startMonth)
  const end = parseCompetenceMonthKey(endMonth)
  const startIndex = start.competenceYear * 12 + (start.competenceMonth - 1)
  const endIndex = end.competenceYear * 12 + (end.competenceMonth - 1)

  if (startIndex > endIndex) {
    throw new RangeError(
      `Mês inicial (${start.competenceKey}) não pode ser posterior ao mês final (${end.competenceKey}).`,
    )
  }

  const totalMonths = endIndex - startIndex + 1
  if (totalMonths > MAX_ANALYTICS_MONTH_SPAN) {
    throw new RangeError(
      `O intervalo mensal solicitado (${totalMonths} meses) excede o limite de ${MAX_ANALYTICS_MONTH_SPAN} meses.`,
    )
  }

  const result: ParsedCompetenceMonth[] = []
  for (let idx = startIndex; idx <= endIndex; idx += 1) {
    const year = Math.floor(idx / 12)
    const month = (idx % 12) + 1
    result.push({
      competenceKey: formatCompetenceMonthKey(year, month),
      competenceYear: year,
      competenceMonth: month,
    })
  }
  return result
}

export function createDefaultMonthlyAnalyticsQuery(
  businessDate: string,
  source: AnalyticsDataSource = 'operational',
): MonthlyAnalyticsQuery {
  const { competenceYear, competenceMonth } = extractSaleCompetence(businessDate)
  const endIndex = competenceYear * 12 + (competenceMonth - 1)
  const startIndex = Math.max(1970 * 12, endIndex - 5)
  const startYear = Math.floor(startIndex / 12)
  const startMonth = (startIndex % 12) + 1
  return {
    source,
    startMonth: formatCompetenceMonthKey(startYear, startMonth),
    endMonth: formatCompetenceMonthKey(competenceYear, competenceMonth),
    acquisitionId: null,
    category: null,
    condition: 'all',
    salesChannel: 'all',
    includeCashSeries: source === 'operational',
    includeAcquisitionRollups: source === 'operational',
    includeUnitOrigins: source === 'operational',
  }
}

export function areMonthlyAnalyticsQueriesEqual(
  a: MonthlyAnalyticsQuery,
  b: MonthlyAnalyticsQuery,
): boolean {
  return (
    a.source === b.source &&
    a.startMonth === b.startMonth &&
    a.endMonth === b.endMonth &&
    (a.acquisitionId ?? null) === (b.acquisitionId ?? null) &&
    (a.category?.trim() || null) === (b.category?.trim() || null) &&
    (a.condition ?? 'all') === (b.condition ?? 'all') &&
    (a.salesChannel ?? 'all') === (b.salesChannel ?? 'all') &&
    (a.includeCashSeries ?? true) === (b.includeCashSeries ?? true) &&
    (a.includeAcquisitionRollups ?? true) === (b.includeAcquisitionRollups ?? true) &&
    (a.includeUnitOrigins ?? true) === (b.includeUnitOrigins ?? true)
  )
}

export type ValidateMonthlyAnalyticsQueryResult =
  | { readonly ok: true; readonly months: readonly ParsedCompetenceMonth[] }
  | { readonly ok: false; readonly error: string }

export function validateMonthlyAnalyticsQuery(
  query: MonthlyAnalyticsQuery,
): ValidateMonthlyAnalyticsQueryResult {
  if (
    query.source !== 'operational' &&
    query.source !== 'legacy' &&
    query.source !== 'reconciled'
  ) {
    return { ok: false, error: `Fonte analítica inválida: "${String(query.source)}".` }
  }

  try {
    const months = enumerateCompetenceMonths(query.startMonth, query.endMonth)
    return { ok: true, months }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Intervalo de competência inválido.',
    }
  }
}

function assertDateMatchesCompetence(
  isoDate: string,
  competenceYear: number,
  competenceMonth: number,
  label: string,
): CompetenceMonthKey {
  const derived = extractSaleCompetence(isoDate)
  if (derived.competenceYear !== competenceYear || derived.competenceMonth !== competenceMonth) {
    throw new RangeError(
      `${label}: competência informada (${competenceYear}-${String(competenceMonth).padStart(2, '0')}) diverge da data efetiva (${isoDate}).`,
    )
  }
  return formatCompetenceMonthKey(competenceYear, competenceMonth)
}

function extractDayOfMonth(isoDate: string): number {
  const match = ISO_DATE_DAY_REGEX.exec(isoDate.trim())
  if (!match) {
    throw new RangeError(`Data ISO inválida: "${isoDate}".`)
  }
  extractSaleCompetence(isoDate)
  return Number(match[3])
}

/**
 * Calcula percentual ponderado com 2 casas decimais a partir de totais exatos em `bigint`,
 * sem overflow de ponto flutuante e com denominador estritamente positivo.
 */
export function computeAggregateRatioPercent(
  numeratorCents: AggregateMoneyCents,
  denominatorCents: AggregateMoneyCents,
): number | null {
  if (denominatorCents <= 0n) {
    return null
  }
  const negative = numeratorCents < 0n
  const absNumerator = negative ? -numeratorCents : numeratorCents
  const scaled = absNumerator * 10000n
  const quotient = scaled / denominatorCents
  const remainder = scaled % denominatorCents
  const roundedBasisPoints = remainder * 2n >= denominatorCents ? quotient + 1n : quotient
  const signedBasisPoints = negative ? -roundedBasisPoints : roundedBasisPoints
  const numeric = Number(signedBasisPoints) / 100
  return Object.is(numeric, -0) ? 0 : numeric
}

// =============================================================================
// Classificação de custo (indisponível vs zero confirmado vs conhecido positivo)
// =============================================================================

export function evaluateUnitCostBasisState(
  totalCostCents: MoneyCents | null,
  costState: SaleLineCostState,
): UnitCostBasisState {
  if (costState === 'unknown') {
    if (totalCostCents !== null) {
      throw new RangeError(
        'Unidade com costState="unknown" não pode carregar totalCostCents numérico.',
      )
    }
    return 'unknown'
  }
  if (totalCostCents === null) {
    throw new RangeError('Unidade com costState="known" exige totalCostCents em centavos exatos.')
  }
  const normalized = parseMoneyCents(totalCostCents)
  return normalized === 0 ? 'confirmed_zero' : 'known_positive'
}

export function evaluateLegacyCostBasisState(
  totalCostCents: AggregateMoneyCents | MoneyCents | null,
  unitCostZeroConfirmed: boolean,
): UnitCostBasisState {
  if (totalCostCents === null) {
    return 'unknown'
  }
  const normalized =
    typeof totalCostCents === 'bigint'
      ? totalCostCents
      : BigInt(parseMoneyCents(totalCostCents))
  if (normalized < 0n) {
    throw new RangeError('Custo legado não pode ser negativo.')
  }
  if (normalized === 0n) {
    return unitCostZeroConfirmed ? 'confirmed_zero' : 'unknown'
  }
  return 'known_positive'
}

// =============================================================================
// Reaproveitamento direto da NEG-04 (sem criar segunda regra para estornos)
// =============================================================================

export function toOperationalSaleUnitRecord(
  line: SaleLineItem,
  salesChannel: SaleChannel | null = null,
): OperationalSaleUnitRecord {
  assertDateMatchesCompetence(
    line.deliveryDate,
    line.competenceYear,
    line.competenceMonth,
    `Linha de venda ${line.id}`,
  )
  return {
    saleId: line.saleId,
    saleLineId: line.id,
    itemId: line.itemId,
    sku: line.sku,
    title: line.title,
    category: line.category,
    condition: line.condition,
    itemCycleNumber: line.itemCycleNumber ?? 1,
    deliveryDate: line.deliveryDate,
    competenceYear: line.competenceYear,
    competenceMonth: line.competenceMonth,
    salesChannel,
    originAcquisitionId: line.originAcquisitionId,
    originAcquisitionTitle: line.originAcquisitionTitle,
    originAcquisitionCompetenceDate: line.originAcquisitionCompetenceDate,
    originExchangeId: line.originExchangeId ?? null,
    grossAmountCents: parseMoneyCents(line.grossAmountCents),
    discountAmountCents: parseMoneyCents(line.discountAmountCents),
    chargedAmountCents: parseMoneyCents(line.chargedAmountCents),
    feeAmountCents: parseMoneyCents(line.feeAmountCents),
    sellerFreightAmountCents: parseMoneyCents(line.sellerFreightAmountCents),
    netRevenueAmountCents: parseMoneyCents(line.netRevenueAmountCents, { allowNegative: true }),
    costState: line.costState,
    costOrigin: line.costOrigin,
    allocatedCostCents:
      line.allocatedCostCents === null ? null : parseMoneyCents(line.allocatedCostCents),
    directCostCents: parseMoneyCents(line.directCostCents),
    totalCostCents: line.totalCostCents === null ? null : parseMoneyCents(line.totalCostCents),
    profitCents:
      line.profitCents === null
        ? null
        : parseMoneyCents(line.profitCents, { allowNegative: true }),
  }
}

export function toOperationalAdjustmentFromNeg04(
  adjustment: SaleAdjustmentItem,
  originAcquisitionIdBySaleLineId?: Readonly<Record<string, string | null>>,
): OperationalSaleAdjustmentRecord {
  assertDateMatchesCompetence(
    adjustment.effectiveDate,
    adjustment.competenceYear,
    adjustment.competenceMonth,
    `Ajuste NEG-04 ${adjustment.id}`,
  )
  return {
    adjustmentId: adjustment.id,
    saleId: adjustment.saleId,
    adjustmentKind: adjustment.adjustmentKind,
    effectiveDate: adjustment.effectiveDate,
    competenceYear: adjustment.competenceYear,
    competenceMonth: adjustment.competenceMonth,
    revenueAdjustmentCents: parseMoneyCents(adjustment.revenueAdjustmentCents),
    cancelledReceivableCents: parseMoneyCents(adjustment.cancelledReceivableCents),
    costCompleteness: adjustment.costCompleteness,
    reintegratedCostCents:
      adjustment.reintegratedCostCents === null
        ? null
        : parseMoneyCents(adjustment.reintegratedCostCents),
    profitImpactCents:
      adjustment.profitImpactCents === null
        ? null
        : parseMoneyCents(adjustment.profitImpactCents, { allowNegative: true }),
    reason: adjustment.reason,
    lines: adjustment.lines.map((line) => ({
      saleLineId: line.saleLineId,
      itemId: line.itemId,
      originAcquisitionId: originAcquisitionIdBySaleLineId?.[line.saleLineId] ?? null,
      physicalReturn: line.physicalReturn,
      revenueAdjustmentCents: parseMoneyCents(line.revenueAdjustmentCents),
      reintegratedCostCents:
        line.reintegratedCostCents === null ? null : parseMoneyCents(line.reintegratedCostCents),
      profitImpactCents:
        line.profitImpactCents === null
          ? null
          : parseMoneyCents(line.profitImpactCents, { allowNegative: true }),
    })),
  }
}

/**
 * Constrói um registro de ajuste operacional delegando 100% do cálculo de impacto de receita,
 * reintegração de custo, cancelamento de recebível e impacto gerencial ao domínio da NEG-04
 * (`computeSaleAdjustmentPreview` em `src/domain/sales.ts`).
 */
export function buildOperationalAdjustmentViaNeg04Preview(
  input: Parameters<typeof computeSaleAdjustmentPreview>[0] & {
    readonly adjustmentId: string
    readonly saleId: string
    readonly reason: string
    readonly originAcquisitionIdBySaleLineId?: Readonly<Record<string, string | null>>
  },
): OperationalSaleAdjustmentRecord {
  const preview = computeSaleAdjustmentPreview(input)
  return {
    adjustmentId: input.adjustmentId,
    saleId: input.saleId,
    adjustmentKind: preview.adjustmentKind,
    effectiveDate: preview.effectiveDate,
    competenceYear: preview.competenceYear,
    competenceMonth: preview.competenceMonth,
    revenueAdjustmentCents: preview.revenueAdjustmentCents,
    cancelledReceivableCents: preview.cancelledReceivableCents,
    costCompleteness: preview.costCompleteness,
    reintegratedCostCents: preview.reintegratedCostCents,
    profitImpactCents: preview.profitImpactCents,
    reason: input.reason,
    lines: preview.lines.map((line) => ({
      saleLineId: line.saleLineId,
      itemId: line.itemId,
      originAcquisitionId: input.originAcquisitionIdBySaleLineId?.[line.saleLineId] ?? null,
      physicalReturn: line.physicalReturn,
      revenueAdjustmentCents: line.revenueAdjustmentCents,
      reintegratedCostCents: line.reintegratedCostCents,
      profitImpactCents: line.profitImpactCents,
    })),
  }
}

export function toOperationalChargeRecoveryFromNeg04(
  recovery: ManagerialChargeRecoveryEntry,
): OperationalChargeRecoveryRecord {
  assertDateMatchesCompetence(
    recovery.effectiveDate,
    recovery.competenceYear,
    recovery.competenceMonth,
    `Recuperação de encargo NEG-04 ${recovery.recoveryId}`,
  )
  return {
    recoveryId: recovery.recoveryId,
    saleId: recovery.saleId,
    chargeId: recovery.chargeId,
    chargeKind: recovery.chargeKind,
    effectiveDate: recovery.effectiveDate,
    competenceYear: recovery.competenceYear,
    competenceMonth: recovery.competenceMonth,
    amountCents: parseMoneyCents(recovery.amountCents),
    reason: recovery.reason,
    creditReference: recovery.creditReference,
  }
}

export function toOperationalDisposalFromNeg04(
  disposal: ManagerialDisposalLossItem,
  originAcquisitionId: string | null = null,
): OperationalDisposalRecord {
  assertDateMatchesCompetence(
    disposal.disposalDate,
    disposal.competenceYear,
    disposal.competenceMonth,
    `Descarte NEG-04 ${disposal.eventId}`,
  )
  if (disposal.cashImpactCents !== 0) {
    throw new RangeError('Descarte gerencial (D-14) não pode gerar efeito de caixa.')
  }
  return {
    eventId: disposal.eventId,
    itemId: disposal.itemId,
    sku: disposal.sku,
    title: disposal.title,
    cycleNumber: disposal.cycleNumber,
    originAcquisitionId,
    disposalDate: disposal.disposalDate,
    competenceYear: disposal.competenceYear,
    competenceMonth: disposal.competenceMonth,
    costState: disposal.costState,
    managerialLossCents:
      disposal.managerialLossCents === null ? null : parseMoneyCents(disposal.managerialLossCents),
    cashImpactCents: 0,
    reason: disposal.reason,
  }
}

export function toOperationalCashEntryFromFinance(
  entry: CashEntrySummary,
): OperationalCashEntryRecord {
  return {
    cashEntryId: entry.id,
    effectiveDate: entry.effectiveDate,
    direction: entry.entryDirection,
    origin: entry.entryOrigin,
    amountCents: parseMoneyCents(entry.amountCents),
    reconciliationStatus: entry.reconciliationStatus,
    originAcquisitionId: entry.originAcquisitionId,
    originReservationId: entry.originReservationId ?? null,
    originSaleId: entry.originSaleId ?? null,
    originExchangeId: entry.originExchangeId ?? null,
    originItemId: entry.originItemId,
    obligationId: entry.obligationId,
    saleReceiptId: entry.saleReceiptId ?? null,
    saleRefundId: entry.saleRefundId ?? null,
    saleChargeSettlementId: entry.saleChargeSettlementId ?? null,
    saleChargeRecoveryId: entry.saleChargeRecoveryId ?? null,
    reservationPaymentId: entry.reservationPaymentId ?? null,
    reservationRefundId: entry.reservationRefundId ?? null,
    exchangeBootSettlementId: entry.exchangeBootSettlementId ?? null,
  }
}

/**
 * Reconcilia um ponto mensal operacional da BI-01 diretamente contra uma fatia mensal
 * produzida pela RPC `query_company_managerial_result` da NEG-04.
 */
export function reconcileMonthlyPointWithNeg04Slice(
  point: OperationalMonthlyCompetencePoint,
  neg04Slice: ManagerialMonthlyResultSlice,
): { readonly reconciled: boolean; readonly discrepancies: readonly string[] } {
  const discrepancies: string[] = []

  if (
    point.competenceYear !== neg04Slice.competenceYear ||
    point.competenceMonth !== neg04Slice.competenceMonth
  ) {
    discrepancies.push('Competência mensal divergente entre BI-01 e NEG-04.')
  }
  if (point.salesNetRevenueCents !== neg04Slice.salesNetRevenueCents) {
    discrepancies.push(
      `salesNetRevenueCents diverge: BI-01=${point.salesNetRevenueCents.toString()} vs NEG-04=${neg04Slice.salesNetRevenueCents.toString()}.`,
    )
  }
  if (point.adjustmentsRevenueImpactCents !== neg04Slice.adjustmentsRevenueImpactCents) {
    discrepancies.push(
      `adjustmentsRevenueImpactCents diverge: BI-01=${point.adjustmentsRevenueImpactCents.toString()} vs NEG-04=${neg04Slice.adjustmentsRevenueImpactCents.toString()}.`,
    )
  }
  if (point.adjustmentsReintegratedCostCents !== neg04Slice.adjustmentsReintegratedCostCents) {
    discrepancies.push(
      `adjustmentsReintegratedCostCents diverge: BI-01=${point.adjustmentsReintegratedCostCents.toString()} vs NEG-04=${neg04Slice.adjustmentsReintegratedCostCents.toString()}.`,
    )
  }
  if (point.adjustmentsKnownProfitImpactCents !== neg04Slice.adjustmentsKnownProfitImpactCents) {
    discrepancies.push(
      `adjustmentsKnownProfitImpactCents diverge: BI-01=${point.adjustmentsKnownProfitImpactCents.toString()} vs NEG-04=${neg04Slice.adjustmentsKnownProfitImpactCents.toString()}.`,
    )
  }
  if (point.chargeRecoveriesTotalCents !== neg04Slice.chargeRecoveriesTotalCents) {
    discrepancies.push(
      `chargeRecoveriesTotalCents diverge: BI-01=${point.chargeRecoveriesTotalCents.toString()} vs NEG-04=${neg04Slice.chargeRecoveriesTotalCents.toString()}.`,
    )
  }
  if (point.disposalKnownLossCents !== neg04Slice.disposalKnownLossCents) {
    discrepancies.push(
      `disposalKnownLossCents diverge: BI-01=${point.disposalKnownLossCents.toString()} vs NEG-04=${neg04Slice.disposalKnownLossCents.toString()}.`,
    )
  }

  const bi01KnownNet =
    point.salesKnownProfitCents +
    point.adjustmentsKnownProfitImpactCents +
    point.chargeRecoveriesTotalCents -
    point.disposalKnownLossCents
  if (bi01KnownNet !== neg04Slice.netKnownManagerialResultCents) {
    discrepancies.push(
      `netKnownManagerialResultCents diverge: BI-01=${bi01KnownNet.toString()} vs NEG-04=${neg04Slice.netKnownManagerialResultCents.toString()}.`,
    )
  }

  const bi01Incomplete =
    point.unknownCostUnitCount > 0 ||
    point.incompleteCostAdjustmentCount > 0 ||
    point.unknownCostDisposalCount > 0
  if (bi01Incomplete !== neg04Slice.hasIncompleteCostCoverage) {
    discrepancies.push(
      `hasIncompleteCostCoverage diverge: BI-01=${String(bi01Incomplete)} vs NEG-04=${String(neg04Slice.hasIncompleteCostCoverage)}.`,
    )
  }

  return {
    reconciled: discrepancies.length === 0,
    discrepancies,
  }
}

// =============================================================================
// Origem por unidade (CA-50 / CA-45)
// =============================================================================

export function buildUnitOriginDetail(unit: OperationalSaleUnitRecord): UnitOriginDetail {
  const competenceKey = assertDateMatchesCompetence(
    unit.deliveryDate,
    unit.competenceYear,
    unit.competenceMonth,
    `Unidade vendida ${unit.saleLineId}`,
  )
  if (!Number.isInteger(unit.itemCycleNumber) || unit.itemCycleNumber < 1) {
    throw new RangeError(
      `Ciclo da unidade inválido na linha ${unit.saleLineId}: ${String(unit.itemCycleNumber)}.`,
    )
  }

  const netRevenue = parseMoneyCents(unit.netRevenueAmountCents, { allowNegative: true })
  const directCost = parseMoneyCents(unit.directCostCents)
  const allocatedCost =
    unit.allocatedCostCents === null ? null : parseMoneyCents(unit.allocatedCostCents)
  const totalCost = unit.totalCostCents === null ? null : parseMoneyCents(unit.totalCostCents)
  const costBasisState = evaluateUnitCostBasisState(totalCost, unit.costState)

  let profit: MetricValue<SignedMoneyCents>
  let marginPercent: MetricValue<number>
  let roiPercent: MetricValue<number>
  let hasNegativeProfit = false

  if (costBasisState === 'unknown') {
    if (unit.profitCents !== null) {
      throw new RangeError(
        `Unidade ${unit.saleLineId} com custo desconhecido não pode informar profitCents numérico.`,
      )
    }
    profit = { status: 'unavailable', value: null, reason: 'cost_unknown' }
    marginPercent = { status: 'unavailable', value: null, reason: 'cost_unknown' }
    roiPercent = { status: 'unavailable', value: null, reason: 'cost_unknown' }
  } else {
    const resolvedTotalCost = totalCost!
    if (allocatedCost !== null && BigInt(allocatedCost) + BigInt(directCost) !== BigInt(resolvedTotalCost)) {
      throw new RangeError(
        `Custo total da unidade ${unit.saleLineId} (${resolvedTotalCost}) diverge de alocado (${allocatedCost}) + direto (${directCost}).`,
      )
    }
    const expectedProfitBig = BigInt(netRevenue) - BigInt(resolvedTotalCost)
    const providedProfit =
      unit.profitCents === null
        ? parseMoneyCents(Number(expectedProfitBig), { allowNegative: true })
        : parseMoneyCents(unit.profitCents, { allowNegative: true })
    if (BigInt(providedProfit) !== expectedProfitBig) {
      throw new RangeError(
        `Lucro da unidade ${unit.saleLineId} (${providedProfit}) diverge de receita líquida (${netRevenue}) - custo total (${resolvedTotalCost}).`,
      )
    }

    hasNegativeProfit = providedProfit < 0
    profit = { status: 'available', value: providedProfit }

    const rawMargin = computeSaleMarginPercent(providedProfit, netRevenue)
    marginPercent =
      rawMargin === null
        ? { status: 'unavailable', value: null, reason: 'non_positive_revenue_denominator' }
        : { status: 'available', value: rawMargin }

    const rawRoi = computeSaleRoiPercent(providedProfit, resolvedTotalCost)
    roiPercent =
      rawRoi === null
        ? { status: 'unavailable', value: null, reason: 'zero_confirmed_cost_denominator' }
        : { status: 'available', value: rawRoi }
  }

  return {
    saleId: unit.saleId,
    saleLineId: unit.saleLineId,
    itemId: unit.itemId,
    sku: unit.sku,
    title: unit.title,
    category: unit.category,
    condition: unit.condition,
    itemCycleNumber: unit.itemCycleNumber,
    deliveryDate: unit.deliveryDate,
    competenceKey,
    competenceYear: unit.competenceYear,
    competenceMonth: unit.competenceMonth,
    originAcquisitionId: unit.originAcquisitionId,
    originAcquisitionTitle: unit.originAcquisitionTitle,
    originAcquisitionCompetenceDate: unit.originAcquisitionCompetenceDate,
    originExchangeId: unit.originExchangeId ?? null,
    costOrigin: unit.costOrigin,
    costBasisState,
    netRevenueAmountCents: netRevenue,
    allocatedCostCents: allocatedCost,
    directCostCents: directCost,
    totalCostCents: totalCost,
    profit,
    marginPercent,
    roiPercent,
    hasNegativeProfit,
  }
}

// =============================================================================
// Fechamento explícito, cobertura e elegibilidade ao recorde (CA-37 · D-19)
// =============================================================================

function indexPeriodClosings(
  closings: readonly ExplicitPeriodClosingState[] | undefined,
  source: ConcreteAnalyticsDataSource,
): ReadonlyMap<CompetenceMonthKey, ExplicitPeriodClosingState> {
  const map = new Map<CompetenceMonthKey, ExplicitPeriodClosingState>()
  if (!closings) {
    return map
  }
  for (const closing of closings) {
    if (closing.source !== source) {
      continue
    }
    const key = formatCompetenceMonthKey(closing.competenceYear, closing.competenceMonth)
    if (map.has(key)) {
      throw new RangeError(
        `Registro de fechamento explícito duplicado para ${source} na competência ${key}.`,
      )
    }
    if (closing.closingStatus === 'closed' && (!closing.closedAt || Number.isNaN(Date.parse(closing.closedAt)))) {
      throw new RangeError(
        `Fechamento explícito "closed" em ${key} (${source}) exige timestamp closedAt válido.`,
      )
    }
    map.set(key, closing)
  }
  return map
}

function resolveCoverageAndEligibility(params: {
  readonly explicitClosing: ExplicitPeriodClosingState | undefined
  readonly hasAnyActivity: boolean
  readonly hasIncompleteCost: boolean
}): {
  readonly closingStatus: PeriodClosingStatus
  readonly closedAt: string | null
  readonly coverageStatus: PeriodCoverageStatus
  readonly recordEligibility: RecordEligibilityEvaluation
} {
  const closingStatus: PeriodClosingStatus = params.explicitClosing?.closingStatus ?? 'unconfirmed'
  const closedAt = closingStatus === 'closed' ? (params.explicitClosing?.closedAt ?? null) : null
  const declaredCoverage = params.explicitClosing?.declaredCoverage ?? 'missing'
  const zeroActivityVerified = params.explicitClosing?.zeroActivityVerified ?? false

  let coverageStatus: PeriodCoverageStatus
  if (!params.hasAnyActivity) {
    if (
      closingStatus === 'closed' &&
      zeroActivityVerified &&
      declaredCoverage === 'complete'
    ) {
      coverageStatus = 'zero_activity_confirmed'
    } else if (closingStatus === 'open_partial' && declaredCoverage === 'partial') {
      coverageStatus = 'partial_period'
    } else {
      coverageStatus = 'no_data'
    }
  } else {
    const isPeriodPartial = closingStatus === 'open_partial' || declaredCoverage === 'partial'
    if (isPeriodPartial && params.hasIncompleteCost) {
      coverageStatus = 'partial_period_and_cost'
    } else if (isPeriodPartial) {
      coverageStatus = 'partial_period'
    } else if (params.hasIncompleteCost) {
      coverageStatus = 'partial_cost'
    } else {
      coverageStatus = 'complete'
    }
  }

  const exclusionReasons: (
    | 'not_closed'
    | 'partial_period'
    | 'incomplete_cost_coverage'
    | 'no_data'
  )[] = []

  if (closingStatus !== 'closed') {
    exclusionReasons.push('not_closed')
  }
  if (coverageStatus === 'partial_period' || coverageStatus === 'partial_period_and_cost') {
    exclusionReasons.push('partial_period')
  }
  if (params.hasIncompleteCost) {
    exclusionReasons.push('incomplete_cost_coverage')
  }
  if (coverageStatus === 'no_data') {
    exclusionReasons.push('no_data')
  }

  return {
    closingStatus,
    closedAt,
    coverageStatus,
    recordEligibility: {
      eligible: exclusionReasons.length === 0,
      exclusionReasons,
    },
  }
}

function uniqueSorted(values: Iterable<string>): readonly string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b))
}

function deriveDisposalLossCoverage(
  total: number,
  known: number,
  unknown: number,
): ManagerialLossCoverage {
  if (total === 0) {
    return 'none'
  }
  if (unknown === 0) {
    return 'complete'
  }
  if (known === 0) {
    return 'unknown'
  }
  return 'partial'
}

// =============================================================================
// Série mensal de caixa efetivo (separada de competência · CA-36 / CA-50)
// =============================================================================

export function buildMonthlyCashSeries(params: {
  readonly months: readonly ParsedCompetenceMonth[]
  readonly cashEntries: readonly OperationalCashEntryRecord[]
  readonly currencyCode?: CurrencyCode
  readonly acquisitionId?: string | null
}): MonthlyCashSeries {
  const currencyCode = params.currencyCode ?? 'BRL'
  const seenCashIds = new Set<string>()
  const buckets = new Map<CompetenceMonthKey, OperationalCashEntryRecord[]>()
  for (const month of params.months) {
    buckets.set(month.competenceKey, [])
  }

  for (const entry of params.cashEntries) {
    if (seenCashIds.has(entry.cashEntryId)) {
      throw new RangeError(`Movimento de caixa duplicado na série: "${entry.cashEntryId}".`)
    }
    seenCashIds.add(entry.cashEntryId)

    const expectedDirection = CANONICAL_CASH_DIRECTION_BY_ORIGIN[entry.origin]
    if (entry.direction !== expectedDirection) {
      throw new RangeError(
        `Direção de caixa inconsistente para origem "${entry.origin}" em ${entry.cashEntryId}: esperado "${expectedDirection}", recebido "${entry.direction}".`,
      )
    }

    parseMoneyCents(entry.amountCents)
    if (params.acquisitionId && entry.originAcquisitionId !== params.acquisitionId) {
      continue
    }

    const { competenceYear, competenceMonth } = extractSaleCompetence(entry.effectiveDate)
    const key = formatCompetenceMonthKey(competenceYear, competenceMonth)
    const bucket = buckets.get(key)
    if (bucket) {
      bucket.push(entry)
    }
  }

  let totalEntryCount = 0
  let totalInflowsCents = 0n
  let totalOutflowsCents = 0n

  const byMonth: MonthlyCashPoint[] = params.months.map((month) => {
    const entries = buckets.get(month.competenceKey)!
    let inflowsCents = 0n
    let outflowsCents = 0n
    const byOriginMutable: Partial<Record<CashEntryOrigin, AggregateMoneyCents>> = {}

    for (const entry of entries) {
      const amountBig = BigInt(parseMoneyCents(entry.amountCents))
      if (entry.direction === 'inflow') {
        inflowsCents += amountBig
      } else {
        outflowsCents += amountBig
      }
      byOriginMutable[entry.origin] = (byOriginMutable[entry.origin] ?? 0n) + amountBig
    }

    totalEntryCount += entries.length
    totalInflowsCents += inflowsCents
    totalOutflowsCents += outflowsCents

    return {
      competenceKey: month.competenceKey,
      competenceYear: month.competenceYear,
      competenceMonth: month.competenceMonth,
      currencyCode,
      entryCount: entries.length,
      inflowsCents,
      outflowsCents,
      netCashFlowCents: inflowsCents - outflowsCents,
      byOrigin: byOriginMutable,
      cashEntryIds: uniqueSorted(entries.map((entry) => entry.cashEntryId)),
    }
  })

  return {
    status: 'available',
    currencyCode,
    totalEntryCount,
    totalInflowsCents,
    totalOutflowsCents,
    totalNetCashFlowCents: totalInflowsCents - totalOutflowsCents,
    byMonth,
  }
}

// =============================================================================
// Acumulado por aquisição de origem (CA-50 · D-06)
// =============================================================================

export function buildAcquisitionOriginRollups(params: {
  readonly unitOrigins: readonly UnitOriginDetail[]
  readonly adjustments?: readonly OperationalSaleAdjustmentRecord[]
  readonly disposals?: readonly OperationalDisposalRecord[]
  readonly cashEntries?: readonly OperationalCashEntryRecord[]
  readonly currencyCode?: CurrencyCode
}): readonly AcquisitionOriginRollup[] {
  const currencyCode = params.currencyCode ?? 'BRL'
  const acqBySaleLineId = new Map<string, string | null>()
  const acqByItemId = new Map<string, string | null>()

  const groupKeyFor = (acquisitionId: string | null): string => acquisitionId ?? '__unlinked__'

  interface AcqAccumulator {
    originAcquisitionId: string | null
    originAcquisitionTitle: string | null
    originAcquisitionCompetenceDate: string | null
    units: UnitOriginDetail[]
    adjustmentImpactsByMonth: Map<CompetenceMonthKey, { knownProfit: bigint; unknownCount: number }>
    disposalLossesByMonth: Map<CompetenceMonthKey, { knownLoss: bigint; unknownCount: number }>
    cashInflows: bigint
    cashOutflows: bigint
    cashEntryIds: Set<string>
  }

  const groups = new Map<string, AcqAccumulator>()
  const ensureGroup = (
    acquisitionId: string | null,
    title: string | null,
    competenceDate: string | null,
  ): AcqAccumulator => {
    const key = groupKeyFor(acquisitionId)
    const existing = groups.get(key)
    if (existing) {
      if (!existing.originAcquisitionTitle && title) {
        existing.originAcquisitionTitle = title
      }
      if (!existing.originAcquisitionCompetenceDate && competenceDate) {
        existing.originAcquisitionCompetenceDate = competenceDate
      }
      return existing
    }
    const created: AcqAccumulator = {
      originAcquisitionId: acquisitionId,
      originAcquisitionTitle: title,
      originAcquisitionCompetenceDate: competenceDate,
      units: [],
      adjustmentImpactsByMonth: new Map(),
      disposalLossesByMonth: new Map(),
      cashInflows: 0n,
      cashOutflows: 0n,
      cashEntryIds: new Set(),
    }
    groups.set(key, created)
    return created
  }

  const acqSetBySaleId = new Map<string, Set<string | null>>()
  for (const unit of params.unitOrigins) {
    acqBySaleLineId.set(unit.saleLineId, unit.originAcquisitionId)
    acqByItemId.set(unit.itemId, unit.originAcquisitionId)
    const saleAcqSet = acqSetBySaleId.get(unit.saleId) ?? new Set<string | null>()
    saleAcqSet.add(unit.originAcquisitionId)
    acqSetBySaleId.set(unit.saleId, saleAcqSet)
    const group = ensureGroup(
      unit.originAcquisitionId,
      unit.originAcquisitionTitle,
      unit.originAcquisitionCompetenceDate,
    )
    group.units.push(unit)
  }

  for (const adj of params.adjustments ?? []) {
    const monthKey = formatCompetenceMonthKey(adj.competenceYear, adj.competenceMonth)
    if (adj.lines && adj.lines.length > 0) {
      for (const line of adj.lines) {
        const resolvedAcq =
          line.originAcquisitionId !== undefined
            ? line.originAcquisitionId
            : acqBySaleLineId.get(line.saleLineId)
        if (resolvedAcq === undefined) {
          continue
        }
        const group = groups.get(groupKeyFor(resolvedAcq))
        if (!group) {
          continue
        }
        const entry = group.adjustmentImpactsByMonth.get(monthKey) ?? {
          knownProfit: 0n,
          unknownCount: 0,
        }
        if (line.profitImpactCents === null) {
          entry.unknownCount += 1
        } else {
          entry.knownProfit += BigInt(parseMoneyCents(line.profitImpactCents, { allowNegative: true }))
        }
        group.adjustmentImpactsByMonth.set(monthKey, entry)
      }
    }
  }

  for (const disposal of params.disposals ?? []) {
    const resolvedAcq =
      disposal.originAcquisitionId !== undefined
        ? disposal.originAcquisitionId
        : acqByItemId.get(disposal.itemId)
    if (resolvedAcq === undefined) {
      continue
    }
    const group = groups.get(groupKeyFor(resolvedAcq))
    if (!group) {
      continue
    }
    const monthKey = formatCompetenceMonthKey(disposal.competenceYear, disposal.competenceMonth)
    const entry = group.disposalLossesByMonth.get(monthKey) ?? {
      knownLoss: 0n,
      unknownCount: 0,
    }
    if (disposal.costState === 'known' && disposal.managerialLossCents !== null) {
      entry.knownLoss += BigInt(parseMoneyCents(disposal.managerialLossCents))
    } else {
      entry.unknownCount += 1
    }
    group.disposalLossesByMonth.set(monthKey, entry)
  }

  for (const cashEntry of params.cashEntries ?? []) {
    let targetAcquisitionId = cashEntry.originAcquisitionId ?? null
    if (!targetAcquisitionId && cashEntry.originSaleId) {
      const saleAcqs = acqSetBySaleId.get(cashEntry.originSaleId)
      if (saleAcqs && saleAcqs.size === 1) {
        const [onlyAcq] = saleAcqs
        if (onlyAcq !== null && onlyAcq !== undefined) {
          targetAcquisitionId = onlyAcq
        }
      }
    }
    if (!targetAcquisitionId) {
      continue
    }
    const group = groups.get(groupKeyFor(targetAcquisitionId))
    if (!group) {
      continue
    }
    const amountBig = BigInt(parseMoneyCents(cashEntry.amountCents))
    if (cashEntry.direction === 'inflow') {
      group.cashInflows += amountBig
    } else {
      group.cashOutflows += amountBig
    }
    group.cashEntryIds.add(cashEntry.cashEntryId)
  }

  const rollups: AcquisitionOriginRollup[] = []

  for (const group of groups.values()) {
    const monthKeys = new Set<CompetenceMonthKey>()
    for (const unit of group.units) {
      monthKeys.add(unit.competenceKey)
    }
    for (const key of group.adjustmentImpactsByMonth.keys()) {
      monthKeys.add(key)
    }
    for (const key of group.disposalLossesByMonth.keys()) {
      monthKeys.add(key)
    }

    const sortedMonthKeys = [...monthKeys].sort(compareCompetenceMonthKeys)
    let knownCostUnitCount = 0
    let confirmedZeroCostUnitCount = 0
    let unknownCostUnitCount = 0
    let totalNetRevenueCents = 0n
    let totalKnownCostCents = 0n
    let totalKnownUnitProfitCents = 0n
    let totalAdjustmentsProfitImpactCents = 0n
    let totalDisposalKnownLossCents = 0n
    let totalExtraUnknownFacts = 0

    const byCompetenceMonth: AcquisitionMonthlyContribution[] = sortedMonthKeys.map((monthKey) => {
      const parsed = parseCompetenceMonthKey(monthKey)
      const monthUnits = group.units.filter((unit) => unit.competenceKey === monthKey)
      const adjBucket = group.adjustmentImpactsByMonth.get(monthKey) ?? {
        knownProfit: 0n,
        unknownCount: 0,
      }
      const dispBucket = group.disposalLossesByMonth.get(monthKey) ?? {
        knownLoss: 0n,
        unknownCount: 0,
      }

      let monthKnownUnits = 0
      let monthUnknownUnits = 0
      let monthRevenue = 0n
      let monthKnownCost = 0n
      let monthKnownUnitProfit = 0n

      for (const unit of monthUnits) {
        monthRevenue += BigInt(unit.netRevenueAmountCents)
        if (unit.costBasisState === 'unknown') {
          monthUnknownUnits += 1
          unknownCostUnitCount += 1
        } else {
          monthKnownUnits += 1
          knownCostUnitCount += 1
          if (unit.costBasisState === 'confirmed_zero') {
            confirmedZeroCostUnitCount += 1
          }
          monthKnownCost += BigInt(unit.totalCostCents!)
          if (unit.profit.status === 'available') {
            monthKnownUnitProfit += BigInt(unit.profit.value)
          }
        }
      }

      totalNetRevenueCents += monthRevenue
      totalKnownCostCents += monthKnownCost
      totalKnownUnitProfitCents += monthKnownUnitProfit
      totalAdjustmentsProfitImpactCents += adjBucket.knownProfit
      totalDisposalKnownLossCents += dispBucket.knownLoss
      totalExtraUnknownFacts += adjBucket.unknownCount + dispBucket.unknownCount

      const monthUnknownTotal = monthUnknownUnits + adjBucket.unknownCount + dispBucket.unknownCount
      const monthKnownNetProfit = monthKnownUnitProfit + adjBucket.knownProfit - dispBucket.knownLoss

      const recognizedCost: MetricValue<AggregateMoneyCents> =
        monthUnknownUnits === 0
          ? { status: 'available', value: monthKnownCost }
          : monthKnownUnits > 0
            ? {
                status: 'partial',
                knownValue: monthKnownCost,
                knownRecordCount: monthKnownUnits,
                unavailableRecordCount: monthUnknownUnits,
                reason: 'incomplete_cost_coverage',
              }
            : { status: 'unavailable', value: null, reason: 'cost_unknown' }

      const realizedProfit: MetricValue<AggregateMoneyCents> =
        monthUnknownTotal === 0
          ? { status: 'available', value: monthKnownNetProfit }
          : monthKnownUnits > 0 || adjBucket.knownProfit !== 0n || dispBucket.knownLoss !== 0n
            ? {
                status: 'partial',
                knownValue: monthKnownNetProfit,
                knownRecordCount: monthKnownUnits,
                unavailableRecordCount: monthUnknownTotal,
                reason: 'incomplete_cost_coverage',
              }
            : { status: 'unavailable', value: null, reason: 'cost_unknown' }

      return {
        competenceKey: monthKey,
        competenceYear: parsed.competenceYear,
        competenceMonth: parsed.competenceMonth,
        soldUnitCount: monthUnits.length,
        knownCostUnitCount: monthKnownUnits,
        unknownCostUnitCount: monthUnknownUnits,
        netRevenueCents: monthRevenue,
        recognizedCost,
        adjustmentsProfitImpactCents: adjBucket.knownProfit,
        disposalKnownLossCents: dispBucket.knownLoss,
        realizedProfit,
        saleIds: uniqueSorted(monthUnits.map((unit) => unit.saleId)),
        saleLineIds: uniqueSorted(monthUnits.map((unit) => unit.saleLineId)),
        itemIds: uniqueSorted(monthUnits.map((unit) => unit.itemId)),
      }
    })

    const totalUnknownFacts = unknownCostUnitCount + totalExtraUnknownFacts
    const costCoverage: 'complete' | 'partial' | 'unknown' =
      totalUnknownFacts === 0
        ? 'complete'
        : knownCostUnitCount > 0
          ? 'partial'
          : 'unknown'

    const accumulatedKnownProfit =
      totalKnownUnitProfitCents + totalAdjustmentsProfitImpactCents - totalDisposalKnownLossCents

    const totalRecognizedCost: MetricValue<AggregateMoneyCents> =
      unknownCostUnitCount === 0
        ? { status: 'available', value: totalKnownCostCents }
        : knownCostUnitCount > 0
          ? {
              status: 'partial',
              knownValue: totalKnownCostCents,
              knownRecordCount: knownCostUnitCount,
              unavailableRecordCount: unknownCostUnitCount,
              reason: 'incomplete_cost_coverage',
            }
          : { status: 'unavailable', value: null, reason: 'cost_unknown' }

    const accumulatedRealizedProfit: MetricValue<AggregateMoneyCents> =
      costCoverage === 'complete'
        ? { status: 'available', value: accumulatedKnownProfit }
        : costCoverage === 'partial'
          ? {
              status: 'partial',
              knownValue: accumulatedKnownProfit,
              knownRecordCount: knownCostUnitCount,
              unavailableRecordCount: totalUnknownFacts,
              reason: 'incomplete_cost_coverage',
            }
          : { status: 'unavailable', value: null, reason: 'cost_unknown' }

    let marginPercent: MetricValue<number>
    let roiPercent: MetricValue<number>
    if (costCoverage === 'complete') {
      const m = computeAggregateRatioPercent(accumulatedKnownProfit, totalNetRevenueCents)
      marginPercent =
        m === null
          ? { status: 'unavailable', value: null, reason: 'non_positive_revenue_denominator' }
          : { status: 'available', value: m }
      const r = computeAggregateRatioPercent(accumulatedKnownProfit, totalKnownCostCents)
      roiPercent =
        r === null
          ? { status: 'unavailable', value: null, reason: 'zero_confirmed_cost_denominator' }
          : { status: 'available', value: r }
    } else {
      const reason = costCoverage === 'partial' ? 'incomplete_cost_coverage' : 'cost_unknown'
      marginPercent = { status: 'unavailable', value: null, reason }
      roiPercent = { status: 'unavailable', value: null, reason }
    }

    rollups.push({
      originAcquisitionId: group.originAcquisitionId,
      originAcquisitionTitle: group.originAcquisitionTitle,
      originAcquisitionCompetenceDate: group.originAcquisitionCompetenceDate,
      currencyCode,
      soldUnitCount: group.units.length,
      knownCostUnitCount,
      confirmedZeroCostUnitCount,
      unknownCostUnitCount,
      costCoverage,
      totalNetRevenueCents,
      totalRecognizedCost,
      totalAdjustmentsProfitImpactCents,
      totalDisposalKnownLossCents,
      accumulatedRealizedProfit,
      marginPercent,
      roiPercent,
      byCompetenceMonth,
      unitOrigins: [...group.units].sort((a, b) => {
        const byDate = a.deliveryDate.localeCompare(b.deliveryDate)
        return byDate !== 0 ? byDate : a.saleLineId.localeCompare(b.saleLineId)
      }),
      attributedCashInflowsCents: group.cashInflows,
      attributedCashOutflowsCents: group.cashOutflows,
      attributedNetCashCents: group.cashInflows - group.cashOutflows,
      attributedCashEntryIds: uniqueSorted(group.cashEntryIds),
      capitalRecoveryPolicy: 'deferred_to_bi03_d22',
    })
  }

  return rollups.sort((a, b) => {
    if (a.originAcquisitionId === null && b.originAcquisitionId !== null) return 1
    if (a.originAcquisitionId !== null && b.originAcquisitionId === null) return -1
    const dateA = a.originAcquisitionCompetenceDate ?? ''
    const dateB = b.originAcquisitionCompetenceDate ?? ''
    const byDate = dateA.localeCompare(dateB)
    if (byDate !== 0) return byDate
    return (a.originAcquisitionId ?? '').localeCompare(b.originAcquisitionId ?? '')
  })
}

// =============================================================================
// Recordes mensais e empates (CA-37 · RF-11 §3.11.4)
// =============================================================================

export function evaluateMonthlyProfitRecord(
  points: readonly (OperationalMonthlyCompetencePoint | LegacyMonthlyCompetencePoint)[],
  source: ConcreteAnalyticsDataSource,
  currencyCode: CurrencyCode = 'BRL',
): MonthlyProfitRecordSummary {
  const excludedMonths: MonthlyRecordExclusion[] = []
  const eligiblePoints: {
    readonly competenceKey: CompetenceMonthKey
    readonly competenceYear: number
    readonly competenceMonth: number
    readonly realizedProfitCents: AggregateMoneyCents
    readonly coverageStatus: 'complete' | 'zero_activity_confirmed'
  }[] = []

  for (const point of points) {
    if (
      point.recordEligibility.eligible &&
      point.closingStatus === 'closed' &&
      point.realizedProfit.status === 'available' &&
      (point.coverageStatus === 'complete' || point.coverageStatus === 'zero_activity_confirmed')
    ) {
      eligiblePoints.push({
        competenceKey: point.competenceKey,
        competenceYear: point.competenceYear,
        competenceMonth: point.competenceMonth,
        realizedProfitCents: point.realizedProfit.value,
        coverageStatus: point.coverageStatus,
      })
    } else {
      excludedMonths.push({
        competenceKey: point.competenceKey,
        competenceYear: point.competenceYear,
        competenceMonth: point.competenceMonth,
        closingStatus: point.closingStatus,
        coverageStatus: point.coverageStatus,
        exclusionReasons: point.recordEligibility.exclusionReasons,
      })
    }
  }

  let recordProfitCents: AggregateMoneyCents | null = null
  const tiedMonths: MonthlyRecordWinner[] = []

  if (eligiblePoints.length > 0) {
    let maxProfit = eligiblePoints[0]!.realizedProfitCents
    for (const candidate of eligiblePoints) {
      if (candidate.realizedProfitCents > maxProfit) {
        maxProfit = candidate.realizedProfitCents
      }
    }
    recordProfitCents = maxProfit

    for (const candidate of eligiblePoints) {
      if (candidate.realizedProfitCents === maxProfit) {
        tiedMonths.push({
          competenceKey: candidate.competenceKey,
          competenceYear: candidate.competenceYear,
          competenceMonth: candidate.competenceMonth,
          realizedProfitCents: candidate.realizedProfitCents,
          closingStatus: 'closed',
          coverageStatus: candidate.coverageStatus,
        })
      }
    }
    tiedMonths.sort((a, b) => compareCompetenceMonthKeys(a.competenceKey, b.competenceKey))
  }

  const partialHighlights: PartialMonthHighlight[] = []
  for (const point of points) {
    if (point.closingStatus === 'closed' && point.recordEligibility.eligible) {
      continue
    }
    if (point.coverageStatus === 'no_data') {
      continue
    }
    const comparableValue =
      point.realizedProfit.status === 'available'
        ? point.realizedProfit.value
        : point.realizedProfit.status === 'partial'
          ? point.realizedProfit.knownValue
          : null

    const exceedsClosedRecord =
      comparableValue !== null && recordProfitCents !== null && comparableValue > recordProfitCents
    const deltaAgainstClosedRecordCents =
      comparableValue !== null && recordProfitCents !== null
        ? comparableValue - recordProfitCents
        : null

    partialHighlights.push({
      competenceKey: point.competenceKey,
      competenceYear: point.competenceYear,
      competenceMonth: point.competenceMonth,
      closingStatus: point.closingStatus,
      coverageStatus: point.coverageStatus,
      realizedProfit: point.realizedProfit,
      exceedsClosedRecord,
      deltaAgainstClosedRecordCents,
    })
  }

  if (tiedMonths.length === 0) {
    return {
      source,
      currencyCode,
      profitConcept: 'realized_competence_profit_before_general_expenses',
      status: 'unavailable',
      isTie: false,
      recordProfitCents: null,
      tiedMonths: [],
      eligibleClosedMonthCount: 0,
      excludedMonths,
      partialHighlights,
      unavailableReason: 'no_comparable_closed_months',
    }
  }

  return {
    source,
    currencyCode,
    profitConcept: 'realized_competence_profit_before_general_expenses',
    status: tiedMonths.length > 1 ? 'tied' : 'single_winner',
    isTie: tiedMonths.length > 1,
    recordProfitCents,
    tiedMonths,
    eligibleClosedMonthCount: eligiblePoints.length,
    excludedMonths,
    partialHighlights,
    unavailableReason: null,
  }
}

// =============================================================================
// Série mensal operacional completa (CA-36 / CA-37 / CA-45 / CA-50)
// =============================================================================

export function buildOperationalMonthlyAnalytics(
  dataset: OperationalAnalyticsDataset,
  query: MonthlyAnalyticsQuery,
): OperationalMonthlyAnalyticsReport {
  if (query.source !== 'operational') {
    throw new RangeError(
      `buildOperationalMonthlyAnalytics exige query.source="operational" (recebido "${query.source}").`,
    )
  }

  const validation = validateMonthlyAnalyticsQuery(query)
  if (!validation.ok) {
    throw new RangeError(validation.error)
  }
  const months = validation.months
  const monthSet = new Set<CompetenceMonthKey>(months.map((m) => m.competenceKey))
  const currencyCode = dataset.currencyCode ?? 'BRL'

  // Valida unicidade de (itemId, itemCycleNumber) e de saleLineId — protege contra dupla contagem de custo (CA-50 / NEG-04).
  const seenItemCycles = new Set<string>()
  const seenSaleLineIds = new Set<string>()
  const allUnitDetails: UnitOriginDetail[] = []
  const saleChannelBySaleLineId = new Map<string, SaleChannel | null>()

  for (const rawUnit of dataset.saleUnits) {
    if (seenSaleLineIds.has(rawUnit.saleLineId)) {
      throw new RangeError(`Linha de venda duplicada na consulta analítica: "${rawUnit.saleLineId}".`)
    }
    seenSaleLineIds.add(rawUnit.saleLineId)

    const cycleKey = `${rawUnit.itemId}::c${rawUnit.itemCycleNumber}`
    if (seenItemCycles.has(cycleKey)) {
      throw new RangeError(
        `Ciclo vendido duplicado detectado (${cycleKey}): o custo de cada unidade por ciclo só pode ser reconhecido uma vez.`,
      )
    }
    seenItemCycles.add(cycleKey)

    const detail = buildUnitOriginDetail(rawUnit)
    allUnitDetails.push(detail)
    saleChannelBySaleLineId.set(rawUnit.saleLineId, rawUnit.salesChannel ?? null)
  }

  const normalizedCategoryFilter = query.category?.trim().toLocaleLowerCase('pt-BR') || null
  const hasNarrowFilter = Boolean(
    query.acquisitionId ||
      normalizedCategoryFilter ||
      (query.condition && query.condition !== 'all') ||
      (query.salesChannel && query.salesChannel !== 'all'),
  )

  const matchingUnits = allUnitDetails.filter((unit) => {
    if (!monthSet.has(unit.competenceKey)) {
      return false
    }
    if (query.acquisitionId && unit.originAcquisitionId !== query.acquisitionId) {
      return false
    }
    if (
      normalizedCategoryFilter &&
      unit.category.trim().toLocaleLowerCase('pt-BR') !== normalizedCategoryFilter
    ) {
      return false
    }
    if (query.condition && query.condition !== 'all' && unit.condition !== query.condition) {
      return false
    }
    if (
      query.salesChannel &&
      query.salesChannel !== 'all' &&
      saleChannelBySaleLineId.get(unit.saleLineId) !== query.salesChannel
    ) {
      return false
    }
    return true
  })

  const allUnitsMatchingFilters = allUnitDetails.filter((unit) => {
    if (query.acquisitionId && unit.originAcquisitionId !== query.acquisitionId) return false
    if (
      normalizedCategoryFilter &&
      unit.category.trim().toLocaleLowerCase('pt-BR') !== normalizedCategoryFilter
    ) {
      return false
    }
    if (query.condition && query.condition !== 'all' && unit.condition !== query.condition) {
      return false
    }
    if (
      query.salesChannel &&
      query.salesChannel !== 'all' &&
      saleChannelBySaleLineId.get(unit.saleLineId) !== query.salesChannel
    ) {
      return false
    }
    return true
  })

  const matchingSaleIds = new Set(matchingUnits.map((u) => u.saleId))
  const allSaleIdsMatchingFilters = new Set(allUnitsMatchingFilters.map((u) => u.saleId))
  const allSaleLineIdsMatchingFilters = new Set(allUnitsMatchingFilters.map((u) => u.saleLineId))

  const seenAdjustmentIds = new Set<string>()
  const adjustmentsInScope: OperationalSaleAdjustmentRecord[] = []
  for (const adj of dataset.adjustments ?? []) {
    if (seenAdjustmentIds.has(adj.adjustmentId)) {
      throw new RangeError(`Ajuste NEG-04 duplicado na consulta: "${adj.adjustmentId}".`)
    }
    seenAdjustmentIds.add(adj.adjustmentId)
    const key = assertDateMatchesCompetence(
      adj.effectiveDate,
      adj.competenceYear,
      adj.competenceMonth,
      `Ajuste ${adj.adjustmentId}`,
    )
    if (!monthSet.has(key)) {
      continue
    }
    if (hasNarrowFilter) {
      if (adj.lines && adj.lines.length > 0) {
        const filteredLines = adj.lines.filter(
          (line) =>
            allSaleLineIdsMatchingFilters.has(line.saleLineId) ||
            (query.acquisitionId !== null &&
              query.acquisitionId !== undefined &&
              !normalizedCategoryFilter &&
              (!query.condition || query.condition === 'all') &&
              (!query.salesChannel || query.salesChannel === 'all') &&
              line.originAcquisitionId === query.acquisitionId),
        )
        if (filteredLines.length === 0) {
          continue
        }
        if (filteredLines.length === adj.lines.length) {
          adjustmentsInScope.push(adj)
        } else {
          let revAdjSum = 0n
          let knownReturnCount = 0
          let unknownReturnCount = 0
          let reintCostSum = 0n
          let profitImpactSum = 0n
          for (const line of filteredLines) {
            revAdjSum += BigInt(parseMoneyCents(line.revenueAdjustmentCents))
            if (line.physicalReturn) {
              if (line.reintegratedCostCents === null || line.profitImpactCents === null) {
                unknownReturnCount += 1
              } else {
                knownReturnCount += 1
                reintCostSum += BigInt(parseMoneyCents(line.reintegratedCostCents))
                profitImpactSum += BigInt(
                  parseMoneyCents(line.profitImpactCents, { allowNegative: true }),
                )
              }
            } else {
              profitImpactSum += BigInt(
                parseMoneyCents(
                  line.profitImpactCents ?? -parseMoneyCents(line.revenueAdjustmentCents),
                  { allowNegative: true },
                ),
              )
            }
          }
          const costCompleteness =
            knownReturnCount === 0 && unknownReturnCount === 0
              ? 'not_applicable'
              : unknownReturnCount === 0
                ? 'complete'
                : knownReturnCount === 0
                  ? 'unknown'
                  : 'partial'
          adjustmentsInScope.push({
            ...adj,
            revenueAdjustmentCents: parseMoneyCents(Number(revAdjSum)),
            costCompleteness,
            reintegratedCostCents:
              costCompleteness === 'complete' || costCompleteness === 'not_applicable'
                ? parseMoneyCents(Number(reintCostSum))
                : null,
            profitImpactCents:
              costCompleteness === 'complete' || costCompleteness === 'not_applicable'
                ? parseMoneyCents(Number(profitImpactSum), { allowNegative: true })
                : null,
            lines: filteredLines,
          })
        }
        continue
      }
      if (!matchingSaleIds.has(adj.saleId) && !allSaleIdsMatchingFilters.has(adj.saleId)) {
        continue
      }
    }
    adjustmentsInScope.push(adj)
  }

  const seenRecoveryIds = new Set<string>()
  const recoveriesInScope: OperationalChargeRecoveryRecord[] = []
  for (const rec of dataset.chargeRecoveries ?? []) {
    if (seenRecoveryIds.has(rec.recoveryId)) {
      throw new RangeError(`Recuperação de encargo duplicada na consulta: "${rec.recoveryId}".`)
    }
    seenRecoveryIds.add(rec.recoveryId)
    const key = assertDateMatchesCompetence(
      rec.effectiveDate,
      rec.competenceYear,
      rec.competenceMonth,
      `Recuperação ${rec.recoveryId}`,
    )
    if (!monthSet.has(key)) {
      continue
    }
    if (hasNarrowFilter && !matchingSaleIds.has(rec.saleId) && !allSaleIdsMatchingFilters.has(rec.saleId)) {
      continue
    }
    recoveriesInScope.push(rec)
  }

  const seenDisposalEventIds = new Set<string>()
  const disposalsInScope: OperationalDisposalRecord[] = []
  for (const disp of dataset.disposals ?? []) {
    if (seenDisposalEventIds.has(disp.eventId)) {
      throw new RangeError(`Descarte NEG-04 duplicado na consulta: "${disp.eventId}".`)
    }
    seenDisposalEventIds.add(disp.eventId)
    if (disp.cashImpactCents !== 0) {
      throw new RangeError(`Descarte ${disp.eventId} não pode produzir movimento de caixa.`)
    }
    const key = assertDateMatchesCompetence(
      disp.disposalDate,
      disp.competenceYear,
      disp.competenceMonth,
      `Descarte ${disp.eventId}`,
    )
    if (!monthSet.has(key)) {
      continue
    }
    if (query.acquisitionId && disp.originAcquisitionId !== query.acquisitionId) {
      continue
    }
    if (
      normalizedCategoryFilter &&
      (disp.category?.trim().toLocaleLowerCase('pt-BR') ?? null) !== normalizedCategoryFilter
    ) {
      continue
    }
    if (
      query.condition &&
      query.condition !== 'all' &&
      (disp.condition ?? null) !== query.condition
    ) {
      continue
    }
    if (query.salesChannel && query.salesChannel !== 'all') {
      continue
    }
    disposalsInScope.push(disp)
  }

  const generalExpensesByMonth = new Map<
    CompetenceMonthKey,
    OperationalGeneralExpenseReferenceRecord[]
  >()
  for (const exp of dataset.generalExpensesReference ?? []) {
    const key = assertDateMatchesCompetence(
      exp.competenceDate,
      exp.competenceYear,
      exp.competenceMonth,
      `Despesa geral ${exp.obligationId}`,
    )
    if (!monthSet.has(key)) {
      continue
    }
    const list = generalExpensesByMonth.get(key) ?? []
    list.push(exp)
    generalExpensesByMonth.set(key, list)
  }

  const closingsByMonth = indexPeriodClosings(dataset.periodClosings, 'operational')

  const competenceSeries: OperationalMonthlyCompetencePoint[] = months.map((month) => {
    const monthUnits = matchingUnits.filter((u) => u.competenceKey === month.competenceKey)
    const monthAdjustments = adjustmentsInScope.filter(
      (a) =>
        a.competenceYear === month.competenceYear && a.competenceMonth === month.competenceMonth,
    )
    const monthRecoveries = recoveriesInScope.filter(
      (r) =>
        r.competenceYear === month.competenceYear && r.competenceMonth === month.competenceMonth,
    )
    const monthDisposals = disposalsInScope.filter(
      (d) =>
        d.competenceYear === month.competenceYear && d.competenceMonth === month.competenceMonth,
    )
    const monthGeneralExpenses = generalExpensesByMonth.get(month.competenceKey) ?? []

    let salesNetRevenueCents = 0n
    let salesKnownCostCents = 0n
    let salesKnownProfitCents = 0n
    let knownCostUnitCount = 0
    let confirmedZeroCostUnitCount = 0
    let unknownCostUnitCount = 0
    let negativeProfitUnitCount = 0

    for (const unit of monthUnits) {
      salesNetRevenueCents += BigInt(unit.netRevenueAmountCents)
      if (unit.costBasisState === 'unknown') {
        unknownCostUnitCount += 1
      } else {
        knownCostUnitCount += 1
        if (unit.costBasisState === 'confirmed_zero') {
          confirmedZeroCostUnitCount += 1
        }
        salesKnownCostCents += BigInt(unit.totalCostCents!)
        if (unit.profit.status === 'available') {
          salesKnownProfitCents += BigInt(unit.profit.value)
          if (unit.hasNegativeProfit) {
            negativeProfitUnitCount += 1
          }
        }
      }
    }

    let adjustmentsRevenueImpactCents = 0n
    let adjustmentsReintegratedCostCents = 0n
    let adjustmentsKnownProfitImpactCents = 0n
    let completeAdjustmentCount = 0
    let incompleteCostAdjustmentCount = 0

    for (const adj of monthAdjustments) {
      adjustmentsRevenueImpactCents -= BigInt(parseMoneyCents(adj.revenueAdjustmentCents))
      if (adj.reintegratedCostCents !== null) {
        adjustmentsReintegratedCostCents += BigInt(parseMoneyCents(adj.reintegratedCostCents))
      }
      if (adj.profitImpactCents !== null && adj.costCompleteness !== 'partial' && adj.costCompleteness !== 'unknown') {
        adjustmentsKnownProfitImpactCents += BigInt(
          parseMoneyCents(adj.profitImpactCents, { allowNegative: true }),
        )
        completeAdjustmentCount += 1
      } else {
        incompleteCostAdjustmentCount += 1
      }
    }

    let chargeRecoveriesTotalCents = 0n
    for (const rec of monthRecoveries) {
      chargeRecoveriesTotalCents += BigInt(parseMoneyCents(rec.amountCents))
    }

    let knownCostDisposalCount = 0
    let unknownCostDisposalCount = 0
    let disposalKnownLossCents = 0n
    for (const disp of monthDisposals) {
      if (disp.costState === 'known' && disp.managerialLossCents !== null) {
        knownCostDisposalCount += 1
        disposalKnownLossCents += BigInt(parseMoneyCents(disp.managerialLossCents))
      } else {
        unknownCostDisposalCount += 1
      }
    }

    let recordedGeneralExpensesReferenceCents = 0n
    for (const exp of monthGeneralExpenses) {
      recordedGeneralExpensesReferenceCents += BigInt(parseMoneyCents(exp.amountCents))
    }

    const hasAnyActivity =
      monthUnits.length > 0 ||
      monthAdjustments.length > 0 ||
      monthRecoveries.length > 0 ||
      monthDisposals.length > 0

    const unknownFactsCount =
      unknownCostUnitCount + incompleteCostAdjustmentCount + unknownCostDisposalCount
    const knownFactsCount =
      knownCostUnitCount +
      completeAdjustmentCount +
      monthRecoveries.length +
      knownCostDisposalCount
    const hasIncompleteCost = unknownFactsCount > 0

    const { closingStatus, closedAt, coverageStatus, recordEligibility } =
      resolveCoverageAndEligibility({
        explicitClosing: closingsByMonth.get(month.competenceKey),
        hasAnyActivity,
        hasIncompleteCost,
      })

    const totalNetRevenueValue = salesNetRevenueCents + adjustmentsRevenueImpactCents
    const totalNetRecognizedCostValue =
      salesKnownCostCents - adjustmentsReintegratedCostCents + disposalKnownLossCents
    const totalKnownManagerialResult =
      salesKnownProfitCents +
      adjustmentsKnownProfitImpactCents +
      chargeRecoveriesTotalCents -
      disposalKnownLossCents

    let netRevenue: MetricValue<AggregateMoneyCents>
    let recognizedCost: MetricValue<AggregateMoneyCents>
    let realizedProfit: MetricValue<AggregateMoneyCents>
    let marginPercent: MetricValue<number>
    let roiPercent: MetricValue<number>

    if (coverageStatus === 'no_data') {
      netRevenue = { status: 'unavailable', value: null, reason: 'no_data' }
      recognizedCost = { status: 'unavailable', value: null, reason: 'no_data' }
      realizedProfit = { status: 'unavailable', value: null, reason: 'no_data' }
      marginPercent = { status: 'unavailable', value: null, reason: 'no_data' }
      roiPercent = { status: 'unavailable', value: null, reason: 'no_data' }
    } else if (coverageStatus === 'zero_activity_confirmed') {
      netRevenue = { status: 'available', value: 0n }
      recognizedCost = { status: 'available', value: 0n }
      realizedProfit = { status: 'available', value: 0n }
      marginPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      roiPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
    } else if (!hasAnyActivity) {
      // Mês explicitamente `open_partial` sem vendas ainda: período parcial, não zero fechado.
      netRevenue = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      recognizedCost = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      realizedProfit = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      marginPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      roiPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
    } else {
      netRevenue = { status: 'available', value: totalNetRevenueValue }

      if (!hasIncompleteCost) {
        recognizedCost = { status: 'available', value: totalNetRecognizedCostValue }
        realizedProfit = { status: 'available', value: totalKnownManagerialResult }

        const m = computeAggregateRatioPercent(totalKnownManagerialResult, totalNetRevenueValue)
        marginPercent =
          m === null
            ? { status: 'unavailable', value: null, reason: 'non_positive_revenue_denominator' }
            : { status: 'available', value: m }

        const r = computeAggregateRatioPercent(totalKnownManagerialResult, totalNetRecognizedCostValue)
        roiPercent =
          r === null
            ? {
                status: 'unavailable',
                value: null,
                reason:
                  totalNetRecognizedCostValue === 0n && confirmedZeroCostUnitCount > 0
                    ? 'zero_confirmed_cost_denominator'
                    : 'non_positive_cost_denominator',
              }
            : { status: 'available', value: r }
      } else if (knownFactsCount > 0) {
        recognizedCost = {
          status: 'partial',
          knownValue: totalNetRecognizedCostValue,
          knownRecordCount: knownCostUnitCount + knownCostDisposalCount,
          unavailableRecordCount: unknownFactsCount,
          reason: 'incomplete_cost_coverage',
        }
        realizedProfit = {
          status: 'partial',
          knownValue: totalKnownManagerialResult,
          knownRecordCount: knownFactsCount,
          unavailableRecordCount: unknownFactsCount,
          reason: 'incomplete_cost_coverage',
        }
        marginPercent = { status: 'unavailable', value: null, reason: 'incomplete_cost_coverage' }
        roiPercent = { status: 'unavailable', value: null, reason: 'incomplete_cost_coverage' }
      } else {
        recognizedCost = { status: 'unavailable', value: null, reason: 'cost_unknown' }
        realizedProfit = { status: 'unavailable', value: null, reason: 'cost_unknown' }
        marginPercent = { status: 'unavailable', value: null, reason: 'cost_unknown' }
        roiPercent = { status: 'unavailable', value: null, reason: 'cost_unknown' }
      }
    }

    const hasNegativeRealizedResult =
      (realizedProfit.status === 'available' && realizedProfit.value < 0n) ||
      (realizedProfit.status === 'partial' && realizedProfit.knownValue < 0n)

    const saleIds = uniqueSorted(monthUnits.map((u) => u.saleId))

    return {
      competenceKey: month.competenceKey,
      competenceYear: month.competenceYear,
      competenceMonth: month.competenceMonth,
      source: 'operational',
      currencyCode,
      closingStatus,
      closedAt,
      coverageStatus,
      dailyGranularityAvailable: hasAnyActivity,
      recordEligibility,
      saleCount: saleIds.length,
      soldUnitCount: monthUnits.length,
      knownCostUnitCount,
      confirmedZeroCostUnitCount,
      unknownCostUnitCount,
      negativeProfitUnitCount,
      adjustmentCount: monthAdjustments.length,
      incompleteCostAdjustmentCount,
      chargeRecoveryCount: monthRecoveries.length,
      disposalCount: monthDisposals.length,
      knownCostDisposalCount,
      unknownCostDisposalCount,
      disposalLossCoverage: deriveDisposalLossCoverage(
        monthDisposals.length,
        knownCostDisposalCount,
        unknownCostDisposalCount,
      ),
      salesNetRevenueCents,
      adjustmentsRevenueImpactCents,
      netRevenue,
      salesKnownCostCents,
      adjustmentsReintegratedCostCents,
      disposalKnownLossCents,
      recognizedCost,
      salesKnownProfitCents,
      adjustmentsKnownProfitImpactCents,
      chargeRecoveriesTotalCents,
      realizedProfit,
      marginPercent,
      roiPercent,
      hasNegativeRealizedResult,
      recordedGeneralExpensesReferenceCents,
      resultAfterGeneralExpenses: {
        status: 'unavailable',
        value: null,
        reason: 'pending_d19_policy',
      },
      originRefs: {
        saleIds,
        saleLineIds: uniqueSorted(monthUnits.map((u) => u.saleLineId)),
        itemIds: uniqueSorted([
          ...monthUnits.map((u) => u.itemId),
          ...monthDisposals.map((d) => d.itemId),
        ]),
        acquisitionIds: uniqueSorted([
          ...monthUnits
            .map((u) => u.originAcquisitionId)
            .filter((id): id is string => id !== null),
          ...monthDisposals
            .map((d) => d.originAcquisitionId ?? null)
            .filter((id): id is string => id !== null),
        ]),
        adjustmentIds: uniqueSorted(monthAdjustments.map((a) => a.adjustmentId)),
        chargeRecoveryIds: uniqueSorted(monthRecoveries.map((r) => r.recoveryId)),
        disposalEventIds: uniqueSorted(monthDisposals.map((d) => d.eventId)),
        generalExpenseObligationIds: uniqueSorted(monthGeneralExpenses.map((e) => e.obligationId)),
      },
    }
  })

  const recordSummary = evaluateMonthlyProfitRecord(competenceSeries, 'operational', currencyCode)

  const cashSeries =
    query.includeCashSeries === false
      ? {
          status: 'available' as const,
          currencyCode,
          totalEntryCount: 0,
          totalInflowsCents: 0n,
          totalOutflowsCents: 0n,
          totalNetCashFlowCents: 0n,
          byMonth: [],
        }
      : buildMonthlyCashSeries({
          months,
          cashEntries: dataset.cashEntries ?? [],
          currencyCode,
          acquisitionId: query.acquisitionId ?? null,
        })

  const acquisitionRollups =
    query.includeAcquisitionRollups === false
      ? []
      : buildAcquisitionOriginRollups({
          unitOrigins: matchingUnits,
          adjustments: adjustmentsInScope,
          disposals: disposalsInScope,
          cashEntries: dataset.cashEntries ?? [],
          currencyCode,
        })

  return {
    contractVersion: BI01_CONTRACT_VERSION,
    companyId: dataset.companyId,
    businessDate: dataset.businessDate,
    timezone: dataset.timezone,
    currencyCode,
    source: 'operational',
    query,
    available: true,
    competenceSeries,
    recordSummary,
    cashSeries,
    acquisitionRollups,
    unitOrigins: query.includeUnitOrigins === false ? [] : matchingUnits,
    pendingPolicies: BI01_PENDING_POLICIES_SNAPSHOT,
  }
}

// =============================================================================
// Série mensal do histórico legado (MIG-02 · CA-29 / CA-43 / CA-45)
// =============================================================================

export function buildLegacyMonthlyAnalytics(
  dataset: LegacyAnalyticsDataset,
  query: MonthlyAnalyticsQuery,
): LegacyMonthlyAnalyticsReport {
  if (query.source !== 'legacy') {
    throw new RangeError(
      `buildLegacyMonthlyAnalytics exige query.source="legacy" (recebido "${query.source}").`,
    )
  }

  const validation = validateMonthlyAnalyticsQuery(query)
  if (!validation.ok) {
    throw new RangeError(validation.error)
  }
  const months = validation.months
  const monthSet = new Set<CompetenceMonthKey>(months.map((m) => m.competenceKey))
  const currencyCode = dataset.currencyCode ?? 'BRL'

  const seenOriginKeys = new Set<string>()
  const salesByMonth = new Map<CompetenceMonthKey, LegacyMonthlySaleRecord[]>()
  for (const sale of dataset.sales) {
    if (seenOriginKeys.has(sale.canonicalOriginKey)) {
      throw new RangeError(
        `Registro legado duplicado pela chave canônica de origem: "${sale.canonicalOriginKey}".`,
      )
    }
    seenOriginKeys.add(sale.canonicalOriginKey)

    const validatedDate = parseLegacyBusinessDate(sale.competence)
    if (validatedDate.precision === 'unknown') {
      continue
    }
    if (!Number.isInteger(sale.quantity) || sale.quantity < 1) {
      throw new RangeError(
        `Quantidade legada inválida em ${sale.legacyRecordId}: ${String(sale.quantity)}.`,
      )
    }
    const key = formatCompetenceMonthKey(
      validatedDate.competenceYear,
      validatedDate.competenceMonth,
    )
    if (!monthSet.has(key)) {
      continue
    }
    const list = salesByMonth.get(key) ?? []
    list.push({ ...sale, competence: validatedDate })
    salesByMonth.set(key, list)
  }

  const expensesByMonth = new Map<CompetenceMonthKey, LegacyMonthlyExpenseRecord[]>()
  const seenExpenseOriginKeys = new Set<string>()
  for (const expense of dataset.expenses ?? []) {
    if (seenExpenseOriginKeys.has(expense.canonicalOriginKey)) {
      throw new RangeError(
        `Despesa legada duplicada pela chave canônica: "${expense.canonicalOriginKey}".`,
      )
    }
    seenExpenseOriginKeys.add(expense.canonicalOriginKey)
    if (expense.cashImpactStatus !== 'not_paid_not_cash') {
      throw new RangeError(
        `Despesa legada ${expense.legacyExpenseId} não pode gerar efeito de caixa operacional.`,
      )
    }
    const validatedDate = parseLegacyBusinessDate(expense.competence)
    if (validatedDate.precision === 'unknown') {
      continue
    }
    const key = formatCompetenceMonthKey(
      validatedDate.competenceYear,
      validatedDate.competenceMonth,
    )
    if (!monthSet.has(key)) {
      continue
    }
    const list = expensesByMonth.get(key) ?? []
    list.push({ ...expense, competence: validatedDate })
    expensesByMonth.set(key, list)
  }

  const closingsByMonth = indexPeriodClosings(dataset.periodClosings, 'legacy')

  const competenceSeries: LegacyMonthlyCompetencePoint[] = months.map((month) => {
    const monthSales = salesByMonth.get(month.competenceKey) ?? []
    const monthExpenses = expensesByMonth.get(month.competenceKey) ?? []

    const precisions = new Set<LegacyDatePrecision>()
    let totalQuantitySold = 0
    let knownRevenueRecordCount = 0
    let unknownRevenueRecordCount = 0
    let knownCostRecordCount = 0
    let confirmedZeroCostRecordCount = 0
    let unknownCostRecordCount = 0
    let knownProfitRecordCount = 0
    let unknownProfitRecordCount = 0
    let negativeProfitRecordCount = 0

    let knownRevenueCents = 0n
    let knownCostCents = 0n
    let knownProfitCents = 0n

    for (const row of monthSales) {
      precisions.add(row.competence.precision)
      totalQuantitySold += row.quantity

      const resolvedRevenueBig =
        row.totalRevenueCents !== null
          ? BigInt(parseMoneyCents(row.totalRevenueCents))
          : row.unitSalePriceCents !== null
            ? BigInt(parseMoneyCents(row.unitSalePriceCents)) * BigInt(row.quantity)
            : null
      const resolvedCostBig =
        row.totalCostCents !== null
          ? BigInt(parseMoneyCents(row.totalCostCents))
          : row.unitCostCents !== null
            ? BigInt(parseMoneyCents(row.unitCostCents)) * BigInt(row.quantity)
            : null

      const revenueIsZeroUnconfirmed =
        resolvedRevenueBig === 0n && !row.unitSalePriceZeroConfirmed
      const effectiveRevenue =
        resolvedRevenueBig === null || revenueIsZeroUnconfirmed ? null : resolvedRevenueBig

      const costBasis = evaluateLegacyCostBasisState(resolvedCostBig, row.unitCostZeroConfirmed)

      if (effectiveRevenue !== null) {
        knownRevenueRecordCount += 1
        knownRevenueCents += effectiveRevenue
      } else {
        unknownRevenueRecordCount += 1
      }

      if (costBasis === 'unknown') {
        unknownCostRecordCount += 1
      } else {
        knownCostRecordCount += 1
        if (costBasis === 'confirmed_zero') {
          confirmedZeroCostRecordCount += 1
        }
        knownCostCents += resolvedCostBig!
      }

      if (effectiveRevenue !== null && costBasis !== 'unknown') {
        const rowProfit = effectiveRevenue - resolvedCostBig!
        knownProfitRecordCount += 1
        knownProfitCents += rowProfit
        if (rowProfit < 0n) {
          negativeProfitRecordCount += 1
        }
      } else {
        unknownProfitRecordCount += 1
      }
    }

    let legacyRecordedExpensesCents = 0n
    for (const exp of monthExpenses) {
      precisions.add(exp.competence.precision)
      legacyRecordedExpensesCents += BigInt(parseMoneyCents(exp.resolvedAmountCents))
    }

    const hasAnyActivity = monthSales.length > 0
    const hasIncompleteCost = unknownCostRecordCount > 0 || unknownRevenueRecordCount > 0

    const { closingStatus, closedAt, coverageStatus, recordEligibility } =
      resolveCoverageAndEligibility({
        explicitClosing: closingsByMonth.get(month.competenceKey),
        hasAnyActivity,
        hasIncompleteCost,
      })

    let revenue: MetricValue<AggregateMoneyCents>
    let recognizedCost: MetricValue<AggregateMoneyCents>
    let realizedProfit: MetricValue<AggregateMoneyCents>
    let marginPercent: MetricValue<number>
    let roiPercent: MetricValue<number>

    if (coverageStatus === 'no_data') {
      revenue = { status: 'unavailable', value: null, reason: 'no_data' }
      recognizedCost = { status: 'unavailable', value: null, reason: 'no_data' }
      realizedProfit = { status: 'unavailable', value: null, reason: 'no_data' }
      marginPercent = { status: 'unavailable', value: null, reason: 'no_data' }
      roiPercent = { status: 'unavailable', value: null, reason: 'no_data' }
    } else if (coverageStatus === 'zero_activity_confirmed') {
      revenue = { status: 'available', value: 0n }
      recognizedCost = { status: 'available', value: 0n }
      realizedProfit = { status: 'available', value: 0n }
      marginPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      roiPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
    } else if (!hasAnyActivity) {
      revenue = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      recognizedCost = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      realizedProfit = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      marginPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
      roiPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
    } else {
      revenue =
        unknownRevenueRecordCount === 0
          ? { status: 'available', value: knownRevenueCents }
          : knownRevenueRecordCount > 0
            ? {
                status: 'partial',
                knownValue: knownRevenueCents,
                knownRecordCount: knownRevenueRecordCount,
                unavailableRecordCount: unknownRevenueRecordCount,
                reason: 'incomplete_cost_coverage',
              }
            : { status: 'unavailable', value: null, reason: 'no_data' }

      recognizedCost =
        unknownCostRecordCount === 0
          ? { status: 'available', value: knownCostCents }
          : knownCostRecordCount > 0
            ? {
                status: 'partial',
                knownValue: knownCostCents,
                knownRecordCount: knownCostRecordCount,
                unavailableRecordCount: unknownCostRecordCount,
                reason: 'incomplete_cost_coverage',
              }
            : { status: 'unavailable', value: null, reason: 'cost_unknown' }

      if (unknownProfitRecordCount === 0) {
        realizedProfit = { status: 'available', value: knownProfitCents }
        const m = computeAggregateRatioPercent(knownProfitCents, knownRevenueCents)
        marginPercent =
          m === null
            ? { status: 'unavailable', value: null, reason: 'non_positive_revenue_denominator' }
            : { status: 'available', value: m }
        const r = computeAggregateRatioPercent(knownProfitCents, knownCostCents)
        roiPercent =
          r === null
            ? {
                status: 'unavailable',
                value: null,
                reason:
                  knownCostCents === 0n && confirmedZeroCostRecordCount > 0
                    ? 'zero_confirmed_cost_denominator'
                    : 'non_positive_cost_denominator',
              }
            : { status: 'available', value: r }
      } else if (knownProfitRecordCount > 0) {
        realizedProfit = {
          status: 'partial',
          knownValue: knownProfitCents,
          knownRecordCount: knownProfitRecordCount,
          unavailableRecordCount: unknownProfitRecordCount,
          reason: 'incomplete_cost_coverage',
        }
        marginPercent = { status: 'unavailable', value: null, reason: 'incomplete_cost_coverage' }
        roiPercent = { status: 'unavailable', value: null, reason: 'incomplete_cost_coverage' }
      } else {
        realizedProfit = { status: 'unavailable', value: null, reason: 'cost_unknown' }
        marginPercent = { status: 'unavailable', value: null, reason: 'cost_unknown' }
        roiPercent = { status: 'unavailable', value: null, reason: 'cost_unknown' }
      }
    }

    const datePrecisionsPresent = [...precisions].sort() as readonly LegacyDatePrecision[]
    const dailyGranularityAvailable =
      monthSales.length > 0 &&
      datePrecisionsPresent.length === 1 &&
      datePrecisionsPresent[0] === 'exact_date'

    const hasNegativeRealizedResult =
      (realizedProfit.status === 'available' && realizedProfit.value < 0n) ||
      (realizedProfit.status === 'partial' && realizedProfit.knownValue < 0n)

    return {
      competenceKey: month.competenceKey,
      competenceYear: month.competenceYear,
      competenceMonth: month.competenceMonth,
      source: 'legacy',
      currencyCode,
      closingStatus,
      closedAt,
      coverageStatus,
      datePrecisionsPresent,
      dailyGranularityAvailable,
      recordEligibility,
      legacySaleRecordCount: monthSales.length,
      totalQuantitySold,
      knownCostRecordCount,
      confirmedZeroCostRecordCount,
      unknownCostRecordCount,
      negativeProfitRecordCount,
      revenue,
      recognizedCost,
      realizedProfit,
      marginPercent,
      roiPercent,
      hasNegativeRealizedResult,
      legacyRecordedExpensesCount: monthExpenses.length,
      legacyRecordedExpensesCents,
      resultAfterGeneralExpenses: {
        status: 'unavailable',
        value: null,
        reason: 'pending_d19_policy',
      },
      originRefs: {
        legacySaleRecordIds: uniqueSorted(monthSales.map((s) => s.legacyRecordId)),
        legacyExpenseRecordIds: uniqueSorted(monthExpenses.map((e) => e.legacyExpenseId)),
        batchIds: uniqueSorted([
          ...monthSales.map((s) => s.batchId),
          ...monthExpenses.map((e) => e.batchId),
        ]),
        canonicalOriginKeys: uniqueSorted([
          ...monthSales.map((s) => s.canonicalOriginKey),
          ...monthExpenses.map((e) => e.canonicalOriginKey),
        ]),
      },
    }
  })

  const recordSummary = evaluateMonthlyProfitRecord(competenceSeries, 'legacy', currencyCode)

  return {
    contractVersion: BI01_CONTRACT_VERSION,
    companyId: dataset.companyId,
    businessDate: dataset.businessDate,
    timezone: dataset.timezone,
    currencyCode,
    source: 'legacy',
    query,
    available: true,
    competenceSeries,
    recordSummary,
    cashSeries: {
      status: 'not_applicable_legacy_no_cash',
      reason: 'legacy_history_does_not_create_cash_entries',
      byMonth: [],
    },
    pendingPolicies: BI01_PENDING_POLICIES_SNAPSHOT,
  }
}

// =============================================================================
// Visão conciliada indisponível até evidência da MIG-03 (CA-43)
// =============================================================================

function normalizeProductText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Avalia a solicitação de visão `'reconciled'` neste checkpoint da BI-01:
 * sempre retorna estado tipado indisponível (`unavailable_pending_mig03`) sem somar nem
 * mesclar operacional + legado, expondo apenas diagnósticos de sobreposição (CA-43).
 */
export function buildReconciledAnalyticsUnavailable(params: {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly currencyCode?: CurrencyCode
  readonly query: MonthlyAnalyticsQuery
  readonly operationalSaleUnits?: readonly OperationalSaleUnitRecord[]
  readonly legacySales?: readonly LegacyMonthlySaleRecord[]
}): ReconciledMonthlyAnalyticsUnavailable {
  if (params.query.source !== 'reconciled') {
    throw new RangeError(
      `buildReconciledAnalyticsUnavailable exige query.source="reconciled" (recebido "${params.query.source}").`,
    )
  }

  const validation = validateMonthlyAnalyticsQuery(params.query)
  if (!validation.ok) {
    throw new RangeError(validation.error)
  }
  const monthSet = new Set<CompetenceMonthKey>(validation.months.map((m) => m.competenceKey))

  const opMonthKeys = new Set<CompetenceMonthKey>()
  const opByMonth = new Map<CompetenceMonthKey, OperationalSaleUnitRecord[]>()
  for (const unit of params.operationalSaleUnits ?? []) {
    const key = assertDateMatchesCompetence(
      unit.deliveryDate,
      unit.competenceYear,
      unit.competenceMonth,
      `Unidade operacional ${unit.saleLineId}`,
    )
    if (!monthSet.has(key)) {
      continue
    }
    opMonthKeys.add(key)
    const list = opByMonth.get(key) ?? []
    list.push(unit)
    opByMonth.set(key, list)
  }

  const legMonthKeys = new Set<CompetenceMonthKey>()
  const legByMonth = new Map<CompetenceMonthKey, LegacyMonthlySaleRecord[]>()
  for (const row of params.legacySales ?? []) {
    const parsedDate = parseLegacyBusinessDate(row.competence)
    if (parsedDate.precision === 'unknown') {
      continue
    }
    const key = formatCompetenceMonthKey(parsedDate.competenceYear, parsedDate.competenceMonth)
    if (!monthSet.has(key)) {
      continue
    }
    legMonthKeys.add(key)
    const list = legByMonth.get(key) ?? []
    list.push({ ...row, competence: parsedDate })
    legByMonth.set(key, list)
  }

  const operationalMonthKeysPresent = [...opMonthKeys].sort(compareCompetenceMonthKeys)
  const legacyMonthKeysPresent = [...legMonthKeys].sort(compareCompetenceMonthKeys)
  const overlappingCompetenceKeys = operationalMonthKeysPresent.filter((key) =>
    legMonthKeys.has(key),
  )

  const potentialOverlapDiagnostics: CrossSourceOverlapDiagnostic[] = []
  for (const key of overlappingCompetenceKeys) {
    const opUnits = opByMonth.get(key) ?? []
    const legRows = legByMonth.get(key) ?? []
    for (const opUnit of opUnits) {
      const opNorm = normalizeProductText(opUnit.title)
      for (const legRow of legRows) {
        const legNorm = normalizeProductText(legRow.normalizedProductName || legRow.productName)
        const similarTitle =
          opNorm.length > 0 &&
          legNorm.length > 0 &&
          (opNorm === legNorm || opNorm.includes(legNorm) || legNorm.includes(opNorm))
        const legRevenueBig =
          legRow.totalRevenueCents !== null
            ? BigInt(parseMoneyCents(legRow.totalRevenueCents))
            : legRow.unitSalePriceCents !== null
              ? BigInt(parseMoneyCents(legRow.unitSalePriceCents)) * BigInt(legRow.quantity)
              : null
        const equalRevenue =
          legRevenueBig !== null &&
          (legRevenueBig === BigInt(opUnit.chargedAmountCents) ||
            legRevenueBig === BigInt(opUnit.grossAmountCents))

        if (similarTitle || equalRevenue) {
          const matchReasons: ('same_competence_month' | 'similar_title' | 'equal_revenue')[] = [
            'same_competence_month',
          ]
          if (similarTitle) matchReasons.push('similar_title')
          if (equalRevenue) matchReasons.push('equal_revenue')

          potentialOverlapDiagnostics.push({
            competenceKey: key,
            operationalSaleId: opUnit.saleId,
            operationalSaleLineId: opUnit.saleLineId,
            operationalItemTitle: opUnit.title,
            operationalChargedAmountCents: opUnit.chargedAmountCents,
            legacyRecordId: legRow.legacyRecordId,
            legacyProductName: legRow.productName,
            legacyTotalRevenueCents: legRevenueBig,
            legacyDatePrecision: legRow.competence.precision,
            matchReasons,
            resolutionState: 'unresolved_pending_mig03',
          })
        }
      }
    }
  }

  potentialOverlapDiagnostics.sort((a, b) => {
    const byMonth = compareCompetenceMonthKeys(a.competenceKey, b.competenceKey)
    if (byMonth !== 0) return byMonth
    const byOp = a.operationalSaleLineId.localeCompare(b.operationalSaleLineId)
    return byOp !== 0 ? byOp : a.legacyRecordId.localeCompare(b.legacyRecordId)
  })

  return {
    contractVersion: BI01_CONTRACT_VERSION,
    companyId: params.companyId,
    businessDate: params.businessDate,
    timezone: params.timezone,
    currencyCode: params.currencyCode ?? 'BRL',
    source: 'reconciled',
    query: params.query,
    available: false,
    status: 'unavailable_pending_mig03',
    reasonCode: 'mig03_cutover_and_overlap_evidence_required',
    requiredMigrationMilestone: 'MIG-03',
    pendingDecisionIds: ['D-11', 'D-18'],
    message:
      'A visão consolidada conciliada permanece indisponível até a entrega da data de corte e da resolução verificada de sobreposição pela MIG-03. Consulte "Operações do aplicativo" e "Histórico legado" separadamente.',
    series: null,
    recordSummary: null,
    cashSeries: null,
    operationalMonthKeysPresent,
    legacyMonthKeysPresent,
    overlappingCompetenceKeys,
    potentialOverlapDiagnostics,
    pendingPolicies: BI01_PENDING_POLICIES_SNAPSHOT,
  }
}

// =============================================================================
// Comparação entre frações de mês com guarda de granularidade diária (CA-37/43)
// =============================================================================

export interface DailyComparableProfitFact {
  readonly competence: LegacyBusinessDate
  readonly profitCents: SignedMoneyCents | null
}

/**
 * Compara o lucro realizado dos dias `1..cutoffDay` entre dois meses.
 * Rejeita explicitamente qualquer mês que contenha registros com precisão `'month_only'` ou
 * `'unknown'` (CA-43 / RF-11 §3.11.4), nunca inventando datas diárias a partir de planilha mensal.
 */
export function comparePartialMonthFractions(params: {
  readonly baselineMonth: CompetenceMonthKey
  readonly targetMonth: CompetenceMonthKey
  readonly cutoffDay: number
  readonly facts: readonly DailyComparableProfitFact[]
}): PartialMonthFractionComparisonResult {
  const baseline = parseCompetenceMonthKey(params.baselineMonth)
  const target = parseCompetenceMonthKey(params.targetMonth)

  if (!Number.isInteger(params.cutoffDay) || params.cutoffDay < 1 || params.cutoffDay > 31) {
    return {
      status: 'unavailable',
      cutoffDay: params.cutoffDay,
      baselineMonth: baseline.competenceKey,
      targetMonth: target.competenceKey,
      reason: 'invalid_cutoff_day',
      message: 'Informe um dia de corte inteiro entre 1 e 31 para comparação parcial.',
      ineligibleMonthKeys: [],
    }
  }

  const ineligibleMonths = new Set<CompetenceMonthKey>()
  const baselineFacts: { readonly day: number; readonly profitCents: SignedMoneyCents | null }[] = []
  const targetFacts: { readonly day: number; readonly profitCents: SignedMoneyCents | null }[] = []

  for (const fact of params.facts) {
    const parsedDate = parseLegacyBusinessDate(fact.competence)
    if (parsedDate.precision === 'unknown') {
      continue
    }
    const key = formatCompetenceMonthKey(parsedDate.competenceYear, parsedDate.competenceMonth)
    if (key !== baseline.competenceKey && key !== target.competenceKey) {
      continue
    }
    if (parsedDate.precision !== 'exact_date') {
      ineligibleMonths.add(key)
      continue
    }
    const day = extractDayOfMonth(parsedDate.businessDate)
    if (day > params.cutoffDay) {
      continue
    }
    if (key === baseline.competenceKey) {
      baselineFacts.push({ day, profitCents: fact.profitCents })
    }
    if (key === target.competenceKey) {
      targetFacts.push({ day, profitCents: fact.profitCents })
    }
  }

  if (ineligibleMonths.size > 0) {
    const sortedIneligible = [...ineligibleMonths].sort(compareCompetenceMonthKeys)
    return {
      status: 'unavailable',
      cutoffDay: params.cutoffDay,
      baselineMonth: baseline.competenceKey,
      targetMonth: target.competenceKey,
      reason: 'daily_granularity_unavailable',
      message:
        'Comparação parcial indisponível: um ou mais meses possuem registros apenas mensais (sem data diária exata).',
      ineligibleMonthKeys: sortedIneligible,
    }
  }

  if (baselineFacts.length === 0 && targetFacts.length === 0) {
    return {
      status: 'unavailable',
      cutoffDay: params.cutoffDay,
      baselineMonth: baseline.competenceKey,
      targetMonth: target.competenceKey,
      reason: 'no_data',
      message: 'Sem registros com data exata até o dia de corte nos meses selecionados.',
      ineligibleMonthKeys: [],
    }
  }

  const aggregateSlice = (
    items: readonly { readonly profitCents: SignedMoneyCents | null }[],
  ): MetricValue<AggregateMoneyCents> => {
    if (items.length === 0) {
      return { status: 'unavailable', value: null, reason: 'no_data' }
    }
    let knownSum = 0n
    let knownCount = 0
    let unknownCount = 0
    for (const item of items) {
      if (item.profitCents === null) {
        unknownCount += 1
      } else {
        knownCount += 1
        knownSum += BigInt(parseMoneyCents(item.profitCents, { allowNegative: true }))
      }
    }
    if (unknownCount === 0) {
      return { status: 'available', value: knownSum }
    }
    if (knownCount > 0) {
      return {
        status: 'partial',
        knownValue: knownSum,
        knownRecordCount: knownCount,
        unavailableRecordCount: unknownCount,
        reason: 'incomplete_cost_coverage',
      }
    }
    return { status: 'unavailable', value: null, reason: 'cost_unknown' }
  }

  const baselineProfit = aggregateSlice(baselineFacts)
  const targetProfit = aggregateSlice(targetFacts)
  const deltaCents =
    baselineProfit.status === 'available' && targetProfit.status === 'available'
      ? targetProfit.value - baselineProfit.value
      : null

  return {
    status: 'available',
    cutoffDay: params.cutoffDay,
    baselineMonth: baseline.competenceKey,
    targetMonth: target.competenceKey,
    baselineProfit,
    targetProfit,
    deltaCents,
    baselineRecordCount: baselineFacts.length,
    targetRecordCount: targetFacts.length,
  }
}
