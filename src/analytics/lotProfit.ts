import { compareCodepoint } from './bi02Domain'
import { assessBi03Consideration, classifyBi03CashEntries, recoveryDate, resolveContractedComparable } from './bi03Domain'
import type { Bi03ClassifiedCashEntry, Bi03Dataset, Bi03ItemRecord } from './bi03Types'
import { enumerateCompetenceMonths } from './domain'
import type { CompetenceMonthKey, OperationalSaleUnitRecord } from './types'

export type LotProfitGap =
  | 'contracted_amount_missing' | 'opening_cost_unknown' | 'opening_exchange_unresolved'
  | 'cash_attribution_incomplete' | 'expense_payment_unproven'
  | 'reservation_release_unproven' | 'dataset_completeness_unproven'

export interface LotProfitEntry {
  /** `acquisition`: aquisição. `opening_item`: peça da abertura, sem lote. */
  readonly kind: 'acquisition' | 'opening_item'
  readonly id: string
  readonly title: string
  /** `null` quando a meta não é conhecida: fica fora dos meses. */
  readonly goalCents: bigint | null
  readonly recoveredCents: bigint
  readonly remainingCents: bigint | null
  /** Nunca negativo com o lote aberto; negativo no prejuízo confirmado de lote encerrado. */
  readonly profitCents: bigint | null
  /** Primeiro dia em que o recuperado cobriu a meta; `null` se hoje não cobre. */
  readonly paidSince: string | null
  /** Maior data entre saídas e movimentos de recuperação; `null` com o lote aberto. */
  readonly closedOn: string | null
  /** Meta − recuperado, só com o lote encerrado e abaixo da meta. */
  readonly closedLossCents: bigint | null
  /** `false` quando há lacuna: o prejuízo aparece, mas não desconta do mês. */
  readonly closedLossDeducted: boolean
  readonly gaps: readonly LotProfitGap[]
}

export interface LotProfitMonth {
  readonly competenceKey: CompetenceMonthKey
  readonly profitCents: bigint
  readonly partial: boolean
}

export interface LotProfitReport {
  readonly companyId: string
  readonly businessDate: string
  readonly entries: readonly LotProfitEntry[]
  /** Do primeiro mês com movimento de recuperação até o mês atual, sem buracos. */
  readonly months: readonly LotProfitMonth[]
  readonly excludedCount: number
}

interface Account {
  kind: LotProfitEntry['kind']
  id: string
  title: string
  goalCents: bigint | null
  gaps: Set<LotProfitGap>
  items: Bi03ItemRecord[]
  receivable: boolean
  discardedWithoutSale: boolean
  daily: Map<string, bigint>
}

function add(map: Map<string, bigint>, key: string, amount: bigint) {
  map.set(key, (map.get(key) ?? 0n) + amount)
}

type Unit = OperationalSaleUnitRecord
const month = (date: string) => date.slice(0, 7) as CompetenceMonthKey
const positive = (value: bigint) => value > 0n ? value : 0n

/** Maiores restos por linha, antes de agrupar por lote. */
function split(amount: bigint, units: readonly Unit[], adjustments?: Map<string, bigint>) {
  const weighted = units.map(unit => ({
    unit, weight: adjustments ? adjustments.get(unit.saleLineId) ?? 0n : BigInt(unit.chargedAmountCents),
  }))
  const total = weighted.reduce((sum, row) => sum + row.weight, 0n)
  if (total === 0n) return null
  const parts = weighted.map(({ unit, weight }) => ({
    unit, value: amount * weight / total, remainder: amount * weight % total,
  })).sort((a, b) => a.remainder === b.remainder
    ? compareCodepoint(a.unit.saleLineId, b.unit.saleLineId) : a.remainder > b.remainder ? -1 : 1)
  let rest = amount - parts.reduce((sum, row) => sum + row.value, 0n)
  for (const part of parts) {
    if (!rest) break
    part.value++
    rest--
  }
  return parts
}

