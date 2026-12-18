/**
 * Modelo de exibição da ALT-01. Funções puras: traduzem o que o `StockAlertsService` devolveu em
 * rótulos, estados e validações de formulário. Nenhuma função recalcula dinheiro: os valores
 * exibidos são os agregados `bigint` do contrato, formatados por `formatBrlCents`.
 */
import {
  ALERT_RESOLUTION_NOTE_MAX_LENGTH,
  DEFAULT_AGING_THRESHOLDS,
  MAX_ALERT_SNOOZE_DAYS,
  STOCK_AGING_AGE_UNAVAILABLE_REASONS,
  normalizeCategoryKey,
  validateAgingThresholds,
  type AgingBand,
  type AgingThresholds,
  type AlertableAgingBand,
  type CategoryAgingPolicyRecord,
  type EvaluateStockAlertsOnOpenResult,
  type MonetaryCoverageAggregate,
  type MonetaryCoverageStatus,
  type StockAlertListItem,
  type StockAlertListQuery,
  type StockAlertResolutionReason,
  type StockAgingAgeState,
} from '../../alerts'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { MAX_AGE_DAYS } from '../../domain/inventory'

export const CATEGORY_MAX_LENGTH = 80

/* ---------- Faixas ---------- */

export interface BandMeta {
  readonly label: string
  /** Classe de selo. Cada faixa tem texto e número de barras, então a cor nunca é o único sinal. */
  readonly className: string
  readonly severity: 0 | 1 | 2 | 3
  readonly rangeHint: string
}

export const BAND_META: Record<AgingBand, BandMeta> = {
  healthy: { label: 'Saudável', className: 'hm-badge-gain', severity: 0, rangeHint: 'até o limite de atenção' },
  attention: { label: 'Atenção', className: 'hm-badge-attention', severity: 1, rangeHint: 'a partir do limite de atenção' },
  stalled: { label: 'Parado', className: 'hm-alt-band-stalled', severity: 2, rangeHint: 'a partir do limite de parado' },
  critical: { label: 'Crítico', className: 'hm-alt-band-critical', severity: 3, rangeHint: 'a partir do limite crítico' },
}

export const ALERT_BANDS_DESC: readonly AlertableAgingBand[] = ['critical', 'stalled', 'attention']

export function describeThresholds(thresholds: AgingThresholds): string {
  return `Atenção ${thresholds.attentionMinDays}+ · Parado ${thresholds.stalledMinDays}+ · Crítico ${thresholds.criticalMinDays}+ dias`
}

/* ---------- Abas de status ---------- */

export type AlertStatusFilter = StockAlertListQuery['status']
export type AlertStatusTabId = Extract<AlertStatusFilter, 'actionable' | 'unread' | 'snoozed' | 'suspended' | 'resolved' | 'all'>

export const STATUS_TABS: readonly {
  readonly id: AlertStatusTabId
  readonly label: string
  readonly hint: string
}[] = [
  { id: 'actionable', label: 'Fila', hint: 'Avisos abertos (não lidos e lidos) que não estão suspensos.' },
  { id: 'unread', label: 'Não lidos', hint: 'Avisos que ninguém marcou como lidos.' },
  { id: 'snoozed', label: 'Adiados', hint: 'Avisos adiados até uma data de negócio.' },
  { id: 'suspended', label: 'Suspensos', hint: 'Unidade reservada ou em manutenção: o aviso volta sozinho quando ela ficar disponível.' },
  { id: 'resolved', label: 'Histórico', hint: 'Avisos resolvidos, com o motivo da resolução.' },
  { id: 'all', label: 'Todos', hint: 'Todos os avisos da empresa, em qualquer estado.' },
]

