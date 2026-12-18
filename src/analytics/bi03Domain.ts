import { buildLotProfit } from './lotProfit'
import { parseMoneyCents, type AggregateMoneyCents } from '../domain/contracts'
import type { ItemOperationalStatus } from '../domain/contracts'
import { compareCodepoint, computeBi02DaysBetween, parseBi02IsoDay } from './bi02Domain'
import {
  buildAcquisitionOriginRollups,
  buildUnitOriginDetail,
  compareCompetenceMonthKeys,
  computeAggregateRatioPercent,
  formatCompetenceMonthKey,
  parseCompetenceMonthKey,
} from './domain'
import {
  BI03_CONTRACT_VERSION,
  type Bi03AcquisitionRecord,
  type Bi03CashPart,
  type Bi03CashRole,
  type Bi03ChainView,
  type Bi03ClassifiedCashEntry,
  type Bi03ConsiderationAssessment,
  type Bi03CoverageTransition,
  type Bi03Dataset,
  type Bi03ExchangeRecord,
  type Bi03ExclusionReason,
  type Bi03GapReason,
  type Bi03ItemRecord,
  type Bi03Lifecycle,
  type Bi03LotPerformance,
  type Bi03Metric,
  type Bi03PendingItem,
  type Bi03PendingPolicy,
  type Bi03PerformanceReport,
  type Bi03ProjectionView,
  type Bi03Query,
  type Bi03Ranking,
  type Bi03RankingEntry,
  type Bi03RankingExclusion,
  type Bi03RankingMetric,
  type Bi03RankingValue,
  type Bi03RealizedView,
  type Bi03ScopeSnapshot,
  type Bi03RecoveryView,
  type Bi03PaidCoverageTransition,
  type Bi03PaidPrincipalRecovery,
  type Bi03ReservationRecord,
  type Bi03ReservationStatus,
  type Bi03TimelinePoint,
} from './bi03Types'
import type {
  AcquisitionOriginRollup,
  CompetenceMonthKey,
  MetricValue,
  OperationalCashEntryRecord,
  OperationalDisposalRecord,
} from './types'

export const BI03_PENDING_POLICIES: readonly Bi03PendingPolicy[] = [
  {
    decisionId: 'D-05',
    summary:
      'Frete de entrada e demais despesas ficam fora do principal e da recuperação até a classificação ser aprovada; o frete pago aparece à parte.',
  },
  {
    decisionId: 'D-07',
    summary:
      'A divisão do custo e da volta entre unidades recebidas em troca múltipla chega como fato (custo carregado por unidade); a BI-03 não a recalcula.',
  },
  {
    decisionId: 'D-22',
    summary:
      'Recuperação do desembolso: primeira data em que a recuperação líquida atribuível cobre o principal efetivamente pago até aquela data. A cobertura do contratado é uma referência separada e é a base do ranking de prazo. Sinais devolvíveis ficam fora; o sinal convertido ou retido entra a partir da data comprovada da liberação. Perdas posteriores são registradas.',
  },
]

const EXITED_STATUSES: ReadonlySet<ItemOperationalStatus> = new Set<ItemOperationalStatus>([
  'sold',
  'traded',
  'discarded',
  'own_use',
])

const ZERO = 0n

function cents(value: number, label: string): bigint {
  try {
    return BigInt(parseMoneyCents(value, { allowNegative: false }))
  } catch (error) {
    throw new RangeError(`${label}: ${error instanceof Error ? error.message : 'valor monetário inválido'}`, { cause: error })
  }
}

function day(raw: string, label: string): string {
  parseBi02IsoDay(raw, label)
  return raw
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareCodepoint)
}

function metricAvailable<T>(value: T): Bi03Metric<T> {
  return { status: 'available', value }
}

function metricUnavailable<T>(reason: Bi03GapReason): Bi03Metric<T> {
  return { status: 'unavailable', value: null, reason }
}

/** Sem lacuna o valor é completo; com lacuna é apenas o conhecido. */
function metricQualified<T>(value: T, reason: Bi03GapReason | null): Bi03Metric<T> {
  return reason === null ? metricAvailable(value) : { status: 'partial', knownValue: value, reason }
}

// =============================================================================
// Contraprestação (nunca presumir valor de itens)
// =============================================================================

export function assessBi03Consideration(acquisition: Bi03AcquisitionRecord): Bi03ConsiderationAssessment {
  const consideration = acquisition.consideration ?? { kind: 'cash' as const, items: [] }
  let itemValue = ZERO
  let unattributed = 0
  for (const item of consideration.items) {
    if (item.attributedValueCents === null || item.valueSource === null) {
      unattributed += 1
    } else {
      itemValue += cents(item.attributedValueCents, `Item de contraprestação "${item.description}"`)
    }
  }
  const needsItems = consideration.kind !== 'cash'
  const insufficient = needsItems && (consideration.items.length === 0 || unattributed > 0)
  return {
    kind: consideration.kind,
    status: insufficient ? 'insufficient' : 'sufficient',
    itemValueCents: itemValue,
    unattributedItemCount: unattributed,
  }
}

export function resolveContractedComparable(
  acquisition: Bi03AcquisitionRecord,
  assessment: Bi03ConsiderationAssessment,
): Bi03Metric<AggregateMoneyCents> {
  if (assessment.status === 'insufficient') return metricUnavailable('consideration_value_not_attributed')
  let cash: bigint
  if (acquisition.contractedAmountCents === null) {
    if (assessment.kind !== 'items') return metricUnavailable('contracted_amount_missing')
    cash = ZERO
  } else {
    cash = cents(acquisition.contractedAmountCents, 'Valor contratado')
  }
  return metricAvailable(cash + assessment.itemValueCents)
}

// =============================================================================
// Linhagem do lote
// =============================================================================

export function buildBi03ChainView(params: {
  readonly acquisitionId: string
  readonly items: readonly Bi03ItemRecord[]
  readonly exchanges: readonly Bi03ExchangeRecord[]
}): Bi03ChainView {
  const lotItems = new Map<string, Bi03ItemRecord>()
  for (const item of params.items) {
    if (item.originAcquisitionId === params.acquisitionId) lotItems.set(item.itemId, item)
  }
  const lotExchanges = params.exchanges
    .filter((exchange) => exchange.originAcquisitionId === params.acquisitionId)
    .sort((a, b) => a.exchangeDate.localeCompare(b.exchangeDate) || compareCodepoint(a.exchangeId, b.exchangeId))

  const depth = new Map<string, number>()
  const receivedByExchange = new Set<string>()
  for (const exchange of lotExchanges) {
    for (const id of exchange.receivedItemIds) receivedByExchange.add(id)
  }
  for (const id of lotItems.keys()) {
    if (!receivedByExchange.has(id) && lotItems.get(id)!.originExchangeId === null) depth.set(id, 0)
  }
  for (const exchange of lotExchanges) {
    for (const id of exchange.deliveredItemIds) {
      if (!depth.has(id)) depth.set(id, 0)
    }
  }
  let changed = true
  while (changed) {
    changed = false
    for (const exchange of lotExchanges) {
      const delivered = exchange.deliveredItemIds.map((id) => depth.get(id))
      if (delivered.some((value) => value === undefined)) continue
      const next = Math.max(...(delivered as number[])) + 1
      for (const id of exchange.receivedItemIds) {
        if ((depth.get(id) ?? -1) < next) {
          depth.set(id, next)
          changed = true
        }
      }
    }
  }
  const allIds = new Set<string>([...lotItems.keys(), ...depth.keys()])
  const rootItemIds = sortedUnique([...allIds].filter((id) => (depth.get(id) ?? 0) === 0 && !receivedByExchange.has(id)))
  const descendantItemIds = sortedUnique([...allIds].filter((id) => !rootItemIds.includes(id)))
  return {
    rootItemIds,
    descendantItemIds,
    exchangeIds: sortedUnique(lotExchanges.map((exchange) => exchange.exchangeId)),
    depthByItemId: Object.fromEntries(
      [...allIds].sort(compareCodepoint).map((id) => [id, depth.get(id) ?? 1]),
    ),
    itemCount: allIds.size,
  }
}

// =============================================================================
// Caixa: classificação única, exclusiva e deduplicada por lançamento
// =============================================================================

interface LotSet {
  readonly lots: Set<string>
  readonly unknownOrigin: boolean
  readonly found: boolean
}

const EXPECTED_DIRECTION: Record<string, 'inflow' | 'outflow'> = {
  acquisition_supplier: 'outflow',
  acquisition_freight: 'outflow',
  direct_item_cost: 'outflow',
  general_expense: 'outflow',
  general_expense_reversal: 'inflow',
  reservation_receipt: 'inflow',
  reservation_refund: 'outflow',
  sale_receipt: 'inflow',
  sale_fee_settlement: 'outflow',
  sale_freight_settlement: 'outflow',
  sale_refund: 'outflow',
  sale_charge_recovery: 'inflow',
  exchange_boot_receipt: 'inflow',
  opening_receipt: 'inflow',
  opening_payment: 'outflow',
  opening_receipt_reversal: 'outflow',
  opening_payment_reversal: 'inflow',
  owner_contribution: 'inflow',
  owner_withdrawal: 'outflow',
  owner_contribution_reversal: 'outflow',
  owner_withdrawal_reversal: 'inflow',
}

