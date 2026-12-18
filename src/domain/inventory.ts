import type { InventoryItemEventRecord, ItemOperationalStatus, MoneyCents } from './contracts'
import {
  MAX_SAFE_CENTS,
  OPERATIONAL_STATUS_LABELS,
  formatBrlCents,
  parseBrlInputToCents,
} from './acquisitions'
import { parseMoneyCents } from './contracts'
import type {
  AgeState,
  CostState,
  CycleBaseCostState,
  DisposalLossState,
  DisposalReasonCode,
  InventoryQuery,
  InventorySort,
  InventoryStatusFilter,
} from '../inventory/types'

/** Situações em que a unidade continua fisicamente em posse da empresa (RF-02). */
export const PHYSICAL_STATUSES: readonly ItemOperationalStatus[] = [
  'pending_inspection',
  'available',
  'reserved',
  'in_maintenance',
  'in_testing',
  'returned_for_inspection',
] as const

/** Situações de saída: ficam fora do estoque físico e do disponível. */
export const EXITED_STATUSES: readonly ItemOperationalStatus[] = [
  'sold',
  'traded',
  'discarded',
  'own_use',
] as const

export const MAX_AGE_DAYS = 36500

export function isPhysicalStatus(status: ItemOperationalStatus): boolean {
  return PHYSICAL_STATUSES.includes(status)
}

export function isAvailableStatus(status: ItemOperationalStatus): boolean {
  return status === 'available'
}

export function isExitedStatus(status: ItemOperationalStatus): boolean {
  return EXITED_STATUSES.includes(status)
}

export const INVENTORY_STATUS_FILTER_OPTIONS: readonly {
  readonly value: InventoryStatusFilter
  readonly label: string
}[] = [
  { value: 'all', label: 'Todas as situações' },
  { value: 'physical', label: 'Estoque físico (em posse)' },
  { value: 'available', label: OPERATIONAL_STATUS_LABELS.available },
  { value: 'pending_inspection', label: OPERATIONAL_STATUS_LABELS.pending_inspection },
  { value: 'reserved', label: OPERATIONAL_STATUS_LABELS.reserved },
  { value: 'in_maintenance', label: OPERATIONAL_STATUS_LABELS.in_maintenance },
  { value: 'in_testing', label: OPERATIONAL_STATUS_LABELS.in_testing },
  { value: 'returned_for_inspection', label: OPERATIONAL_STATUS_LABELS.returned_for_inspection },
  { value: 'sold', label: OPERATIONAL_STATUS_LABELS.sold },
  { value: 'traded', label: OPERATIONAL_STATUS_LABELS.traded },
  { value: 'discarded', label: OPERATIONAL_STATUS_LABELS.discarded },
  { value: 'own_use', label: OPERATIONAL_STATUS_LABELS.own_use },
] as const

const TESTING_SOURCES: readonly ItemOperationalStatus[] = ['available', 'pending_inspection', 'in_maintenance']

export function inventoryStatusTargets(status: ItemOperationalStatus): readonly ItemOperationalStatus[] {
  if (status === 'own_use') return ['available']
  if (status === 'in_testing') return [...TESTING_SOURCES, 'own_use']
  if (TESTING_SOURCES.includes(status)) return ['in_testing', 'own_use']
  return []
}

export const INVENTORY_SORT_OPTIONS: readonly {
  readonly value: InventorySort
  readonly label: string
}[] = [
  { value: 'entry_desc', label: 'Entrada mais recente' },
  { value: 'entry_asc', label: 'Entrada mais antiga' },
  { value: 'sku_asc', label: 'SKU (A a Z)' },
  { value: 'sku_desc', label: 'SKU (Z a A)' },
  { value: 'title_asc', label: 'Título (A a Z)' },
  { value: 'price_asc', label: 'Preço anunciado (menor primeiro)' },
  { value: 'price_desc', label: 'Preço anunciado (maior primeiro)' },
] as const