export function emptyMessageFor(status: AlertStatusTabId, hasFilter: boolean): string {
  if (hasFilter) return 'Nenhum aviso neste recorte. Ajuste a faixa ou a categoria, ou limpe os filtros.'
  switch (status) {
    case 'actionable':
      return 'Nenhum aviso aberto. O estoque físico está dentro dos limites de idade ou todos os avisos foram tratados.'
    case 'unread':
      return 'Nenhum aviso não lido.'
    case 'snoozed':
      return 'Nenhum aviso adiado.'
    case 'suspended':
      return 'Nenhum aviso suspenso por reserva ou manutenção.'
    case 'resolved':
      return 'O histórico ainda não tem avisos resolvidos.'
    case 'all':
      return 'Nenhum aviso foi gerado ainda.'
  }
}

/* ---------- Datas ---------- */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function isoToUtcDay(iso: string): number | null {
  const match = ISO_DATE.exec(iso)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const time = Date.UTC(year, month - 1, day)
  const check = new Date(time)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return Math.floor(time / 86_400_000)
}

/** Soma dias de calendário a uma data de negócio, sem passar pelo fuso do computador. */
export function addDaysToBusinessDate(iso: string, days: number): string {
  const base = isoToUtcDay(iso)
  if (base === null) return iso
  const date = new Date((base + days) * 86_400_000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

export interface SnoozeBounds {
  readonly min: string
  readonly max: string
}

export function snoozeBounds(businessDate: string): SnoozeBounds {
  return { min: addDaysToBusinessDate(businessDate, 1), max: addDaysToBusinessDate(businessDate, MAX_ALERT_SNOOZE_DAYS) }
}

export const SNOOZE_PRESET_DAYS: readonly number[] = [7, 15, 30]

/** Devolve a mensagem de erro do campo ou `null` quando a data cabe na janela do contrato. */
export function validateSnoozeDate(value: string, businessDate: string): string | null {
  const trimmed = value.trim()
  if (trimmed === '') return 'Escolha até quando adiar.'
  if (isoToUtcDay(trimmed) === null) return 'Informe uma data válida.'
  const { min, max } = snoozeBounds(businessDate)
  if (trimmed < min) return `Escolha uma data depois de hoje (a partir de ${formatIsoDatePtBr(min)}).`
  if (trimmed > max) return `O adiamento vai até ${formatIsoDatePtBr(max)} (${MAX_ALERT_SNOOZE_DAYS} dias).`
  return null
}

export function validateResolutionNote(note: string): string | null {
  if (note.trim().length > ALERT_RESOLUTION_NOTE_MAX_LENGTH) {
    return `A observação aceita até ${ALERT_RESOLUTION_NOTE_MAX_LENGTH} caracteres.`
  }
  return null
}

/** Data e hora no fuso da empresa (e não do computador). */
export function formatEvaluatedAt(isoTimestamp: string, timezone: string): string {
  const parsed = new Date(isoTimestamp)
  if (Number.isNaN(parsed.getTime())) return isoTimestamp
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'short', timeStyle: 'short' }
  try {
    return new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: timezone }).format(parsed)
  } catch {
    return new Intl.DateTimeFormat('pt-BR', options).format(parsed)
  }
}

/* ---------- Estado do aviso ---------- */

export const RESOLUTION_SHORT_LABELS: Record<StockAlertResolutionReason, string> = {
  sold: 'Vendida',
  traded_out: 'Saiu em troca',
  discarded: 'Descartada',
  own_use: 'Uso próprio',
  manual: 'Resolvido manualmente',
  superseded_by_higher_band: 'Subiu de faixa',
  superseded_by_new_cycle: 'Novo ciclo',
  superseded_by_policy_change: 'Política alterada',
  reclassified_healthy: 'Voltou a saudável',
}

export type TagTone = 'gain' | 'attention' | 'action' | 'neutral' | 'gap'

export interface AlertTag {
  readonly id: string
  readonly label: string
  readonly tone: TagTone
  readonly description?: string
}