function cashFingerprint(entry: OperationalCashEntryRecord): string {
  return JSON.stringify([
    entry.effectiveDate,
    entry.direction,
    entry.origin,
    entry.amountCents,
    entry.originAcquisitionId ?? null,
    entry.originItemId ?? null,
    entry.originSaleId ?? null,
    entry.originReservationId ?? null,
    entry.originExchangeId ?? null,
    entry.obligationId ?? null,
  ])
}

export interface Bi03CashClassification {
  readonly entries: readonly Bi03ClassifiedCashEntry[]
  readonly duplicateRows: number
  readonly conflictingCashEntryIds: readonly string[]
  readonly futureDatedCashEntryIds: readonly string[]
}

export function classifyBi03CashEntries(dataset: Bi03Dataset, asOfDate: string): Bi03CashClassification {
  const saleLots = new Map<string, { lots: Set<string>; unknownOrigin: boolean }>()
  for (const unit of dataset.operational.saleUnits) {
    const slot = saleLots.get(unit.saleId) ?? { lots: new Set<string>(), unknownOrigin: false }
    if (unit.originAcquisitionId === null) slot.unknownOrigin = true
    else slot.lots.add(unit.originAcquisitionId)
    saleLots.set(unit.saleId, slot)
  }
  const itemLot = new Map<string, string | null>()
  for (const item of dataset.items) itemLot.set(item.itemId, item.originAcquisitionId)
  for (const unit of dataset.operational.saleUnits) {
    if (!itemLot.has(unit.itemId)) itemLot.set(unit.itemId, unit.originAcquisitionId)
  }
  const reservations = new Map<string, Bi03ReservationRecord>()
  for (const reservation of dataset.reservations ?? []) reservations.set(reservation.reservationId, reservation)
  const exchanges = new Map<string, Bi03ExchangeRecord>()
  for (const exchange of dataset.exchanges ?? []) exchanges.set(exchange.exchangeId, exchange)
  const obligationLot = new Map<string, string | null>()
  for (const obligation of dataset.obligations) obligationLot.set(obligation.obligationId, obligation.originAcquisitionId)
  const proven = new Map(
    (dataset.provenCashAttributions ?? []).map((attribution) => [attribution.cashEntryId, attribution]),
  )
  const knownAcquisitions = new Set(dataset.acquisitions.map((acquisition) => acquisition.acquisitionId))

  // 1) Deduplicação por identificador persistido; conteúdo divergente é ignorado e reportado.
  const byId = new Map<string, OperationalCashEntryRecord>()
  const conflicting = new Set<string>()
  let duplicateRows = 0
  for (const entry of dataset.operational.cashEntries ?? []) {
    const existing = byId.get(entry.cashEntryId)
    if (existing === undefined) {
      byId.set(entry.cashEntryId, entry)
    } else if (cashFingerprint(existing) === cashFingerprint(entry)) {
      duplicateRows += 1
    } else {
      conflicting.add(entry.cashEntryId)
    }
  }

  const classified: Bi03ClassifiedCashEntry[] = []
  const future: string[] = []

  const base = (
    entry: OperationalCashEntryRecord,
    amount: bigint,
  ): Pick<
    Bi03ClassifiedCashEntry,
    'cashEntryId' | 'effectiveDate' | 'direction' | 'origin' | 'amountCents'
  > => ({
    cashEntryId: entry.cashEntryId,
    effectiveDate: entry.effectiveDate,
    direction: entry.direction,
    origin: entry.origin,
    amountCents: amount,
  })

  for (const entry of [...byId.values()].sort((a, b) => compareCodepoint(a.cashEntryId, b.cashEntryId))) {
    const amount = cents(entry.amountCents, `Lançamento ${entry.cashEntryId}`)
    day(entry.effectiveDate, `Lançamento ${entry.cashEntryId}`)
    const fields = base(entry, amount)
    const excluded = (reason: Bi03GapReason, role: Bi03CashRole = 'not_lot_related'): void => {
      classified.push({
        ...fields,
        role,
        status: 'excluded',
        attribution: null,
        parts: [],
        candidateAcquisitionIds: [],
        reason,
        sourceId: null,
        reservationStatus: null,
        releaseDate: null,
      })
    }

    if (conflicting.has(entry.cashEntryId)) {
      excluded('conflicting_duplicate_cash_entry')
      continue
    }
    if (entry.effectiveDate > asOfDate) {
      future.push(entry.cashEntryId)
      excluded('future_dated_event')
      continue
    }
    const expectedDirection = EXPECTED_DIRECTION[entry.origin]
    if (expectedDirection === undefined || expectedDirection !== entry.direction) {
      excluded('unexpected_cash_direction')
      continue
    }
    if (entry.origin === 'general_expense' || entry.origin === 'general_expense_reversal') {
      excluded('general_expense_not_attributable')
      continue
    }

    let role: Bi03CashRole
    let sourceId: string | null = null
    let reservationStatus: Bi03ReservationStatus | null = null
    let releaseDate: string | null = null
    let lotSet: LotSet

    const single = (lot: string | null): LotSet =>
      lot === null
        ? { lots: new Set(), unknownOrigin: true, found: true }
        : { lots: new Set([lot]), unknownOrigin: false, found: true }

    switch (entry.origin) {
      case 'owner_withdrawal':
      case 'owner_contribution':
      case 'owner_withdrawal_reversal':
      case 'owner_contribution_reversal':
        excluded('owner_transfer_not_attributable')
        continue
      case 'opening_receipt':
      case 'opening_payment':
      case 'opening_receipt_reversal':
      case 'opening_payment_reversal':
        // O fato é anterior ao app. Não há lote operacional a recuperar.
        excluded('opening_balance_not_attributable')
        continue
      case 'acquisition_supplier':
      case 'acquisition_freight': {
        role = entry.origin === 'acquisition_supplier' ? 'principal_payment' : 'entry_cost'
        lotSet = single(
          entry.originAcquisitionId ?? (entry.obligationId ? (obligationLot.get(entry.obligationId) ?? null) : null),
        )
        break
      }
      case 'direct_item_cost': {
        role = 'attributable_expense'
        lotSet = single(
          entry.originAcquisitionId ?? (entry.originItemId ? (itemLot.get(entry.originItemId) ?? null) : null),
        )
        break
      }
      case 'sale_receipt':
      case 'sale_charge_recovery':
      case 'sale_refund':
      case 'sale_fee_settlement':
      case 'sale_freight_settlement': {
        role =
          entry.origin === 'sale_receipt' || entry.origin === 'sale_charge_recovery'
            ? 'recovery_inflow'
            : entry.origin === 'sale_refund'
              ? 'recovery_outflow'
              : 'attributable_expense'
        sourceId = entry.originSaleId ?? null
        const sale = sourceId === null ? undefined : saleLots.get(sourceId)
        lotSet = sale
          ? { lots: sale.lots, unknownOrigin: sale.unknownOrigin, found: true }
          : { lots: new Set(), unknownOrigin: false, found: false }
        break
      }
      case 'exchange_boot_receipt': {
        role = 'recovery_inflow'
        sourceId = entry.originExchangeId ?? null
        const exchange = sourceId === null ? undefined : exchanges.get(sourceId)
        if (!exchange) {
          lotSet = { lots: new Set(), unknownOrigin: false, found: false }
        } else {
          lotSet = single(exchange.originAcquisitionId)
        }
        break
      }
      case 'reservation_receipt':
      case 'reservation_refund': {
        sourceId = entry.originReservationId ?? null
        const reservation = sourceId === null ? undefined : reservations.get(sourceId)
        reservationStatus = reservation?.status ?? null
        const isReceipt = entry.origin === 'reservation_receipt'
        if (reservation?.status === 'converted' || reservation?.retentionConfirmed === true) {
          role = isReceipt ? 'recovery_inflow' : 'recovery_outflow'
          const release = reservation.releaseDate ?? null
          if (release !== null) {
            day(release, `Reserva ${reservation.reservationId}`)
            // Liberação posterior à referência não prova nada sobre o saldo naquela data.
            if (release <= asOfDate) releaseDate = release
          }
        } else {
          role = isReceipt ? 'returnable_signal_in' : 'returnable_signal_out'
        }
        if (!reservation) {
          lotSet = { lots: new Set(), unknownOrigin: false, found: false }
        } else {
          const lots = new Set<string>()
          let unknown = false
          for (const itemId of reservation.itemIds) {
            const lot = itemLot.get(itemId)
            if (lot === undefined || lot === null) unknown = true
            else lots.add(lot)
          }
          lotSet = { lots, unknownOrigin: unknown || reservation.itemIds.length === 0, found: true }
        }
        break
      }
      default: {
        excluded('cash_entry_without_origin_link')
        continue
      }
    }

    const unattributed = (reason: Bi03GapReason): void => {
      classified.push({
        ...fields,
        role,
        status: 'unattributed',
        attribution: null,
        parts: [],
        candidateAcquisitionIds: sortedUnique(lotSet.lots),
        reason,
        sourceId,
        reservationStatus,
        releaseDate,
      })
    }
    const attributed = (attribution: 'exclusive' | 'proven_split', parts: readonly Bi03CashPart[]): void => {
      classified.push({
        ...fields,
        role,
        status: 'attributed',
        attribution,
        parts,
        candidateAcquisitionIds: parts.map((part) => part.acquisitionId),
        reason: null,
        sourceId,
        reservationStatus,
        releaseDate,
      })
    }

    if (!lotSet.found) {
      unattributed(
        entry.origin === 'exchange_boot_receipt' && sourceId !== null
          ? 'exchange_origin_not_proven'
          : 'cash_origin_not_in_dataset',
      )
      continue
    }
    if (lotSet.lots.size === 1 && !lotSet.unknownOrigin) {
      attributed('exclusive', [{ acquisitionId: [...lotSet.lots][0]!, amountCents: amount }])
      continue
    }
    if (lotSet.lots.size === 0 && lotSet.unknownOrigin) {
      unattributed(
        entry.origin === 'exchange_boot_receipt'
          ? 'exchange_origin_not_proven'
          : 'cash_entry_without_origin_link',
      )
      continue
    }
    const provenAttribution = proven.get(entry.cashEntryId)
    if (provenAttribution) {
      const parts = provenAttribution.parts.map((part) => ({
        acquisitionId: part.acquisitionId,
        amountCents: cents(part.amountCents, `Divisão do lançamento ${entry.cashEntryId}`),
      }))
      const total = parts.reduce((sum, part) => sum + part.amountCents, ZERO)
      const distinct = new Set(parts.map((part) => part.acquisitionId)).size === parts.length
      const known = parts.every((part) => knownAcquisitions.has(part.acquisitionId))
      if (total === amount && distinct && known && parts.length > 0) {
        attributed('proven_split', parts)
      } else {
        unattributed('proven_attribution_does_not_match_entry')
      }
      continue
    }
    unattributed('shared_cash_without_proven_attribution')
  }

  return {
    entries: classified,
    duplicateRows,
    conflictingCashEntryIds: sortedUnique(conflicting),
    futureDatedCashEntryIds: sortedUnique(future),
  }
}