export const DEFAULT_INVENTORY_QUERY: InventoryQuery = {
  search: '',
  origin: 'all',
  condition: 'all',
  status: 'all',
  ageMode: 'any',
  ageMinDays: null,
  ageMaxDays: null,
  priceMode: 'any',
  priceMinCents: null,
  priceMaxCents: null,
  sort: 'entry_desc',
  page: 0,
}

/** Compara duas consultas de estoque por valor para evitar carregamentos órfãos. */
export function areInventoryQueriesEqual(a: InventoryQuery, b: InventoryQuery): boolean {
  return (
    a.search === b.search &&
    a.origin === b.origin &&
    a.condition === b.condition &&
    a.status === b.status &&
    a.ageMode === b.ageMode &&
    a.ageMinDays === b.ageMinDays &&
    a.ageMaxDays === b.ageMaxDays &&
    a.priceMode === b.priceMode &&
    a.priceMinCents === b.priceMinCents &&
    a.priceMaxCents === b.priceMaxCents &&
    a.sort === b.sort &&
    a.page === b.page
  )
}

/** Conta os filtros ativos (ordenação e página não são filtros). */
export function countActiveInventoryFilters(query: InventoryQuery): number {
  let count = 0
  if (query.search.trim() !== '') count += 1
  if (query.origin !== 'all') count += 1
  if (query.condition !== 'all') count += 1
  if (query.status !== 'all') count += 1
  if (query.ageMode !== 'any') count += 1
  if (query.priceMode !== 'any') count += 1
  return count
}

export const COST_STATE_LABELS: Record<CostState, string> = {
  declared: 'Custo atribuído',
  pending: 'Custo pendente de alocação',
  unknown: 'Custo desconhecido',
}

export interface CostDescription {
  readonly value: string
  readonly note: string
  readonly tone: 'normal' | 'attention'
}

/** Mantém identificáveis custo atribuído, zero declarado, pendente e desconhecido. */
export function describeCost(state: CostState, cents: MoneyCents | null): CostDescription {
  if (state === 'declared' && cents !== null) {
    return {
      value: formatBrlCents(cents),
      note: cents === 0 ? 'Zero declarado' : COST_STATE_LABELS.declared,
      tone: 'normal',
    }
  }
  if (state === 'pending') {
    return { value: 'Pendente', note: COST_STATE_LABELS.pending, tone: 'attention' }
  }
  return { value: 'Desconhecido', note: COST_STATE_LABELS.unknown, tone: 'attention' }
}

export interface PriceDescription {
  readonly value: string
  readonly note: string
  readonly tone: 'normal' | 'attention'
}

/** Preço ausente nunca vira zero; zero declarado é sinalizado como tal. */
export function describeListedPrice(cents: MoneyCents | null): PriceDescription {
  if (cents === null) {
    return { value: 'Sem preço', note: 'Preço anunciado ausente', tone: 'attention' }
  }
  return {
    value: formatBrlCents(cents),
    note: cents === 0 ? 'Zero declarado' : 'Preço anunciado',
    tone: 'normal',
  }
}

export const AGE_UNAVAILABLE_REASONS: Record<Exclude<AgeState, 'known'>, string> = {
  no_entry_date: 'sem data de entrada',
  future_entry_date: 'data de entrada no futuro',
  exit_not_recorded: 'saída sem data registrada',
  invalid_exit_date: 'saída anterior à entrada',
  future_exit_date: 'data de saída no futuro',
}

export interface AgeDescription {
  readonly available: boolean
  readonly value: string
  readonly note: string
}

/** Idade em dias no fuso de negócio; sem data válida mostra "Indisponível" e o motivo. */
export function describeAge(ageDays: number | null, state: AgeState): AgeDescription {
  if (state === 'known' && ageDays !== null) {
    return {
      available: true,
      value: `${ageDays} ${ageDays === 1 ? 'dia' : 'dias'}`,
      note: 'Da data de entrada até hoje ou até a saída registrada',
    }
  }
  const reason = state === 'known' ? 'sem data válida' : AGE_UNAVAILABLE_REASONS[state]
  return { available: false, value: 'Indisponível', note: reason }
}