/** Marcas de estado de um aviso. A suspensão é derivada e nunca aparece como resolução. */
export function alertStateTags(item: StockAlertListItem): readonly AlertTag[] {
  const tags: AlertTag[] = []
  if (item.status === 'resolved') {
    tags.push({ id: 'resolved', label: 'Resolvido', tone: 'neutral' })
    return tags
  }
  if (item.status === 'unread') tags.push({ id: 'unread', label: 'Não lido', tone: 'action' })
  if (item.status === 'read') tags.push({ id: 'read', label: 'Lido', tone: 'neutral' })
  if (item.status === 'snoozed') {
    tags.push({
      id: 'snoozed',
      label: item.snoozedUntilBusinessDate ? `Adiado até ${formatIsoDatePtBr(item.snoozedUntilBusinessDate)}` : 'Adiado',
      tone: 'neutral',
    })
  }
  if (item.suspensionReason === 'reserved') {
    tags.push({
      id: 'suspended',
      label: 'Suspenso: reservada',
      tone: 'attention',
      description: 'Derivado do estado atual da unidade. O aviso volta à fila quando ela ficar disponível.',
    })
  }
  if (item.suspensionReason === 'in_maintenance') {
    tags.push({
      id: 'suspended',
      label: item.itemOperationalStatus === 'in_testing' ? 'Suspenso: em teste' : 'Suspenso: em manutenção',
      tone: 'attention',
      description: 'Derivado do estado atual da unidade. O aviso volta à fila quando ela ficar disponível.',
    })
  }
  return tags
}

export function describePolicySnapshot(item: StockAlertListItem): string {
  const { policySnapshot: snapshot } = item
  const origin =
    snapshot.policySource === 'category'
      ? `política da categoria ${snapshot.matchedCategory ?? item.itemCategory}`
      : 'limites padrão'
  return `${describeThresholds(snapshot.thresholds)} (${origin})`
}

/* ---------- Cobertura monetária ---------- */

export type MoneyKind = 'cost' | 'sale'

export interface CoverageDisplay {
  readonly state: MonetaryCoverageStatus
  readonly headline: string
  readonly headlineLabel: string
  readonly badge: string
  readonly badgeClass: string
  readonly detail: string
  /** Unidades sem valor conhecido: uma lacuna, nunca um zero. */
  readonly gapNote: string | null
  /** Unidades com zero declarado: um valor conhecido, separado de lacuna. */
  readonly zeroNote: string | null
}

