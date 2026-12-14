import { openingNet, parseOpeningEffects, type OpeningEffects } from './openingEffects'
import { formatBrlCents } from '../domain/acquisitions'
import type { PersistedOpeningState } from '../migration/openingTypes'
import type { CompetenceMonthKey, MetricValue } from './types'
import type { Bi04ReconciledMonthEvaluation } from './bi04Types'

export interface MonthPart {
  count: number
  missing: number
  expenseCount: number
  revenue: bigint | null
  cost: bigint | null
  profit: bigint | null
  expenses: bigint | null
}

export interface LiveMonth {
  month: string
  openingEffects?: OpeningEffects
  history: MonthPart | null
  operation: MonthPart | null
  closed: boolean
  zero: boolean
  attested: boolean
  linked: number
  conflicts: string[]
  events: string[]
}

export interface LiveMonths {
  companyId: string
  opening: Pick<PersistedOpeningState, 'openingId' | 'referenceDate' | 'reviewVersion' | 'serverTimezone' | 'cutoffSemantics'>
  months: LiveMonth[]
}

function requireField(ok: unknown): asserts ok {
  if (!ok) throw new Error('Fotografia mensal inválida')
}

function record(value: unknown): asserts value is Record<string, unknown> {
  requireField(value && typeof value === 'object' && !Array.isArray(value))
}