export type ParseAgeBoundResult =
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false; readonly error: string }

/** Idade em dias inteiros (0 a 36500); vazio significa sem limite. */
export function parseAgeBoundInput(raw: string): ParseAgeBoundResult {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { ok: true, value: null }
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: 'Informe a idade em dias inteiros (ex.: 30).' }
  }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value > MAX_AGE_DAYS) {
    return { ok: false, error: `A idade deve ser no máximo ${MAX_AGE_DAYS} dias.` }
  }
  return { ok: true, value }
}

export type ValidateListedPriceResult =
  | {
      readonly ok: true
      readonly newCents: MoneyCents
      readonly previousCents: MoneyCents | null
      readonly deltaCents: number | null
    }
  | { readonly ok: false; readonly error: string }

/**
 * Valida a entrada textual do novo preço anunciado em reais e devolve centavos exatos.
 * Campo vazio é rejeitado (não existe "remover preço" nesta etapa) e zero explícito é aceito.
 */
export function validateListedPriceInput(
  raw: string,
  currentCents: MoneyCents | null,
): ValidateListedPriceResult {
  const parsed = parseBrlInputToCents(raw)
  if (!parsed.ok) {
    return { ok: false, error: parsed.error }
  }
  if (parsed.value === null) {
    return {
      ok: false,
      error: 'Informe o novo preço anunciado em reais (use 0,00 para zero declarado).',
    }
  }
  if (parsed.value > MAX_SAFE_CENTS) {
    return { ok: false, error: 'Valor fora da faixa numérica permitida.' }
  }
  if (currentCents !== null && parsed.value === currentCents) {
    return { ok: false, error: 'O novo preço é igual ao preço anunciado atual.' }
  }
  return {
    ok: true,
    newCents: parsed.value,
    previousCents: currentCents,
    deltaCents: currentCents === null ? null : parsed.value - currentCents,
  }
}

export function formatPriceDelta(deltaCents: number | null): string {
  if (deltaCents === null) {
    return 'Sem preço anterior para comparar'
  }
  if (deltaCents === 0) {
    return 'Sem diferença'
  }
  const sign = deltaCents > 0 ? '+' : '-'
  return `${sign}${formatBrlCents(parseMoneyCents(Math.abs(deltaCents)))}`
}

export interface PriceHistoryEntry {
  readonly eventId: string
  readonly previousCents: MoneyCents | null
  readonly newCents: MoneyCents
  readonly recordedAt: string
  readonly businessDate: string
  readonly actorUserId: string | null
  readonly actorSource: InventoryItemEventRecord['actor_source']
}

function readExactCents(value: unknown): MoneyCents | null | undefined {
  if (value === null) {
    return null
  }
  if (typeof value === 'number' || typeof value === 'string') {
    try {
      return parseMoneyCents(value)
    } catch {
      return undefined
    }
  }
  return undefined
}

export function isListedPriceChangeEvent(event: InventoryItemEventRecord): boolean {
  return event.event_type === 'adjustment_note' && event.details?.action === 'listed_price_change'
}

function compareEventsAscending(a: InventoryItemEventRecord, b: InventoryItemEventRecord): number {
  const byTime = a.recorded_at.localeCompare(b.recorded_at)
  return byTime !== 0 ? byTime : a.id.localeCompare(b.id)
}

/** Histórico de preço anunciado, do mais recente para o mais antigo, lido dos eventos auditados. */
export function extractPriceHistory(
  events: readonly InventoryItemEventRecord[],
): readonly PriceHistoryEntry[] {
  const entries: PriceHistoryEntry[] = []
  for (const event of [...events].sort(compareEventsAscending)) {
    if (!isListedPriceChangeEvent(event)) {
      continue
    }
    const previous = readExactCents(event.details.previous_listed_price_cents)
    const next = readExactCents(event.details.new_listed_price_cents)
    if (previous === undefined || next === undefined || next === null) {
      continue
    }
    entries.push({
      eventId: event.id,
      previousCents: previous,
      newCents: next,
      recordedAt: event.recorded_at,
      businessDate: event.business_date,
      actorUserId: event.actor_user_id,
      actorSource: event.actor_source,
    })
  }
  return entries.reverse()
}