const KIND_WORDS: Record<MoneyKind, { readonly noun: string; readonly zero: string; readonly missing: string }> = {
  cost: { noun: 'custo', zero: 'custo zero declarado', missing: 'sem custo conhecido' },
  sale: { noun: 'preço anunciado', zero: 'preço zero declarado', missing: 'sem preço anunciado' },
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export function formatBasisPoints(basisPoints: number): string {
  return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(basisPoints / 100)}%`
}

export function describeCoverage(aggregate: MonetaryCoverageAggregate, kind: MoneyKind): CoverageDisplay {
  const words = KIND_WORDS[kind]
  const zeroNote =
    aggregate.declaredZeroItemCount > 0
      ? `${plural(aggregate.declaredZeroItemCount, 'unidade', 'unidades')} com ${words.zero}`
      : null
  const gapNote =
    aggregate.unknownItemCount > 0 ? `${plural(aggregate.unknownItemCount, 'unidade', 'unidades')} ${words.missing}` : null
  const percent = aggregate.coverageBasisPoints === null ? '' : ` (${formatBasisPoints(aggregate.coverageBasisPoints)})`

  switch (aggregate.coverageStatus) {
    case 'empty':
      return {
        state: 'empty',
        headline: '—',
        headlineLabel: 'Sem unidades',
        badge: 'Sem unidades',
        badgeClass: 'hm-alt-neutral',
        detail: 'Nenhuma unidade neste recorte.',
        gapNote: null,
        zeroNote: null,
      }
    case 'complete':
      return {
        state: 'complete',
        headline: formatBrlCents(aggregate.completeTotalCents),
        headlineLabel: 'Total',
        badge: 'Cobertura completa',
        badgeClass: 'hm-badge-gain',
        detail: `${plural(aggregate.knownItemCount, 'unidade', 'unidades')} com ${words.noun} conhecido${percent}`,
        gapNote,
        zeroNote,
      }
    case 'partial':
      return {
        state: 'partial',
        headline: formatBrlCents(aggregate.knownSubtotalCents),
        headlineLabel: 'Subtotal conhecido',
        badge: 'Cobertura parcial',
        badgeClass: 'hm-badge-attention',
        detail: `${aggregate.knownItemCount} de ${plural(aggregate.itemCount, 'unidade', 'unidades')} com ${words.noun} conhecido${percent}. Não é o total do recorte.`,
        gapNote,
        zeroNote,
      }
    case 'unavailable':
      return {
        state: 'unavailable',
        headline: 'Indisponível',
        headlineLabel: 'Sem valor conhecido',
        badge: 'Sem valor conhecido',
        badgeClass: 'hm-alt-gap',
        detail: `Nenhuma das ${plural(aggregate.itemCount, 'unidade', 'unidades')} tem ${words.noun} conhecido.`,
        gapNote,
        zeroNote,
      }
  }
}

export const AGE_REASON_LABELS: Record<Exclude<StockAgingAgeState, 'known'>, string> = {
  ...STOCK_AGING_AGE_UNAVAILABLE_REASONS,
}

/* ---------- Verificação ---------- */

export function describeEvaluation(result: Pick<EvaluateStockAlertsOnOpenResult, 'createdCount' | 'resolvedCount' | 'reopenedCount'>): string {
  const parts = [
    `${plural(result.createdCount, 'aviso novo', 'avisos novos')}`,
    `${plural(result.resolvedCount, 'encerrado', 'encerrados')}`,
    `${plural(result.reopenedCount, 'reaberto', 'reabertos')}`,
  ]
  return parts.join(' · ')
}

/* ---------- Política de categoria ---------- */

export interface PolicyDraft {
  readonly category: string
  readonly attention: string
  readonly stalled: string
  readonly critical: string
  readonly alertOnReserved: boolean
  readonly alertOnInMaintenance: boolean
}

export type PolicyField = 'category' | 'attention' | 'stalled' | 'critical'

export type PolicyErrors = Partial<Record<PolicyField, string>>

export function emptyPolicyDraft(category = ''): PolicyDraft {
  return {
    category,
    attention: String(DEFAULT_AGING_THRESHOLDS.attentionMinDays),
    stalled: String(DEFAULT_AGING_THRESHOLDS.stalledMinDays),
    critical: String(DEFAULT_AGING_THRESHOLDS.criticalMinDays),
    alertOnReserved: false,
    alertOnInMaintenance: false,
  }
}

export function draftFromRecord(record: CategoryAgingPolicyRecord): PolicyDraft {
  return {
    category: record.category,
    attention: String(record.thresholds.attentionMinDays),
    stalled: String(record.thresholds.stalledMinDays),
    critical: String(record.thresholds.criticalMinDays),
    alertOnReserved: record.alertOnReserved,
    alertOnInMaintenance: record.alertOnInMaintenance,
  }
}

export function sameDraft(a: PolicyDraft, b: PolicyDraft): boolean {
  return (
    normalizeCategoryKey(a.category) === normalizeCategoryKey(b.category) &&
    a.attention.trim() === b.attention.trim() &&
    a.stalled.trim() === b.stalled.trim() &&
    a.critical.trim() === b.critical.trim() &&
    a.alertOnReserved === b.alertOnReserved &&
    a.alertOnInMaintenance === b.alertOnInMaintenance
  )
}

function parseDays(value: string): number | null {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) ? parsed : null
}

export interface PolicyValidation {
  readonly errors: PolicyErrors
  readonly thresholds: AgingThresholds | null
  readonly category: string
}

/** Valida o rascunho antes do envio. O serviço e o banco repetem a mesma regra. */
export function validatePolicyDraft(
  draft: PolicyDraft,
  options: { readonly existingCategories?: readonly string[]; readonly isNew: boolean } = { isNew: true },
): PolicyValidation {
  const errors: { -readonly [K in PolicyField]?: string } = {}
  const category = draft.category.trim()
  if (category === '') errors.category = 'Informe a categoria.'
  else if (category.length > CATEGORY_MAX_LENGTH) errors.category = `A categoria aceita até ${CATEGORY_MAX_LENGTH} caracteres.`
  else if (
    options.isNew &&
    (options.existingCategories ?? []).some((existing) => normalizeCategoryKey(existing) === normalizeCategoryKey(category))
  ) {
    errors.category = 'Esta categoria já tem política. Edite a existente.'
  }

  const fields = [
    ['attention', 'Atenção', parseDays(draft.attention)],
    ['stalled', 'Parado', parseDays(draft.stalled)],
    ['critical', 'Crítico', parseDays(draft.critical)],
  ] as const
  for (const [field, label, value] of fields) {
    if (value === null) errors[field] = `${label}: use um número inteiro de dias.`
    else if (value < 1 || value > MAX_AGE_DAYS) errors[field] = `${label}: de 1 a ${MAX_AGE_DAYS} dias.`
  }

  let thresholds: AgingThresholds | null = null
  if (!errors.attention && !errors.stalled && !errors.critical) {
    const candidate: AgingThresholds = {
      attentionMinDays: parseDays(draft.attention)!,
      stalledMinDays: parseDays(draft.stalled)!,
      criticalMinDays: parseDays(draft.critical)!,
    }
    if (candidate.attentionMinDays >= candidate.stalledMinDays) {
      errors.stalled = 'Parado precisa começar depois de Atenção.'
    } else if (candidate.stalledMinDays >= candidate.criticalMinDays) {
      errors.critical = 'Crítico precisa começar depois de Parado.'
    } else {
      try {
        thresholds = validateAgingThresholds(candidate)
      } catch {
        errors.critical = 'Limites inválidos.'
      }
    }
  }
  return { errors, thresholds: Object.keys(errors).length === 0 ? thresholds : null, category }
}

/** Campos que diferem entre o rascunho e a versão atual, para a revisão após conflito. */
export function describeDraftDifferences(
  draft: PolicyDraft,
  record: CategoryAgingPolicyRecord,
): readonly { readonly field: string; readonly mine: string; readonly current: string }[] {
  const current = draftFromRecord(record)
  const yesNo = (value: boolean) => (value ? 'Gera aviso' : 'Suspende o aviso')
  const rows = [
    { field: 'Atenção (dias)', mine: draft.attention.trim(), current: current.attention },
    { field: 'Parado (dias)', mine: draft.stalled.trim(), current: current.stalled },
    { field: 'Crítico (dias)', mine: draft.critical.trim(), current: current.critical },
    { field: 'Unidade reservada', mine: yesNo(draft.alertOnReserved), current: yesNo(current.alertOnReserved) },
    { field: 'Unidade em manutenção', mine: yesNo(draft.alertOnInMaintenance), current: yesNo(current.alertOnInMaintenance) },
  ]
  return rows.filter((row) => row.mine !== row.current)
}

/** Categorias conhecidas, sem repetir o mesmo nome em caixa diferente. */
export function mergeCategories(...lists: readonly (readonly string[])[]): readonly string[] {
  const seen = new Map<string, string>()
  for (const list of lists) {
    for (const value of list) {
      const trimmed = value.trim()
      if (trimmed === '') continue
      const key = normalizeCategoryKey(trimmed)
      if (!seen.has(key)) seen.set(key, trimmed)
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'))
}