function accountsFor(dataset: Bi03Dataset, date: string, units: readonly Unit[]) {
  const lots = new Map<string, Account>()
  const opening = new Map<string, Account>()
  function account(kind: Account['kind'], id: string, title: string, goalCents: bigint | null): Account {
    const gaps = new Set<LotProfitGap>()
    if (dataset.readCompleteness !== 'complete' || dataset.readGaps?.length) gaps.add('dataset_completeness_unproven')
    return { kind, id, title, goalCents, gaps, items: [], receivable: false, discardedWithoutSale: false, daily: new Map() }
  }
  for (const acquisition of dataset.acquisitions) {
    if (acquisition.competenceDate > date) continue
    const comparable = resolveContractedComparable(acquisition, assessBi03Consideration(acquisition))
    const lot = account('acquisition', acquisition.acquisitionId, acquisition.title,
      comparable.status === 'available' ? comparable.value : null)
    if (lot.goalCents === null) lot.gaps.add('contracted_amount_missing')
    lots.set(lot.id, lot)
  }
  for (const obligation of dataset.obligations) {
    const lot = lots.get(obligation.originAcquisitionId ?? '')
    if (lot && lot.goalCents !== null && obligation.origin === 'acquisition_freight' && obligation.status !== 'cancelled') {
      lot.goalCents += BigInt(obligation.originalAmountCents)
    }
  }
  for (const commitment of dataset.commitments ?? []) {
    const lot = lots.get(commitment.acquisitionId ?? '')
    if (!lot) continue
    if (commitment.kind === 'direct_cost_payment_unproven') lot.gaps.add('expense_payment_unproven')
    if (lot.goalCents !== null && commitment.kind === 'freight_payment_unproven') lot.goalCents += BigInt(commitment.amountCents)
  }
  const exchanged = new Set((dataset.exchanges ?? []).filter(x => x.exchangeDate <= date)
    .flatMap(x => [...x.deliveredItemIds, ...x.receivedItemIds]))
  const first = new Map<string, Unit>()
  for (const u of units) if (!u.originAcquisitionId && !first.has(u.itemId)) first.set(u.itemId, u)
  const items = new Map(dataset.items.map(i => [i.itemId, i]))
  for (const item of dataset.items) if (item.originAcquisitionId) lots.get(item.originAcquisitionId)?.items.push(item)
  for (const id of new Set([...first.keys(), ...items.keys()])) {
    const item = items.get(id)
    const unit = first.get(id)
    if (!unit && (item?.originAcquisitionId !== null ||
      !['discarded', 'own_use'].includes(item.operationalStatus) || !item.exitDate || item.exitDate > date)) continue
    const exchange = exchanged.has(id) || unit?.originExchangeId || item?.originExchangeId || item?.operationalStatus === 'traded'
    const cost = unit ? unit.allocatedCostCents : item?.carriedCostCents
    const entry = account('opening_item', id, unit?.title ?? item!.title, exchange || cost == null ? null : BigInt(cost))
    if (exchange) entry.gaps.add('opening_exchange_unresolved')
    else if (cost == null) entry.gaps.add('opening_cost_unknown')
    if (item) entry.items.push(item)
    entry.discardedWithoutSale = !unit
    opening.set(id, entry)
  }
  return { lots, opening }
}

function postCash(dataset: Bi03Dataset, date: string, cash: readonly Bi03ClassifiedCashEntry[],
  units: readonly Unit[], { lots, opening }: ReturnType<typeof accountsFor>) {
  const owner = (unit: Unit) => unit.originAcquisitionId ? lots.get(unit.originAcquisitionId) : opening.get(unit.itemId)
  const sales = new Map<string, Unit[]>()
  const byItem = new Map<string, Unit>()
  const outstanding = new Set(dataset.receivables?.filter(r => r.openAmountCents > 0).map(r => r.saleId))
  const openCharges = new Set(dataset.commitments?.filter(c => c.kind === 'sale_charge_open').map(c => c.saleId))
  for (const unit of units) {
    const group = sales.get(unit.saleId) ?? []
    group.push(unit)
    sales.set(unit.saleId, group)
    if (!byItem.has(unit.itemId)) byItem.set(unit.itemId, unit)
    const account = owner(unit)
    if (account && outstanding.has(unit.saleId)) account.receivable = true
    if (openCharges.has(unit.saleId)) account?.gaps.add('expense_payment_unproven')
  }
  const refunds = new Map<string, Map<string, bigint>>()
  for (const adj of dataset.operational.adjustments ?? []) {
    if (adj.effectiveDate > date || !adj.lines?.length) continue
    const weights = refunds.get(adj.saleId) ?? new Map()
    for (const line of adj.lines) add(weights, line.saleLineId, BigInt(line.revenueAdjustmentCents))
    refunds.set(adj.saleId, weights)
  }
  const reservations = new Map(dataset.reservations?.map(r => [r.reservationId, r]))
  const direct = new Map(dataset.operational.cashEntries?.map(e => [e.cashEntryId, e.originItemId]))
  const held = new Map<string, bigint>()
  for (const e of cash) {
    if (recoveryDate(e) === null && e.sourceId) add(held, e.sourceId, e.direction === 'inflow' ? e.amountCents : -e.amountCents)
  }
  for (const e of cash) {
    if (e.role !== 'recovery_inflow' && e.role !== 'recovery_outflow' && e.role !== 'attributable_expense') continue
    const day = recoveryDate(e)
    const source = e.sourceId ?? ''
    if (!day && !held.get(source)) continue
    const reservation = e.origin.startsWith('reservation_') ? reservations.get(source) : undefined
    const lines = reservation ? reservation.itemIds.flatMap(id => byItem.get(id) ?? [])
      : e.origin.startsWith('sale_') ? sales.get(source) ?? [] : []
    const candidates = new Set<Account>()
    for (const id of e.candidateAcquisitionIds) {
      const lot = lots.get(id)
      if (lot) candidates.add(lot)
    }
    for (const line of lines) {
      const account = owner(line)
      if (account) candidates.add(account)
    }
    if (e.origin === 'direct_item_cost' && !candidates.size) {
      const item = opening.get(direct.get(e.cashEntryId) ?? '')
      if (item && !item.discardedWithoutSale) candidates.add(item)
    }
    const gap = (reason: LotProfitGap) => {
      for (const candidate of candidates) {
        candidate.gaps.add(reason)
        add(candidate.daily, day ?? e.effectiveDate, 0n)
      }
    }
    if (!day) {
      gap('reservation_release_unproven')
      continue
    }
    const sign = e.role === 'recovery_inflow' ? 1n : -1n
    const shared = candidates.size > 1 || lines.some(line => !owner(line)) ||
      (reservation && e.status === 'unattributed' && reservation.itemIds.length > lines.length)
    if (!shared) {
      for (const account of candidates) add(account.daily, day, sign * e.amountCents)
      continue
    }
    if (reservation && (reservation.status !== 'converted' || lines.length !== reservation.itemIds.length)) {
      gap('cash_attribution_incomplete')
      continue
    }
    const parts = split(e.amountCents, lines, e.origin === 'sale_refund' ? refunds.get(source) : undefined)
    if (!parts || lines.some(line => !owner(line))) {
      gap('cash_attribution_incomplete')
      continue
    }
    for (const { unit, value } of parts) if (value) add(owner(unit)!.daily, day, sign * value)
  }
}