export interface InventoryCycle {
  readonly number: number
  readonly isCurrent: boolean
  readonly startedAt: string | null
  readonly events: readonly InventoryItemEventRecord[]
}

/** Evento com o ciclo gravado pelo servidor (NEG-04). Linhas antigas ou fixtures podem não trazê-lo. */
type CycleTaggedEvent = InventoryItemEventRecord & { readonly cycle_number?: number | string | null }

function readEventCycleNumber(event: InventoryItemEventRecord): number | null {
  const raw = (event as CycleTaggedEvent).cycle_number
  if (raw === null || raw === undefined) {
    return null
  }
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 1 ? value : null
}

/**
 * Agrupa os eventos em ciclos (RF-02). Quando o servidor informa `cycle_number` em todos os eventos,
 * o ciclo vem dele e saídas anteriores nunca se misturam ao ciclo vigente. Sem esse campo, cada evento
 * `returned` abre um novo ciclo. Sem devoluções registradas há um único ciclo, o atual.
 * Cada ciclo lista seus eventos em ordem decrescente e os ciclos seguem a ordem crescente de número.
 */
export function splitEventsIntoCycles(
  events: readonly InventoryItemEventRecord[],
): readonly InventoryCycle[] {
  const ascending = [...events].sort(compareEventsAscending)
  const numbers = ascending.map(readEventCycleNumber)

  if (ascending.length > 0 && numbers.every((value) => value !== null)) {
    const byCycle = new Map<number, InventoryItemEventRecord[]>()
    ascending.forEach((event, index) => {
      const cycle = numbers[index]!
      const group = byCycle.get(cycle) ?? []
      group.push(event)
      byCycle.set(cycle, group)
    })
    const ordered = [...byCycle.keys()].sort((a, b) => a - b)
    const last = ordered[ordered.length - 1]
    return ordered.map((cycle) => {
      const group = byCycle.get(cycle)!
      return {
        number: cycle,
        isCurrent: cycle === last,
        startedAt: group[0]?.recorded_at ?? null,
        events: [...group].reverse(),
      }
    })
  }

  const groups: InventoryItemEventRecord[][] = [[]]
  for (const event of ascending) {
    if (event.event_type === 'returned' && groups[groups.length - 1]!.length > 0) {
      groups.push([])
    }
    groups[groups.length - 1]!.push(event)
  }
  return groups.map((group, index) => ({
    number: index + 1,
    isCurrent: index === groups.length - 1,
    startedAt: group[0]?.recorded_at ?? null,
    events: [...group].reverse(),
  }))
}

export function describeCycleLabel(cycleNumber: number): string {
  return cycleNumber <= 1 ? 'Ciclo 1 · compra original' : `Ciclo ${cycleNumber} · devolução e revenda`
}

/** Situações em que o servidor aceita descartar a unidade (RF-02, D-14). */
export const DISPOSABLE_STATUSES: readonly ItemOperationalStatus[] = [
  'pending_inspection',
  'available',
  'in_maintenance',
  'returned_for_inspection',
] as const

export function isDisposableStatus(status: ItemOperationalStatus): boolean {
  return DISPOSABLE_STATUSES.includes(status)
}

export const DISPOSAL_NOTE_MAX_LENGTH = 240

export const DISPOSAL_REASON_OPTIONS: readonly {
  readonly value: DisposalReasonCode
  readonly label: string
}[] = [
  { value: 'irreparable_defect', label: 'Defeito sem reparo' },
  { value: 'physical_damage', label: 'Dano físico' },
  { value: 'obsolete', label: 'Obsolescência' },
  { value: 'lost_or_theft', label: 'Perda ou furto' },
  { value: 'other', label: 'Outro motivo (descreva)' },
] as const