function count(value: unknown): number {
  requireField(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  return value
}

function cents(value: unknown): bigint | null {
  if (value === null) return null
  requireField(typeof value === 'string' && /^-?\d+$/.test(value))
  return BigInt(value)
}

function parsePart(raw: unknown): MonthPart | null {
  if (raw === null) return null
  record(raw)
  const n = count(raw.count)
  const missing = count(raw.missing)
  const expenseCount = count(raw.expenseCount)
  const expenses = cents(raw.expenses)
  const revenue = cents(raw.revenue)
  const cost = cents(raw.cost)
  const profit = cents(raw.profit)
  requireField(missing <= n && n + expenseCount > 0 && (expenses === null) === (expenseCount === 0))
  requireField((revenue === null) === (n === 0) && (profit === null) === (missing === n))
  requireField((n === 0 ? cost === null : missing > 0 || cost !== null) && (expenses === null || expenses >= 0n))
  return { count: n, missing, expenseCount, expenses, revenue, cost, profit }
}

const kinds = {
  sale: 'Venda', expense: 'Despesa', adjustment: 'Ajuste', disposal: 'Descarte', recovery: 'Recuperação de encargo',
}
function kind(value: unknown) {
  requireField(typeof value === 'string' && Object.hasOwn(kinds, value))
  return kinds[value as keyof typeof kinds]
}

function money(raw: unknown) {
  const value = cents(raw)
  return value === null ? 'sem valor conhecido' : formatBrlCents(value)
}

function parseMonth(raw: unknown): LiveMonth {
  record(raw)
  const { month, closed, zero, attested, details } = raw
  requireField(typeof month === 'string' && typeof closed === 'boolean' && typeof zero === 'boolean' &&
    typeof attested === 'boolean' && Array.isArray(details) && (closed || (!zero && !attested)))
  const conflicts: string[] = []
  const events: string[] = []
  for (const d of details) {
    record(d)
    requireField(typeof d.id === 'string' && d.id)
    if (d.kind === 'pair') {
      requireField(typeof d.historyId === 'string' && typeof d.historyMonth === 'string' && typeof d.operationMonth === 'string')
      conflicts.push(`Vínculo divergente. Histórico ${d.historyMonth} (${d.historyId}) com receita ${money(d.historyRevenue)} e custo ${money(d.historyCost)}. Venda ${d.id} em ${d.operationMonth} com receita ${money(d.operationRevenue)} e custo ${money(d.operationCost)}.`)
    } else if (d.kind === 'event') {
      requireField(typeof d.saleId === 'string' && typeof d.historyId === 'string')
      events.push(`${kind(d.event)} da venda ${d.saleId} vinculada ao histórico ${d.historyId}. Efeito no lucro de ${money(d.profit)}.`)
    } else {
      requireField(d.side === 'history' || d.side === 'operation')
      const cause = d.side === 'history' ? 'no histórico após o corte' : 'no app até o corte'
      conflicts.push(`${kind(d.kind)} ${d.id} ${cause} (${money(d.amount)}).`)
    }
  }
  return { month, closed, zero, attested, linked: count(raw.linked), history: parsePart(raw.history),
    operation: parsePart(raw.operation), openingEffects: parseOpeningEffects(raw.openingEffects), conflicts, events }
}

export function parseLiveMonths(raw: unknown): LiveMonths | null {
  try {
    record(raw)
    const { companyId, opening, months } = raw
    requireField(raw.contractVersion === 'bi04-reconciled-months.v1' && raw.singleSnapshot === true &&
      typeof companyId === 'string' && companyId && Array.isArray(months) && months.length > 0 && months.length <= 120)
    record(opening)
    const { openingId, referenceDate, reviewVersion, serverTimezone, cutoffSemantics } = opening
    requireField(typeof openingId === 'string' && typeof referenceDate === 'string' && typeof reviewVersion === 'string' &&
      typeof serverTimezone === 'string' && cutoffSemantics === 'end_of_day_inclusive')
    return { companyId, opening: { openingId, referenceDate, reviewVersion, serverTimezone, cutoffSemantics },
      months: months.map(parseMonth) }
  } catch {
    return null
  }
}

/**
 * A leitura só vale se vier da mesma abertura confirmada, cobrir exatamente os meses pedidos e
 * respeitar o corte: sem histórico depois dele e sem operação antes dele.
 */
export function verifyLiveMonths(
  liveMonths: LiveMonths | undefined,
  persisted: Pick<PersistedOpeningState, 'openingId' | 'referenceDate' | 'reviewVersion' | 'serverTimezone' | 'cutoffSemantics'>,
  keys: readonly string[],
  cutoffMonth: string,
  cutoffIsMidMonth: boolean,
): liveMonths is LiveMonths {
  const opening = liveMonths?.opening
  return !!liveMonths && !!opening &&
    opening.openingId === persisted.openingId && opening.referenceDate === persisted.referenceDate &&
    opening.reviewVersion === persisted.reviewVersion && opening.serverTimezone === persisted.serverTimezone &&
    opening.cutoffSemantics === persisted.cutoffSemantics && liveMonths.months.length === keys.length &&
    keys.every((key, index) => {
      const entry = liveMonths.months[index]
      return entry?.month === key && !(entry.history && key > cutoffMonth) &&
        !(entry.operation && (key < cutoffMonth || (key === cutoffMonth && !cutoffIsMidMonth)))
    })
}

export const PROVISIONAL_REASON = 'As despesas gerais ainda não têm cobertura atestada para todo o mês.'
export const CHECK_CONFLICTS = 'Confira o histórico em Importação e os lançamentos em Vendas ou Financeiro.'

export function evaluateLiveMonth(key: CompetenceMonthKey, cutoff: CompetenceMonthKey,
  data: LiveMonth | undefined, unsupported: boolean): Bi04ReconciledMonthEvaluation {
  const zone = key < cutoff ? 'before_cutoff' : key === cutoff ? 'straddling_cutoff' : 'after_cutoff'
  const history = data?.history ?? null
  const operation = data?.operation ?? null
  const conflicts = data?.conflicts ?? []
  const blocked = !data || conflicts.length > 0
  const facts = (history?.count ?? 0) + (operation?.count ?? 0)
  const missing = (history?.missing ?? 0) + (operation?.missing ?? 0)
  const zero = data?.zero && !facts
  const amount = (field: 'profit' | 'revenue' | 'cost'): MetricValue<bigint> => {
    if (blocked) return { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' }
    if (zero) return { status: 'available', value: 0n }
    if (!facts) return { status: 'unavailable', value: null, reason: 'no_data' }
    const value = (history?.[field] ?? 0n) + (operation?.[field] ?? 0n)
    if (field !== 'revenue' && missing) {
      if (facts === missing) return { status: 'unavailable', value: null, reason: 'cost_unknown' }
      return { status: 'partial', knownValue: value, knownRecordCount: facts - missing,
        unavailableRecordCount: missing, reason: 'incomplete_cost_coverage' }
    }
    return { status: 'available', value }
  }
  const realizedProfit = amount('profit')
  const expenses = (history?.expenses ?? 0n) + (operation?.expenses ?? 0n)
  const openingEffects = data?.openingEffects
  const adjustment = openingNet(openingEffects) - expenses
  const result: MetricValue<bigint> = realizedProfit.status === 'available'
    ? { status: 'available', value: realizedProfit.value + adjustment }
    : realizedProfit.status === 'partial'
      ? { ...realizedProfit, knownValue: realizedProfit.knownValue + adjustment }
      // Um efeito conhecido sem vendas ainda compõe o resultado provisório.
      // Isso não atesta lucro zero nem habilita o mês para o recorde.
      : openingEffects && !facts && !blocked ? { status: 'available', value: adjustment } : realizedProfit
  return {
    competenceKey: key, zone,
    status: blocked ? 'blocked_by_overlap_or_coverage' : key === cutoff ? 'transition'
      : key < cutoff ? 'history' : 'operational_post_cutoff',
    includedInTotals: !blocked && (facts > 0 || !!zero), isStraddlingCompetence: key === cutoff,
    history, operation, openingEffects, missing, conflicts, events: data?.events ?? [], deduplicatedLinkedCount: data?.linked ?? 0,
    netRevenue: amount('revenue'), recognizedCost: amount('cost'), realizedProfit, result,
    provisional: result.status !== 'unavailable' && (key <= cutoff || !data?.attested || realizedProfit.status === 'unavailable'),
    eligible: !!data?.closed && realizedProfit.status === 'available',
    blockingReasons: unsupported ? ['unsupported_operational_filters_for_legacy']
      : !data ? ['live_read_unavailable'] : conflicts.length ? ['live_conflict'] : [],
  }
}

export function bestClosedMonths(evaluated: readonly Bi04ReconciledMonthEvaluation[]) {
  const bestMonths: CompetenceMonthKey[] = []
  let best: bigint | null = null
  for (const m of evaluated) {
    if (!m.eligible || m.realizedProfit.status !== 'available') continue
    const profit = m.realizedProfit.value
    if (best === null || profit > best) {
      best = profit
      bestMonths.length = 0
    }
    if (profit === best) bestMonths.push(m.competenceKey)
  }
  return bestMonths
}