// =============================================================================
// Linha do tempo: principal pago, saldo, recuperação líquida e as duas coberturas
// =============================================================================

export interface Bi03DatedAmount {
  readonly date: string
  readonly amountCents: bigint
}

export function evaluateBi03CapitalTimeline(params: {
  readonly contractedComparableCents: bigint | null
  /** Valor original das obrigações de principal; `null` quando nenhuma foi registrada. */
  readonly principalOriginalCents: bigint | null
  readonly principalPayments: readonly Bi03DatedAmount[]
  /** Efeitos líquidos na recuperação (entradas positivas; devoluções e despesas negativas). */
  readonly recoveryEffects: readonly Bi03DatedAmount[]
  /** Contraprestação sem prova: a base paga não representa o desembolso e não é avaliada. */
  readonly disbursementUnproven?: boolean
}): {
  readonly timeline: readonly Bi03TimelinePoint[]
  readonly coverageHistory: readonly Bi03CoverageTransition[]
  readonly firstCoveredDate: string | null
  readonly currentlyCovered: boolean | null
  readonly coverageLostAfterFirst: boolean
  readonly paidPrincipal: {
    readonly coverageHistory: readonly Bi03PaidCoverageTransition[]
    readonly firstCoveredDate: string | null
    readonly currentlyCovered: boolean | null
    readonly coverageLostAfterFirst: boolean
  }
} {
  const dates = sortedUnique([
    ...params.principalPayments.map((event) => event.date),
    ...params.recoveryEffects.map((event) => event.date),
  ])
  const contracted = params.contractedComparableCents
  const provable = contracted !== null && contracted > ZERO
  let paid = ZERO
  let net = ZERO
  let covered = false
  const timeline: Bi03TimelinePoint[] = []
  const history: Bi03CoverageTransition[] = []
  let paidCovered = false
  let paidProvable = false
  const paidHistory: Bi03PaidCoverageTransition[] = []
  for (const date of dates) {
    for (const event of params.principalPayments) if (event.date === date) paid += event.amountCents
    for (const event of params.recoveryEffects) if (event.date === date) net += event.amountCents
    const nowCovered = provable ? net >= contracted : false
    if (provable && nowCovered !== covered) {
      history.push({ date, covered: nowCovered, netRecoveryCents: net })
      covered = nowCovered
    }
    paidProvable = !params.disbursementUnproven && paid > ZERO
    const nowPaidCovered = paidProvable && net >= paid
    if (nowPaidCovered !== paidCovered) {
      paidHistory.push({ date, covered: nowPaidCovered, netRecoveryCents: net, principalPaidCents: paid })
      paidCovered = nowPaidCovered
    }
    const remainingPrincipal =
      params.principalOriginalCents === null
        ? null
        : params.principalOriginalCents > paid
          ? params.principalOriginalCents - paid
          : ZERO
    timeline.push({
      date,
      principalPaidCents: paid,
      principalRemainingCents: remainingPrincipal,
      netRecoveryCents: net,
      remainingToCoverCents: provable ? (contracted > net ? contracted - net : ZERO) : null,
      covered: provable ? nowCovered : null,
      remainingToCoverPrincipalPaidCents: paidProvable ? (paid > net ? paid - net : ZERO) : null,
      coveredPrincipalPaid: paidProvable ? nowPaidCovered : null,
    })
  }
  const first = history.find((transition) => transition.covered)
  const firstPaid = paidHistory.find((transition) => transition.covered)
  return {
    timeline,
    coverageHistory: history,
    firstCoveredDate: first?.date ?? null,
    currentlyCovered: provable ? covered : null,
    coverageLostAfterFirst:
      first !== undefined && history.some((transition) => !transition.covered && transition.date > first.date),
    paidPrincipal: {
      coverageHistory: paidHistory,
      firstCoveredDate: firstPaid?.date ?? null,
      currentlyCovered: paidProvable ? paidCovered : null,
      coverageLostAfterFirst:
        firstPaid !== undefined &&
        paidHistory.some((transition) => !transition.covered && transition.date > firstPaid.date),
    },
  }
}

// =============================================================================
// Projeção (nunca somada ao realizado)
// =============================================================================

/** Recebe as unidades ainda em estoque na data de referência. */
export function buildBi03Projection(
  remainingItems: readonly Bi03ItemRecord[],
  readReason: 'dataset_completeness_unproven' | null = null,
): Bi03ProjectionView {
  const remaining = [...remainingItems].sort((a, b) => compareCodepoint(a.itemId, b.itemId))
  const premises = remaining.map((item) => ({
    itemId: item.itemId,
    basis: item.estimateBasis,
    estimatedExitValueCents: item.estimatedExitValueCents,
    carriedCostCents: item.carriedCostCents,
  }))
  if (remaining.length === 0) {
    return {
      isRealized: false,
      remainingUnitCount: 0,
      capitalInStockCents: metricQualified(ZERO, readReason),
      estimatedExitValueCents: metricQualified(ZERO, readReason),
      projectedResultCents: metricUnavailable(readReason ?? 'no_remaining_stock'),
      premises,
    }
  }
  const costKnown = remaining.filter((item) => item.carriedCostCents !== null && item.costBasis !== 'unknown')
  const costTotal = costKnown.reduce((sum, item) => sum + cents(item.carriedCostCents!, item.itemId), ZERO)
  const capital: Bi03Metric<AggregateMoneyCents> =
    costKnown.length === remaining.length
      ? metricQualified(costTotal, readReason)
      : costKnown.length > 0
        ? { status: 'partial', knownValue: costTotal, reason: 'cost_pending_in_stock' }
        : metricUnavailable('cost_pending_in_stock')
  const estimated = remaining.filter((item) => item.estimatedExitValueCents !== null)
  const estimatedTotal = estimated.reduce((sum, item) => sum + cents(item.estimatedExitValueCents!, item.itemId), ZERO)
  const exit: Bi03Metric<AggregateMoneyCents> =
    estimated.length === remaining.length
      ? metricQualified(estimatedTotal, readReason)
      : estimated.length > 0
        ? { status: 'partial', knownValue: estimatedTotal, reason: 'estimate_missing' }
        : metricUnavailable('estimate_missing')
  const projected: Bi03Metric<AggregateMoneyCents> =
    capital.status === 'available' && exit.status === 'available'
      ? metricAvailable(exit.value - capital.value)
      : metricUnavailable(readReason ?? (capital.status !== 'available' ? 'cost_pending_in_stock' : 'estimate_missing'))
  return {
    isRealized: false,
    remainingUnitCount: remaining.length,
    capitalInStockCents: capital,
    estimatedExitValueCents: exit,
    projectedResultCents: projected,
    premises,
  }
}

// =============================================================================
// Desempenho por lote
// =============================================================================