export const DISPOSAL_REASON_LABELS: Record<DisposalReasonCode, string> = {
  irreparable_defect: 'Defeito sem reparo',
  physical_damage: 'Dano físico',
  obsolete: 'Obsolescência',
  lost_or_theft: 'Perda ou furto',
  other: 'Outro motivo',
}

export type ValidateDisposalInputResult =
  | {
      readonly ok: true
      readonly reasonCode: DisposalReasonCode
      readonly reasonNote: string | null
    }
  | { readonly ok: false; readonly error: string }

/**
 * Conferência local do formulário de descarte, espelhando o servidor: motivo conhecido, observação de até
 * 240 caracteres (obrigatória em "outro motivo") e data válida, não futura e não anterior à entrada do ciclo.
 */
export function validateDisposalInput(input: {
  readonly reasonCode: string
  readonly reasonNote: string
  readonly disposalDate: string
  readonly today: string
  readonly cycleEntryDate: string | null
}): ValidateDisposalInputResult {
  const reasonCode = DISPOSAL_REASON_OPTIONS.find((option) => option.value === input.reasonCode)?.value
  if (!reasonCode) {
    return { ok: false, error: 'Escolha o motivo do descarte.' }
  }
  const note = input.reasonNote.trim()
  if (note.length > DISPOSAL_NOTE_MAX_LENGTH) {
    return {
      ok: false,
      error: `A observação aceita no máximo ${DISPOSAL_NOTE_MAX_LENGTH} caracteres.`,
    }
  }
  if (reasonCode === 'other' && note === '') {
    return { ok: false, error: 'Descreva o motivo quando escolher "Outro motivo".' }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.disposalDate)) {
    return { ok: false, error: 'Informe a data do descarte.' }
  }
  if (input.disposalDate < '1970-01-01') {
    return { ok: false, error: 'A data do descarte não pode ser anterior a 01/01/1970.' }
  }
  if (input.disposalDate > input.today) {
    return { ok: false, error: 'A data do descarte não pode estar no futuro.' }
  }
  if (input.cycleEntryDate !== null && input.disposalDate < input.cycleEntryDate) {
    return {
      ok: false,
      error: 'A data do descarte não pode ser anterior à entrada do ciclo atual da unidade.',
    }
  }
  return { ok: true, reasonCode, reasonNote: note === '' ? null : note }
}

export interface DisposalLossDescription {
  readonly available: boolean
  readonly value: string
  readonly note: string
  readonly tone: 'normal' | 'attention'
}

/**
 * Perda gerencial do descarte. Custo desconhecido gera perda indisponível (nunca zero) e cobertura parcial;
 * zero apurado é mostrado como zero. O descarte nunca movimenta caixa.
 */
export function describeDisposalLoss(
  lossState: DisposalLossState,
  lossCents: MoneyCents | null,
  costState: CycleBaseCostState,
): DisposalLossDescription {
  if (lossState === 'recognized' && lossCents !== null && costState === 'known') {
    return {
      available: true,
      value: formatBrlCents(lossCents),
      note:
        lossCents === 0
          ? 'Zero apurado · perda gerencial no mês do descarte · sem lançamento de caixa'
          : 'Perda gerencial no mês do descarte · sem lançamento de caixa',
      tone: 'normal',
    }
  }
  return {
    available: false,
    value: 'Indisponível',
    note: 'Custo do ciclo desconhecido · baixa física registrada, perda sem valor apurado · sem lançamento de caixa',
    tone: 'attention',
  }
}

export function describeActor(
  actorUserId: string | null,
  actorSource: InventoryItemEventRecord['actor_source'],
  currentUserId: string,
): string {
  if (actorSource === 'system') {
    return 'Sistema'
  }
  if (actorSource === 'migration') {
    return 'Migração'
  }
  if (actorUserId === null) {
    return 'Autor não registrado'
  }
  if (actorUserId === currentUserId) {
    return 'Você'
  }
  return `Usuário …${actorUserId.slice(-6)}`
}