function settle(account: Account, date: string, changes: Map<string, bigint>): LotProfitEntry {
  const { kind, id, title, goalCents, items, daily, gaps } = account
  const closed = !account.receivable && items.length > 0 && items.every(i =>
    ['sold', 'traded', 'discarded', 'own_use'].includes(i.operationalStatus) && i.exitDate && i.exitDate <= date)
  const closedOn = closed ? [...items.map(i => i.exitDate!), ...daily.keys()].sort().at(-1)! : null
  // Mesmo sem caixa, o encerramento realiza o prejuízo (por exemplo, no descarte).
  if (closedOn) add(daily, closedOn, 0n)
  let recoveredCents = 0n
  let profit = 0n
  let firstCovered: string | null = null
  for (const day of [...daily.keys()].sort()) {
    recoveredCents += daily.get(day)!
    const balance = goalCents === null ? 0n : recoveredCents - goalCents
    if (balance >= 0n) firstCovered ??= day
    const next = day === closedOn && !gaps.size ? balance : positive(balance)
    add(changes, month(day), next - profit)
    profit = next
  }
  const remainingCents = goalCents === null ? null : positive(goalCents - recoveredCents)
  const closedLossCents = closedOn && remainingCents ? remainingCents : null
  return { kind, id, title, goalCents, recoveredCents, remainingCents, profitCents: goalCents === null ? null : profit,
    paidSince: remainingCents === 0n ? firstCovered : null, closedOn, closedLossCents,
    closedLossDeducted: closedLossCents !== null && !gaps.size, gaps: [...gaps].sort() }
}

export function buildLotProfit(dataset: Bi03Dataset, asOfDate: string,
  cash = classifyBi03CashEntries(dataset, asOfDate).entries): LotProfitReport {
  if (dataset.companyId !== dataset.operational.companyId) throw new RangeError('Os fatos operacionais pertencem a outra empresa.')
  const units = dataset.operational.saleUnits.filter(u => u.deliveryDate <= asOfDate)
    .sort((a, b) => compareCodepoint(a.deliveryDate, b.deliveryDate) || compareCodepoint(a.saleLineId, b.saleLineId))
  const accounts = accountsFor(dataset, asOfDate, units)
  postCash(dataset, asOfDate, cash, units, accounts)
  const changes = new Map<string, bigint>()
  const ordered = [...accounts.lots.values(), ...accounts.opening.values()]
    .sort((a, b) => compareCodepoint(a.id, b.id))
  const entries = ordered.map(account => settle(account, asOfDate, changes))
  const partialSince = ordered.filter(a => a.gaps.size).flatMap(a => [...a.daily.keys()]).sort()[0]
  const first = [...changes.keys()].sort()[0]
  const months = first ? enumerateCompetenceMonths(month(first), month(asOfDate)).map(({ competenceKey }) => ({
    competenceKey, profitCents: changes.get(competenceKey) ?? 0n,
    partial: !!partialSince && competenceKey >= month(partialSince),
  })) : []
  return { companyId: dataset.companyId, businessDate: asOfDate, entries, months,
    excludedCount: entries.filter(e => e.goalCents === null).length }
}