/** Lote sem venda: a BI-01 não cria acumulado, mas a perda por descarte continua sendo resultado. */
function realizedFromDisposals(disposals: readonly OperationalDisposalRecord[]): Bi03RealizedView {
  if (disposals.length === 0) {
    return {
      accumulatedRealizedProfit: { status: 'unavailable', value: null, reason: 'no_sales_in_period' },
      roiPercent: { status: 'unavailable', value: null, reason: 'no_sales_in_period' },
      costCoverage: 'unknown',
      soldUnitCount: 0,
      byCompetenceMonth: [],
      unattributedResultEventIds: [],
      incompleteReason: null,
    }
  }
  const months = new Map<CompetenceMonthKey, OperationalDisposalRecord[]>()
  for (const disposal of disposals) {
    const key = formatCompetenceMonthKey(disposal.competenceYear, disposal.competenceMonth)
    months.set(key, [...(months.get(key) ?? []), disposal])
  }
  const summarize = (records: readonly OperationalDisposalRecord[]) => {
    let loss = ZERO
    let known = 0
    for (const record of records) {
      if (record.costState === 'known' && record.managerialLossCents !== null) {
        loss += cents(record.managerialLossCents, `Descarte ${record.eventId}`)
        known += 1
      }
    }
    const unknown = records.length - known
    const profit: MetricValue<AggregateMoneyCents> =
      unknown === 0
        ? { status: 'available', value: -loss }
        : known > 0
          ? {
              status: 'partial',
              knownValue: -loss,
              knownRecordCount: known,
              unavailableRecordCount: unknown,
              reason: 'incomplete_cost_coverage',
            }
          : { status: 'unavailable', value: null, reason: 'cost_unknown' }
    return { loss, known, unknown, profit }
  }
  const total = summarize(disposals)
  return {
    accumulatedRealizedProfit: total.profit,
    // O ROI da BI-01 é sobre o custo das unidades vendidas; sem venda ele não se define.
    roiPercent: { status: 'unavailable', value: null, reason: 'no_sales_in_period' },
    costCoverage: total.unknown === 0 ? 'complete' : total.known > 0 ? 'partial' : 'unknown',
    soldUnitCount: 0,
    byCompetenceMonth: [...months.entries()]
      .sort((a, b) => compareCompetenceMonthKeys(a[0], b[0]))
      .map(([competenceKey, records]) => {
        const month = summarize(records)
        const parsed = parseCompetenceMonthKey(competenceKey)
        return {
          competenceKey,
          competenceYear: parsed.competenceYear,
          competenceMonth: parsed.competenceMonth,
          soldUnitCount: 0,
          knownCostUnitCount: 0,
          unknownCostUnitCount: 0,
          netRevenueCents: ZERO,
          recognizedCost: { status: 'available', value: ZERO },
          adjustmentsProfitImpactCents: ZERO,
          chargeRecoveriesTotalCents: ZERO,
          disposalKnownLossCents: month.loss,
          realizedProfit: month.profit,
          saleIds: [],
          saleLineIds: [],
          itemIds: sortedUnique(records.map((record) => record.itemId)),
        }
      }),
    unattributedResultEventIds: [],
    incompleteReason: null,
  }
}

/** Sem prova de leitura completa, o conhecido é parcial e razões sobre ele não são calculadas. */
function qualifyRealizedByCoverage(view: Bi03RealizedView): Bi03RealizedView {
  const reason = 'missing_period_coverage_evidence' as const
  const known = <T>(metric: MetricValue<T>, records: number): MetricValue<T> => {
    if (metric.status === 'partial') return metric
    if (metric.status === 'unavailable') {
      // "Sem vendas" não é conclusão possível sobre uma leitura incompleta.
      return metric.reason === 'no_sales_in_period' ? { status: 'unavailable', value: null, reason } : metric
    }
    return {
      status: 'partial',
      knownValue: metric.value,
      knownRecordCount: records,
      unavailableRecordCount: 0,
      reason,
    }
  }
  return {
    ...view,
    incompleteReason: 'dataset_completeness_unproven',
    accumulatedRealizedProfit: known(view.accumulatedRealizedProfit, view.soldUnitCount),
    roiPercent: { status: 'unavailable', value: null, reason },
    costCoverage: view.costCoverage === 'complete' ? 'partial' : view.costCoverage,
    byCompetenceMonth: view.byCompetenceMonth.map((month) => ({
      ...month,
      recognizedCost: known(month.recognizedCost, month.knownCostUnitCount),
      realizedProfit: known(month.realizedProfit, month.soldUnitCount),
    })),
  }
}

function buildRealizedView(params: {
  readonly rollup: AcquisitionOriginRollup | undefined
  readonly disposals: readonly OperationalDisposalRecord[]
  readonly unattributedEventIds: readonly string[]
}): Bi03RealizedView {
  const { rollup, unattributedEventIds } = params
  const base: Bi03RealizedView = rollup
    ? {
        accumulatedRealizedProfit: rollup.accumulatedRealizedProfit,
        roiPercent: rollup.roiPercent,
        costCoverage: rollup.costCoverage,
        soldUnitCount: rollup.soldUnitCount,
        byCompetenceMonth: rollup.byCompetenceMonth,
        unattributedResultEventIds: [],
        incompleteReason: null,
      }
    : realizedFromDisposals(params.disposals)
  if (unattributedEventIds.length === 0) return base
  const profit = base.accumulatedRealizedProfit
  return {
    ...base,
    unattributedResultEventIds: unattributedEventIds,
    accumulatedRealizedProfit:
      profit.status === 'available'
        ? {
            status: 'partial',
            knownValue: profit.value,
            knownRecordCount: base.soldUnitCount,
            unavailableRecordCount: unattributedEventIds.length,
            reason: 'no_data',
          }
        : profit,
    roiPercent: { status: 'unavailable', value: null, reason: 'no_data' },
  }
}

function resolveScope(query: Bi03Query | undefined): Bi03ScopeSnapshot {
  const acquiredFrom = query?.acquiredFrom === undefined ? null : day(query.acquiredFrom, 'Início do recorte')
  const acquiredTo = query?.acquiredTo === undefined ? null : day(query.acquiredTo, 'Fim do recorte')
  if (acquiredFrom !== null && acquiredTo !== null && acquiredFrom > acquiredTo) {
    throw new RangeError('O início do recorte não pode ser posterior ao fim.')
  }
  return {
    acquiredFrom,
    acquiredTo,
    acquisitionTypes: [...(query?.acquisitionTypes ?? [])].sort(compareCodepoint),
    acquisitionIds: sortedUnique(query?.acquisitionIds ?? []),
  }
}

function isInScope(acquisition: Bi03AcquisitionRecord, scope: Bi03ScopeSnapshot): boolean {
  return (
    (scope.acquiredFrom === null || acquisition.competenceDate >= scope.acquiredFrom) &&
    (scope.acquiredTo === null || acquisition.competenceDate <= scope.acquiredTo) &&
    (scope.acquisitionTypes.length === 0 || scope.acquisitionTypes.includes(acquisition.acquisitionType)) &&
    (scope.acquisitionIds.length === 0 || scope.acquisitionIds.includes(acquisition.acquisitionId))
  )
}

export function buildBi03AcquisitionPerformance(
  dataset: Bi03Dataset,
  query?: Bi03Query,
): Bi03PerformanceReport {
  if (dataset.operational.companyId !== dataset.companyId) {
    throw new RangeError('Os fatos operacionais pertencem a outra empresa.')
  }
  const asOfDate = day(dataset.businessDate, 'Dia de negócio')
  const scope = resolveScope(query)
  const readGaps = dataset.readGaps ?? []
  const declaredCompleteness = dataset.readCompleteness ?? 'not_provided'
  const datasetCompleteness = readGaps.length > 0 ? 'partial' : declaredCompleteness
  const acquisitionIds = new Set<string>()
  for (const acquisition of dataset.acquisitions) {
    if (acquisitionIds.has(acquisition.acquisitionId)) {
      throw new RangeError(`Aquisição repetida no conjunto de dados: ${acquisition.acquisitionId}.`)
    }
    acquisitionIds.add(acquisition.acquisitionId)
    day(acquisition.competenceDate, `Aquisição ${acquisition.acquisitionId}`)
  }

  const classification = classifyBi03CashEntries(dataset, asOfDate)
  const exchanges = dataset.exchanges ?? []

  // Fatos operacionais posteriores ao dia de negócio ficam fora da leitura.
  const saleUnitsUntil = dataset.operational.saleUnits.filter((unit) => unit.deliveryDate <= asOfDate)
  const unitOrigins = saleUnitsUntil.map(buildUnitOriginDetail)
  const rollups = new Map<string, AcquisitionOriginRollup>()
  for (const rollup of buildAcquisitionOriginRollups({
    unitOrigins,
    allSaleUnitsForAttribution: unitOrigins,
    adjustments: (dataset.operational.adjustments ?? []).filter((adjustment) => adjustment.effectiveDate <= asOfDate),
    chargeRecoveries: (dataset.operational.chargeRecoveries ?? []).filter(
      (recovery) => recovery.effectiveDate <= asOfDate,
    ),
    disposals: (dataset.operational.disposals ?? []).filter((disposal) => disposal.disposalDate <= asOfDate),
    includeCash: false,
  })) {
    if (rollup.originAcquisitionId !== null) rollups.set(rollup.originAcquisitionId, rollup)
  }

  // Vendas: lotes por venda, para recebíveis.
  const saleLots = new Map<string, { lots: Set<string>; unknownOrigin: boolean }>()
  for (const unit of dataset.operational.saleUnits) {
    const slot = saleLots.get(unit.saleId) ?? { lots: new Set<string>(), unknownOrigin: false }
    if (unit.originAcquisitionId === null) slot.unknownOrigin = true
    else slot.lots.add(unit.originAcquisitionId)
    saleLots.set(unit.saleId, slot)
  }

  // Ajustes sem linha e recuperações de encargo em venda de vários lotes não têm dono comprovado.
  const unattributedEventsByLot = new Map<string, Set<string>>()
  const markUnattributed = (saleId: string, eventId: string): void => {
    const sale = saleLots.get(saleId)
    if (!sale || (sale.lots.size === 1 && !sale.unknownOrigin)) return
    for (const lot of sale.lots) {
      const events = unattributedEventsByLot.get(lot) ?? new Set<string>()
      events.add(eventId)
      unattributedEventsByLot.set(lot, events)
    }
  }
  const knownSaleLineIds = new Set(saleUnitsUntil.map((unit) => unit.saleLineId))
  for (const adjustment of dataset.operational.adjustments ?? []) {
    if (adjustment.effectiveDate > asOfDate) continue
    const lines = adjustment.lines ?? []
    const attributable =
      lines.length > 0 &&
      lines.every((line) => line.originAcquisitionId !== undefined || knownSaleLineIds.has(line.saleLineId))
    if (!attributable) markUnattributed(adjustment.saleId, adjustment.adjustmentId)
  }
  for (const recovery of dataset.operational.chargeRecoveries ?? []) {
    if (recovery.effectiveDate > asOfDate) continue
    if (recovery.originAcquisitionId === undefined || recovery.originAcquisitionId === null) {
      markUnattributed(recovery.saleId, recovery.recoveryId)
    }
  }
  const lotByItemId = new Map(dataset.items.map((item) => [item.itemId, item.originAcquisitionId]))
  const disposalsOfLot = (lotId: string): readonly OperationalDisposalRecord[] =>
    (dataset.operational.disposals ?? []).filter(
      (disposal) =>
        disposal.disposalDate <= asOfDate &&
        (disposal.originAcquisitionId !== undefined
          ? disposal.originAcquisitionId
          : lotByItemId.get(disposal.itemId)) === lotId,
    )

  const settlementCashIds = new Set<string>()
  for (const obligation of dataset.obligations) {
    for (const settlement of obligation.settlements) settlementCashIds.add(settlement.cashEntryId)
  }

  const lots: Bi03LotPerformance[] = []
  const contractedDiffers: string[] = []

  const inScope = dataset.acquisitions
    .filter((acquisition) => isInScope(acquisition, scope))
    .sort(
      (a, b) => a.competenceDate.localeCompare(b.competenceDate) || compareCodepoint(a.acquisitionId, b.acquisitionId),
    )
  for (const acquisition of inScope) {
    const lotId = acquisition.acquisitionId
    const chain = buildBi03ChainView({ acquisitionId: lotId, items: dataset.items, exchanges })
    const lotItemIds = new Set<string>([
      ...dataset.items.filter((item) => item.originAcquisitionId === lotId).map((item) => item.itemId),
      ...Object.keys(chain.depthByItemId),
    ])
    const lotItems = dataset.items
      .filter((item) => lotItemIds.has(item.itemId))
      .sort((a, b) => compareCodepoint(a.itemId, b.itemId))

    const consideration = assessBi03Consideration(acquisition)
    const contracted = resolveContractedComparable(acquisition, consideration)

    // Principal e obrigações
    const principalObligations = dataset.obligations.filter(
      (obligation) => obligation.originAcquisitionId === lotId && obligation.origin === 'acquisition_supplier',
    )
    const otherObligations = dataset.obligations.filter(
      (obligation) =>
        obligation.originAcquisitionId === lotId &&
        obligation.origin !== 'acquisition_supplier' &&
        obligation.origin !== 'general_expense',
    )
    const settlementsUntil = (obligation: (typeof principalObligations)[number]) =>
      obligation.settlements.filter((settlement) => day(settlement.settlementDate, `Baixa ${settlement.settlementId}`) <= asOfDate)
    const liveObligations = principalObligations.filter((obligation) => obligation.status !== 'cancelled')
    const principalOriginal =
      principalObligations.length === 0
        ? null
        : liveObligations.reduce((sum, obligation) => sum + cents(obligation.originalAmountCents, obligation.obligationId), ZERO)
    const principalPayments: { date: string; amountCents: bigint }[] = principalObligations.flatMap((obligation) =>
      settlementsUntil(obligation).map((settlement) => ({
        date: settlement.settlementDate,
        amountCents: cents(settlement.amountCents, settlement.settlementId),
      })),
    )
    const principalPaid = principalPayments.reduce((sum, event) => sum + event.amountCents, ZERO)
    if (
      principalOriginal !== null &&
      contracted.status === 'available' &&
      acquisition.contractedAmountCents !== null &&
      principalOriginal !== BigInt(acquisition.contractedAmountCents)
    ) {
      contractedDiffers.push(lotId)
    }
    const entryCostsPaid = dataset.obligations
      .filter((obligation) => obligation.originAcquisitionId === lotId && obligation.origin === 'acquisition_freight')
      .flatMap((obligation) => settlementsUntil(obligation))
      .reduce((sum, settlement) => sum + cents(settlement.amountCents, settlement.settlementId), ZERO)

    const openRemaining = (obligation: (typeof principalObligations)[number]): bigint => {
      if (obligation.status === 'cancelled') return ZERO
      const paid = settlementsUntil(obligation).reduce(
        (sum, settlement) => sum + cents(settlement.amountCents, settlement.settlementId),
        ZERO,
      )
      const original = cents(obligation.originalAmountCents, obligation.obligationId)
      return original > paid ? original - paid : ZERO
    }

    // Caixa atribuído a este lote
    const lotEntries = classification.entries.filter(
      (entry) => entry.status === 'attributed' && entry.parts.some((part) => part.acquisitionId === lotId),
    )
    const partOf = (entry: Bi03ClassifiedCashEntry): bigint =>
      entry.parts.find((part) => part.acquisitionId === lotId)!.amountCents
    // Sinal convertido ou retido, por reserva, na parte do lote. Saldo zero não tem o que liberar.
    const heldGroups = new Map<string, Bi03ClassifiedCashEntry[]>()
    for (const entry of classification.entries) {
      if (!isHeldSignal(entry) || entry.sourceId === null) continue
      const involvesLot =
        entry.parts.some((part) => part.acquisitionId === lotId) || entry.candidateAcquisitionIds.includes(lotId)
      if (!involvesLot) continue
      const group = heldGroups.get(entry.sourceId) ?? []
      group.push(entry)
      heldGroups.set(entry.sourceId, group)
    }
    const heldBalances = new Map<string, { net: bigint; allAttributed: boolean; releaseDate: string | null }>()
    for (const [reservationId, entries] of [...heldGroups.entries()].sort((a, b) => compareCodepoint(a[0], b[0]))) {
      const allAttributed = entries.every((entry) => entry.status === 'attributed')
      let net = ZERO
      for (const entry of entries) {
        const amount = allAttributed ? partOfIfPresent(entry, lotId) : entry.amountCents
        net += entry.role === 'recovery_inflow' ? amount : -amount
      }
      if (net !== ZERO) heldBalances.set(reservationId, { net, allAttributed, releaseDate: entries[0]!.releaseDate })
    }
    const hasHeldBalance = (entry: Bi03ClassifiedCashEntry): boolean =>
      isHeldSignal(entry) && entry.sourceId !== null && heldBalances.has(entry.sourceId)
    /** O encerramento não precede a liberação do saldo que o movimento compõe. */
    const closureDateOf = (entry: Bi03ClassifiedCashEntry): string =>
      hasHeldBalance(entry) ? releasedOn(entry) : entry.effectiveDate
    const recoveryEffects: { date: string; amountCents: bigint }[] = []
    let inflows = ZERO
    let refunds = ZERO
    let expenses = ZERO
    const attributedCashIds: string[] = []
    const unreleasedCashIds: string[] = []
    let unreleasedNet = ZERO
    const recoveryEntryDates: string[] = []
    for (const entry of lotEntries) {
      if (
        entry.role !== 'recovery_inflow' &&
        entry.role !== 'recovery_outflow' &&
        entry.role !== 'attributable_expense'
      ) {
        continue
      }
      const amount = partOf(entry)
      const signed = entry.role === 'recovery_inflow' ? amount : -amount
      recoveryEntryDates.push(closureDateOf(entry))
      const unproven = recoveryDate(entry) === null
      if (unproven && hasHeldBalance(entry)) {
        unreleasedCashIds.push(entry.cashEntryId)
        unreleasedNet += signed
        continue
      }
      // O sinal só recupera a partir da liberação: antes dela ainda era devolvível. O lançamento
      // mantém a data efetiva. Sinal zerado sem data não entra na linha do tempo.
      if (!unproven) recoveryEffects.push({ date: releasedOn(entry), amountCents: signed })
      if (entry.role === 'recovery_inflow') inflows += amount
      else if (entry.role === 'recovery_outflow') refunds += amount
      else expenses += amount
      attributedCashIds.push(entry.cashEntryId)
    }
    const netRecovery = inflows - refunds - expenses

    const unattributedForLot = classification.entries.filter(
      (entry) =>
        entry.status === 'unattributed' &&
        entry.candidateAcquisitionIds.includes(lotId) &&
        (entry.role === 'recovery_inflow' ||
          entry.role === 'recovery_outflow' ||
          entry.role === 'attributable_expense'),
    )
    const unattributedInflows = unattributedForLot
      .filter((entry) => entry.direction === 'inflow')
      .reduce((sum, entry) => sum + entry.amountCents, ZERO)
    const unattributedOutflows = unattributedForLot
      .filter((entry) => entry.direction === 'outflow')
      .reduce((sum, entry) => sum + entry.amountCents, ZERO)
    const attributionIncomplete = unattributedForLot.length > 0

    const disbursementUnproven = consideration.status === 'insufficient'
    const timeline = evaluateBi03CapitalTimeline({
      contractedComparableCents: contracted.status === 'available' ? contracted.value : null,
      principalOriginalCents: principalOriginal,
      principalPayments,
      recoveryEffects,
      disbursementUnproven,
    })

    // Sinais devolvíveis (reservas), por reserva
    const signalGroups = new Map<string, Bi03ClassifiedCashEntry[]>()
    for (const entry of classification.entries) {
      if (entry.role !== 'returnable_signal_in' && entry.role !== 'returnable_signal_out') continue
      if (entry.sourceId === null) continue
      const involvesLot =
        entry.parts.some((part) => part.acquisitionId === lotId) || entry.candidateAcquisitionIds.includes(lotId)
      if (!involvesLot) continue
      const group = signalGroups.get(entry.sourceId) ?? []
      group.push(entry)
      signalGroups.set(entry.sourceId, group)
    }
    let openSignal = ZERO
    let unresolvedSignal = ZERO
    const signalReservationIds: string[] = []
    const pending: Bi03PendingItem[] = []
    for (const [reservationId, entries] of [...signalGroups.entries()].sort((a, b) => compareCodepoint(a[0], b[0]))) {
      const allAttributed = entries.every((entry) => entry.status === 'attributed')
      let net = ZERO
      for (const entry of entries) {
        const amount = allAttributed ? partOfIfPresent(entry, lotId) : entry.amountCents
        net += entry.role === 'returnable_signal_in' ? amount : -amount
      }
      if (net <= ZERO) continue
      signalReservationIds.push(reservationId)
      const status = entries[0]!.reservationStatus
      if (status === 'open') {
        pending.push({
          kind: 'returnable_signal_open',
          amountCents: allAttributed ? net : null,
          refs: [reservationId],
        })
        if (allAttributed) openSignal += net
      } else {
        pending.push({
          kind: 'reservation_signal_unresolved',
          amountCents: allAttributed ? net : null,
          refs: [reservationId],
        })
        if (allAttributed) unresolvedSignal += net
      }
    }
    for (const [reservationId, balance] of heldBalances) {
      if (balance.releaseDate !== null) continue
      pending.push({
        kind: 'reservation_release_unproven',
        amountCents: balance.allAttributed ? balance.net : null,
        refs: [reservationId],
      })
    }

    // Pendências financeiras
    const principalOpen = principalObligations
      .map((obligation) => ({ id: obligation.obligationId, remaining: openRemaining(obligation) }))
      .filter((entry) => entry.remaining > ZERO)
    if (principalOpen.length > 0) {
      pending.push({
        kind: 'principal_obligation_open',
        amountCents: principalOpen.reduce((sum, entry) => sum + entry.remaining, ZERO),
        refs: sortedUnique(principalOpen.map((entry) => entry.id)),
      })
    }
    // Sem obrigação registrada (ou com obrigação menor que o contratado) não há prova de quitação.
    const cashContracted = acquisition.contractedAmountCents
    let principalPaymentUnproven = false
    if (cashContracted === null) {
      if (consideration.kind !== 'items') {
        principalPaymentUnproven = true
        pending.push({ kind: 'principal_payment_unproven', amountCents: null, refs: [lotId] })
      }
    } else {
      const registered = principalOriginal ?? ZERO
      const contractedCash = cents(cashContracted, 'Valor contratado')
      if (contractedCash > registered) {
        principalPaymentUnproven = true
        pending.push({ kind: 'principal_payment_unproven', amountCents: contractedCash - registered, refs: [lotId] })
      }
    }
    if (datasetCompleteness !== 'complete') {
      pending.push({ kind: 'dataset_completeness_unproven', amountCents: null, refs: [] })
    }
    const otherOpen = otherObligations
      .map((obligation) => ({ id: obligation.obligationId, remaining: openRemaining(obligation) }))
      .filter((entry) => entry.remaining > ZERO)
    if (otherOpen.length > 0) {
      pending.push({
        kind: 'other_obligation_open',
        amountCents: otherOpen.reduce((sum, entry) => sum + entry.remaining, ZERO),
        refs: sortedUnique(otherOpen.map((entry) => entry.id)),
      })
    }
    const exclusiveReceivables: { id: string; amount: bigint }[] = []
    const sharedReceivableIds: string[] = []
    for (const receivable of dataset.receivables ?? []) {
      const open = cents(receivable.openAmountCents, receivable.receivableId)
      if (open === ZERO) continue
      const sale = saleLots.get(receivable.saleId)
      if (!sale || !sale.lots.has(lotId)) continue
      if (sale.lots.size === 1 && !sale.unknownOrigin) {
        exclusiveReceivables.push({ id: receivable.receivableId, amount: open })
      } else {
        sharedReceivableIds.push(receivable.receivableId)
      }
    }
    if (exclusiveReceivables.length > 0) {
      pending.push({
        kind: 'receivable_open',
        amountCents: exclusiveReceivables.reduce((sum, entry) => sum + entry.amount, ZERO),
        refs: sortedUnique(exclusiveReceivables.map((entry) => entry.id)),
      })
    }
    if (sharedReceivableIds.length > 0) {
      pending.push({ kind: 'receivable_attribution_pending', amountCents: null, refs: sortedUnique(sharedReceivableIds) })
    }

    // Despesas e encargos sem quitação comprovada
    const lotCommitments = (dataset.commitments ?? []).flatMap((commitment) => {
      const sale = commitment.saleId === null ? undefined : saleLots.get(commitment.saleId)
      if (commitment.acquisitionId !== lotId && !sale?.lots.has(lotId)) return []
      const exclusive = sale === undefined || (sale.lots.size === 1 && !sale.unknownOrigin)
      return [{ commitment, amount: exclusive ? cents(commitment.amountCents, commitment.commitmentId) : null }]
    })
    for (const kind of ['direct_cost_payment_unproven', 'freight_payment_unproven', 'sale_charge_open'] as const) {
      const ofKind = lotCommitments.filter((entry) => entry.commitment.kind === kind)
      if (ofKind.length === 0) continue
      pending.push({
        kind,
        amountCents: ofKind.some((entry) => entry.amount === null)
          ? null
          : ofKind.reduce((sum, entry) => sum + entry.amount!, ZERO),
        refs: sortedUnique(ofKind.map((entry) => entry.commitment.commitmentId)),
      })
    }
    const directCostUnproven = lotCommitments.some((entry) => entry.commitment.kind === 'direct_cost_payment_unproven')

    // Fechamento físico e financeiro
    const hasExited = (item: Bi03ItemRecord): boolean =>
      EXITED_STATUSES.has(item.operationalStatus) && (item.exitDate === null || item.exitDate <= asOfDate)
    const inStock = lotItems.filter((item) => !hasExited(item))
    const exited = lotItems.filter(hasExited)
    const missingExitDate = exited.filter((item) => item.exitDate === null).map((item) => item.itemId)
    const exitDates = exited.flatMap((item) => (item.exitDate === null ? [] : [day(item.exitDate, `Saída ${item.itemId}`)]))
    const physicalStatus: 'open' | 'closed' | 'unproven' =
      lotItems.length === 0 ? 'unproven' : inStock.length > 0 ? 'open' : 'closed'
    const physicalClosedDate =
      physicalStatus === 'closed' && missingExitDate.length === 0 && exitDates.length > 0
        ? exitDates.slice().sort()[exitDates.length - 1]!
        : null
    const financialStatus: 'closed' | 'open' = physicalStatus === 'closed' && pending.length === 0 ? 'closed' : 'open'
    // O encerramento financeiro não precede a última baixa nem o último movimento ligado ao lote.
    const closingEventDates = [
      ...[...principalObligations, ...otherObligations].flatMap((obligation) =>
        settlementsUntil(obligation).map((settlement) => settlement.settlementDate),
      ),
      ...recoveryEntryDates,
      ...unattributedForLot.map(closureDateOf),
      ...[...signalGroups.values()].flatMap((entries) => entries.map((entry) => entry.effectiveDate)),
    ]
    const financialClosedDate =
      financialStatus === 'closed' && physicalClosedDate !== null
        ? [physicalClosedDate, ...closingEventDates].sort().pop()!
        : null
    const lifecycle: Bi03Lifecycle =
      physicalStatus === 'unproven'
        ? 'physical_state_unproven'
        : physicalStatus === 'open'
          ? 'in_progress'
          : financialStatus === 'closed'
            ? 'financially_closed'
            : 'physically_closed_financially_open'

    // Métricas de recuperação. Caixa ou principal incompletos deixam o valor apenas conhecido.
    const readReason = datasetCompleteness === 'complete' ? null : ('dataset_completeness_unproven' as const)
    const cashReason =
      readReason ??
      (attributionIncomplete ? ('cash_attribution_incomplete' as const) : null) ??
      (unreleasedCashIds.length > 0 ? ('reservation_release_unproven' as const) : null)
    // Baixa ausente (obrigação não registrada ou caixa de principal sem baixa) subestima o pago.
    const principalCashWithoutSettlement = lotEntries.some(
      (entry) => entry.role === 'principal_payment' && !settlementCashIds.has(entry.cashEntryId),
    )
    const principalReason =
      readReason ??
      (principalPaymentUnproven || principalCashWithoutSettlement ? ('principal_payment_unproven' as const) : null)
    // Custo direto talvez pago fora do registro só pode reduzir a recuperação: qualifica o que foi
    // coberto, sem tornar incerta a ausência de cruzamento.
    const expenseReason = directCostUnproven ? ('expense_payment_unproven' as const) : null
    const coveredCashReason = cashReason ?? expenseReason
    const paidBasisReason = cashReason ?? principalReason
    const coveredPaidReason = paidBasisReason ?? expenseReason

    const covered = timeline.firstCoveredDate
    let firstCoveredDate: Bi03Metric<string>
    let recoveryDays: Bi03Metric<number>
    if (contracted.status !== 'available') {
      firstCoveredDate = metricUnavailable(contracted.reason)
      recoveryDays = metricUnavailable(contracted.reason)
    } else if (contracted.value === ZERO) {
      firstCoveredDate = metricUnavailable('zero_contracted_capital')
      recoveryDays = metricUnavailable('zero_contracted_capital')
    } else if (covered === null) {
      // Sob caixa incompleto a ausência de cruzamento não prova que o lote não recuperou.
      firstCoveredDate = metricUnavailable(cashReason ?? 'not_yet_covered')
      recoveryDays = metricUnavailable(cashReason ?? 'not_yet_covered')
    } else {
      firstCoveredDate = metricQualified(covered, coveredCashReason)
      recoveryDays = metricQualified(computeBi02DaysBetween(acquisition.competenceDate, covered), coveredCashReason)
    }

    const paidCovered = timeline.paidPrincipal.firstCoveredDate
    const paidUnavailableReason: Bi03GapReason | null = disbursementUnproven
      ? 'consideration_value_not_attributed'
      : principalPaid <= ZERO
        ? (principalReason ?? 'no_principal_paid')
        : null
    const paidMissingReason = paidUnavailableReason ?? paidBasisReason ?? 'principal_paid_not_covered'
    /** Sem cruzamento observado e com lacuna, a cobertura atual é desconhecida. */
    const coveredNow = (observed: boolean | null, first: string | null, gap: Bi03GapReason | null) =>
      first === null && gap !== null ? null : observed
    const paidPrincipal: Bi03PaidPrincipalRecovery = {
      firstCoveredDate:
        paidCovered === null ? metricUnavailable(paidMissingReason) : metricQualified(paidCovered, coveredPaidReason),
      recoveryDays:
        paidCovered === null
          ? metricUnavailable(paidMissingReason)
          : metricQualified(computeBi02DaysBetween(acquisition.competenceDate, paidCovered), coveredPaidReason),
      currentlyCovered: coveredNow(timeline.paidPrincipal.currentlyCovered, paidCovered, paidBasisReason),
      coverageLostAfterFirst: timeline.paidPrincipal.coverageLostAfterFirst,
      coverageHistory: timeline.paidPrincipal.coverageHistory,
      coverageHistoryStatus: coveredPaidReason === null ? 'complete' : 'partial',
    }

    const percentOverPaid: Bi03Metric<number> =
      paidUnavailableReason === null
        ? metricQualified(computeAggregateRatioPercent(netRecovery, principalPaid)!, coveredPaidReason)
        : metricUnavailable(paidUnavailableReason)
    let progressOverContracted: Bi03Metric<number>
    let surplusOrShortfall: Bi03Metric<AggregateMoneyCents>
    if (contracted.status !== 'available') {
      progressOverContracted = metricUnavailable(contracted.reason)
      surplusOrShortfall = metricUnavailable(contracted.reason)
    } else if (contracted.value === ZERO) {
      progressOverContracted = metricUnavailable('zero_contracted_capital')
      surplusOrShortfall = metricQualified(netRecovery, coveredCashReason)
    } else {
      progressOverContracted = metricQualified(
        computeAggregateRatioPercent(netRecovery, contracted.value)!,
        coveredCashReason,
      )
      surplusOrShortfall = metricQualified(netRecovery - contracted.value, coveredCashReason)
    }

    const principalRemaining: Bi03Metric<AggregateMoneyCents> =
      principalOriginal === null
        ? metricUnavailable('no_principal_obligation_recorded')
        : metricQualified(principalOriginal > principalPaid ? principalOriginal - principalPaid : ZERO, principalReason)

    const recovery: Bi03RecoveryView = {
      cashIncompleteReason: coveredCashReason,
      principalIncompleteReason: principalReason,
      paidPrincipal,
      contractedComparableCents:
        contracted.status === 'available' ? metricQualified(contracted.value, readReason) : contracted,
      principalPaidCents: principalPaid,
      principalRemainingCents: principalRemaining,
      entryCostsPaidCents: entryCostsPaid,
      isInstallmentPurchase:
        principalObligations.length > 1 || principalObligations.some((obligation) => obligation.settlements.length > 1),
      netRecoveryCents: netRecovery,
      inflowsCents: inflows,
      refundsCents: refunds,
      attributableExpensesCents: expenses,
      recoveryOverPrincipalPaidPercent: percentOverPaid,
      progressOverContractedPercent: progressOverContracted,
      surplusOrShortfallCents: surplusOrShortfall,
      firstCoveredDate,
      recoveryDays,
      currentlyCovered: coveredNow(timeline.currentlyCovered, covered, cashReason),
      coverageLostAfterFirst: timeline.coverageLostAfterFirst,
      coverageHistory: timeline.coverageHistory,
      coverageHistoryStatus: coveredCashReason === null ? 'complete' : 'partial',
      timeline: timeline.timeline,
      attributedCashEntryIds: sortedUnique(attributedCashIds),
      unreleasedReservationCash: { cashEntryIds: sortedUnique(unreleasedCashIds), netCents: unreleasedNet },
      unattributedCash: {
        cashEntryIds: sortedUnique(unattributedForLot.map((entry) => entry.cashEntryId)),
        inflowsCents: unattributedInflows,
        outflowsCents: unattributedOutflows,
      },
      returnableSignals: {
        openReservationCents: openSignal,
        unresolvedAfterClosureCents: unresolvedSignal,
        reservationIds: sortedUnique(signalReservationIds),
      },
    }

    const attributedRealized = buildRealizedView({
      rollup: rollups.get(lotId),
      disposals: disposalsOfLot(lotId),
      unattributedEventIds: sortedUnique(unattributedEventsByLot.get(lotId) ?? []),
    })
    const realized = readReason === null ? attributedRealized : qualifyRealizedByCoverage(attributedRealized)
    const closureDays: Bi03Metric<number> =
      financialStatus !== 'closed'
        ? metricUnavailable('lot_not_financially_closed')
        : financialClosedDate === null
          ? metricUnavailable('exit_date_missing')
          : metricAvailable(computeBi02DaysBetween(acquisition.competenceDate, financialClosedDate))

    lots.push({
      acquisitionId: lotId,
      title: acquisition.title,
      acquisitionType: acquisition.acquisitionType,
      competenceDate: acquisition.competenceDate,
      counterpartyName: acquisition.counterpartyName ?? null,
      chain,
      consideration,
      recovery,
      realized,
      projection: buildBi03Projection(inStock, readReason),
      physical: {
        status: physicalStatus,
        unitsInStock: inStock.length,
        unitsExited: exited.length,
        closedDate: physicalClosedDate,
        exitDateMissingItemIds: sortedUnique(missingExitDate),
      },
      financial: { status: financialStatus, pending, closedDate: financialClosedDate },
      lifecycle,
      closureDays,
      unknownCostItemIds: sortedUnique(
        lotItems.filter((item) => item.costBasis === 'unknown' || item.carriedCostCents === null).map((item) => item.itemId),
      ),
      calculation: {
        itemIds: sortedUnique(lotItems.map((item) => item.itemId)),
        cashEntryIds: sortedUnique([
          ...attributedCashIds,
          ...unreleasedCashIds,
          ...unattributedForLot.map((entry) => entry.cashEntryId),
        ]),
        settlementIds: sortedUnique(
          [...principalObligations, ...otherObligations].flatMap((obligation) =>
            settlementsUntil(obligation).map((settlement) => settlement.settlementId),
          ),
        ),
        exchangeIds: chain.exchangeIds,
        saleIds: sortedUnique(rollups.get(lotId)?.unitOrigins.map((unit) => unit.saleId) ?? []),
      },
    })
  }

  const rankings = {
    realizedProfit: rankBi03Lots(lots, 'realizedProfit', datasetCompleteness),
    knownRoi: rankBi03Lots(lots, 'knownRoi', datasetCompleteness),
    recoveryDays: rankBi03Lots(lots, 'recoveryDays', datasetCompleteness),
    closureDays: rankBi03Lots(lots, 'closureDays', datasetCompleteness),
  }

  const unattributedEntries = classification.entries.filter(
    (entry) =>
      entry.status === 'unattributed' &&
      (entry.role === 'recovery_inflow' || entry.role === 'recovery_outflow' || entry.role === 'attributable_expense'),
  )
  const knownIds = new Set(dataset.acquisitions.map((acquisition) => acquisition.acquisitionId))
  return {
    contractVersion: BI03_CONTRACT_VERSION,
    companyId: dataset.companyId,
    businessDate: asOfDate,
    timezone: dataset.timezone,
    scope,
    outOfScopeAcquisitionCount: dataset.acquisitions.length - inScope.length,
    datasetCompleteness,
    lots,
    closedAcquisitionIds: lots.filter((lot) => lot.lifecycle === 'financially_closed').map((lot) => lot.acquisitionId),
    inProgressAcquisitionIds: lots.filter((lot) => lot.lifecycle !== 'financially_closed').map((lot) => lot.acquisitionId),
    rankings,
    cashEntries: classification.entries,
    lotProfit: buildLotProfit(dataset, asOfDate, classification.entries),
    dataQuality: {
      duplicateCashEntryRows: classification.duplicateRows,
      conflictingCashEntryIds: classification.conflictingCashEntryIds,
      futureDatedCashEntryIds: classification.futureDatedCashEntryIds,
      principalCashWithoutSettlementIds: sortedUnique(
        classification.entries
          .filter((entry) => entry.role === 'principal_payment' && !settlementCashIds.has(entry.cashEntryId))
          .map((entry) => entry.cashEntryId),
      ),
      cashEntriesForUnlistedAcquisitionIds: sortedUnique(
        classification.entries
          .filter((entry) => entry.status === 'attributed' && entry.parts.some((part) => !knownIds.has(part.acquisitionId)))
          .map((entry) => entry.cashEntryId),
      ),
      unattributedCash: {
        cashEntryIds: sortedUnique(unattributedEntries.map((entry) => entry.cashEntryId)),
        inflowsCents: unattributedEntries
          .filter((entry) => entry.direction === 'inflow')
          .reduce((sum, entry) => sum + entry.amountCents, ZERO),
        outflowsCents: unattributedEntries
          .filter((entry) => entry.direction === 'outflow')
          .reduce((sum, entry) => sum + entry.amountCents, ZERO),
      },
      saleUnitsWithoutOriginAcquisition: dataset.operational.saleUnits.filter((unit) => unit.originAcquisitionId === null).length,
      principalObligationsDifferFromContractedIds: sortedUnique(contractedDiffers),
      readGaps,
    },
    pendingPolicies: BI03_PENDING_POLICIES,
  }
}

/** Lançamento de reserva convertida ou retida: já não é sinal devolvível. */
function isHeldSignal(entry: Bi03ClassifiedCashEntry): boolean {
  return (
    (entry.origin === 'reservation_receipt' || entry.origin === 'reservation_refund') &&
    (entry.role === 'recovery_inflow' || entry.role === 'recovery_outflow')
  )
}

/** Data em que o movimento passa a valer: a efetiva ou, se posterior, a da liberação do sinal. */
function releasedOn(entry: Bi03ClassifiedCashEntry): string {
  return entry.releaseDate !== null && entry.releaseDate > entry.effectiveDate
    ? entry.releaseDate
    : entry.effectiveDate
}

export function recoveryDate(entry: Bi03ClassifiedCashEntry): string | null {
  return isHeldSignal(entry) && entry.releaseDate === null ? null : releasedOn(entry)
}

function partOfIfPresent(entry: Bi03ClassifiedCashEntry, lotId: string): bigint {
  return entry.parts.find((part) => part.acquisitionId === lotId)?.amountCents ?? ZERO
}

// =============================================================================
// Rankings definitivos no universo compatível
// =============================================================================

export function resolveBi03Exclusion(
  lot: Bi03LotPerformance,
  metric: Bi03RankingMetric,
): Bi03ExclusionReason | null {
  if (lot.financial.pending.some((entry) => entry.kind === 'dataset_completeness_unproven')) {
    return 'dataset_completeness_unproven'
  }
  if (lot.lifecycle === 'physical_state_unproven') return 'physical_state_unproven'
  if (lot.lifecycle !== 'financially_closed') return 'not_financially_closed'
  if (lot.consideration.status === 'insufficient') return 'consideration_value_not_attributed'
  const profit = lot.realized.accumulatedRealizedProfit
  const profitExclusion: Bi03ExclusionReason =
    lot.realized.unattributedResultEventIds.length > 0
      ? 'unattributed_result_event'
      : profit.status === 'unavailable' && profit.reason === 'no_sales_in_period'
        ? 'no_realized_result'
        : 'cost_incomplete'
  if (metric === 'closureDays') {
    return lot.closureDays.status === 'available' ? null : 'closure_date_unproven'
  }
  if (metric === 'realizedProfit') {
    return profit.status === 'available' ? null : profitExclusion
  }
  if (metric === 'knownRoi') {
    if (profit.status !== 'available') return profitExclusion
    const roi = lot.realized.roiPercent
    if (roi.status === 'available') return null
    if (roi.reason === 'zero_confirmed_cost_denominator') return 'zero_cost_denominator'
    if (roi.reason === 'non_positive_cost_denominator') return 'non_positive_cost_denominator'
    if (roi.reason === 'no_sales_in_period') return 'no_realized_result'
    return 'cost_incomplete'
  }
  const first = lot.recovery.firstCoveredDate
  if (first.status === 'partial') return 'recovery_cash_attribution_incomplete'
  if (first.status === 'unavailable') {
    if (first.reason === 'not_yet_covered') return 'recovery_not_covered'
    if (first.reason === 'cash_attribution_incomplete') return 'recovery_cash_attribution_incomplete'
    return first.reason === 'zero_contracted_capital' ? 'zero_contracted_capital' : 'contracted_capital_unproven'
  }
  if (lot.recovery.currentlyCovered === false) return 'recovery_coverage_lost'
  return null
}

function rankingValue(lot: Bi03LotPerformance, metric: Bi03RankingMetric): Bi03RankingValue {
  if (metric === 'realizedProfit') {
    const profit = lot.realized.accumulatedRealizedProfit
    return profit.status === 'available' ? profit.value : ZERO
  }
  if (metric === 'knownRoi') {
    const roi = lot.realized.roiPercent
    return roi.status === 'available' ? roi.value : 0
  }
  const days = metric === 'closureDays' ? lot.closureDays : lot.recovery.recoveryDays
  return days.status === 'available' ? days.value : 0
}

const RANKING_BASIS: Record<Bi03RankingMetric, string> = {
  realizedProfit: 'Lucro realizado acumulado por competência (BI-01), lotes financeiramente encerrados com custo completo',
  knownRoi: 'ROI conhecido: lucro realizado sobre custo reconhecido completo e positivo, lotes financeiramente encerrados',
  recoveryDays:
    'Cobertura do contratado: dias da aquisição até a primeira vez em que a recuperação líquida atribuível alcança o capital contratado, sem sinais devolvíveis. Não é o prazo de recuperação do principal pago',
  closureDays: 'Dias da aquisição até o encerramento financeiro (última saída, baixa ou movimento atribuído)',
}

export function rankBi03Lots(
  lots: readonly Bi03LotPerformance[],
  metric: Bi03RankingMetric,
  datasetCompleteness: Bi03PerformanceReport['datasetCompleteness'] = 'complete',
): Bi03Ranking {
  const direction = metric === 'recoveryDays' || metric === 'closureDays' ? 'ascending' : 'descending'
  const eligible: { lot: Bi03LotPerformance; value: Bi03RankingValue }[] = []
  const excluded: Bi03RankingExclusion[] = []
  for (const lot of lots) {
    const reason = datasetCompleteness === 'complete' ? resolveBi03Exclusion(lot, metric) : 'dataset_completeness_unproven'
    if (reason === null) eligible.push({ lot, value: rankingValue(lot, metric) })
    else excluded.push({ acquisitionId: lot.acquisitionId, reason })
  }
  const compareValue = (a: Bi03RankingValue, b: Bi03RankingValue): number => {
    const left = a as bigint | number
    const right = b as bigint | number
    const cmp = left < right ? -1 : left > right ? 1 : 0
    return direction === 'descending' ? -cmp : cmp
  }
  eligible.sort(
    (a, b) => compareValue(a.value, b.value) || compareCodepoint(a.lot.acquisitionId, b.lot.acquisitionId),
  )
  const ranked: Bi03RankingEntry[] = eligible.map((entry) => {
    const better = eligible.filter((other) => compareValue(other.value, entry.value) < 0).length
    const tied = eligible
      .filter((other) => compareValue(other.value, entry.value) === 0 && other.lot.acquisitionId !== entry.lot.acquisitionId)
      .map((other) => other.lot.acquisitionId)
      .sort(compareCodepoint)
    return {
      acquisitionId: entry.lot.acquisitionId,
      rank: better + 1,
      isTied: tied.length > 0,
      tiedAcquisitionIds: tied,
      value: entry.value,
      detailRef: entry.lot.acquisitionId,
    }
  })
  return {
    metric,
    direction,
    basis: RANKING_BASIS[metric],
    coverageBasis: metric === 'recoveryDays' ? 'contracted_capital' : null,
    tieBreak: 'shared_rank_then_acquisition_id_codepoint',
    ranked,
    excluded: excluded.sort((a, b) => compareCodepoint(a.acquisitionId, b.acquisitionId)),
  }
}
