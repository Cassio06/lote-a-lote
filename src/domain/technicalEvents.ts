import type {
  ActorSource,
  CurrencyCode,
  InventoryItemEventRecord,
  ItemCondition,
  ItemOperationalStatus,
  MoneyCents,
} from './contracts'
import { MAX_SAFE_CENTS, formatBrlCents, parseBrlInputToCents } from './acquisitions'
import { parseMoneyCents } from './contracts'
import type { CostState } from '../inventory/types'

export type TechnicalRecordKind =
  | 'inspection'
  | 'defect_reported'
  | 'defect_update'
  | 'maintenance_start'
  | 'maintenance_complete'

export type PreSaleCostOrigin = 'pre_sale_testing' | 'pre_sale_maintenance'

export type TestedStatus = 'tested' | 'not_tested' | 'not_evaluated'

export type InspectionResult = 'approved' | 'rejected' | 'inconclusive'

export type PhysicalOpeningState = 'yes' | 'no' | 'not_evaluated'

export type DefectCategory = 'aesthetic' | 'functional' | 'both'

export type DefectSeverity = 'low' | 'medium' | 'high' | 'critical'

export type DefectResolutionAction = 'resolved' | 'reclassified'

export type TechnicalTargetStatus = 'pending_inspection' | 'available' | 'in_maintenance'

export interface ItemCostEntryRecord {
  readonly id: string
  readonly company_id: string
  readonly item_id: string
  readonly source_event_id: string
  readonly cost_origin: PreSaleCostOrigin
  readonly currency_code: CurrencyCode
  readonly amount_cents: MoneyCents
  readonly business_date: string
  readonly description: string
  readonly actor_user_id: string | null
  readonly actor_source: ActorSource
  readonly command_execution_id: string | null
  readonly recorded_at: string
  /** Ciclo da unidade em que o gasto foi lançado (NEG-04). Ausente em dados anteriores: ciclo 1. */
  readonly cycle_number?: number
}

export const TECHNICAL_RECORD_KIND_LABELS: Record<TechnicalRecordKind, string> = {
  inspection: 'Inspeção / teste',
  defect_reported: 'Registro de avaria',
  defect_update: 'Atualização de avaria',
  maintenance_start: 'Início de manutenção',
  maintenance_complete: 'Conclusão de manutenção / reparo',
}

export const PRE_SALE_COST_ORIGIN_LABELS: Record<PreSaleCostOrigin, string> = {
  pre_sale_testing: 'Teste pré-venda',
  pre_sale_maintenance: 'Reparo / manutenção pré-venda',
}

export const TESTED_STATUS_LABELS: Record<TestedStatus, string> = {
  not_evaluated: 'Ainda não avaliado',
  tested: 'Testado',
  not_tested: 'Não testado',
}

export const INSPECTION_RESULT_LABELS: Record<InspectionResult, string> = {
  approved: 'Aprovado',
  rejected: 'Reprovado',
  inconclusive: 'Inconclusivo',
}

export const PHYSICAL_OPENING_LABELS: Record<PhysicalOpeningState, string> = {
  not_evaluated: 'Ainda não avaliado',
  yes: 'Sim (aberto fisicamente)',
  no: 'Não aberto',
}

export const DEFECT_CATEGORY_LABELS: Record<DefectCategory, string> = {
  aesthetic: 'Estética',
  functional: 'Funcional',
  both: 'Estética e funcional',
}

export const DEFECT_SEVERITY_LABELS: Record<DefectSeverity, string> = {
  low: 'Baixa',
  medium: 'Média',
  high: 'Alta',
  critical: 'Crítica',
}

export const DEFECT_RESOLUTION_LABELS: Record<DefectResolutionAction, string> = {
  resolved: 'Resolvida',
  reclassified: 'Reclassificada',
}

export const ELIGIBLE_TECHNICAL_STATUSES: readonly ItemOperationalStatus[] = [
  'pending_inspection',
  'returned_for_inspection',
  'available',
  'in_maintenance',
] as const

export function isEligibleForTechnicalWorkflow(status: ItemOperationalStatus): boolean {
  return ELIGIBLE_TECHNICAL_STATUSES.includes(status)
}

export interface DirectCostDescription {
  readonly value: string
  readonly note: string
  readonly tone: 'normal' | 'muted'
}

/** Distingue ausência de custos diretos (null) de zero declarado (0) e valor positivo. */
export function describeDirectCosts(
  directCostCents: MoneyCents | null,
  entryCount: number,
): DirectCostDescription {
  if (directCostCents === null || entryCount === 0) {
    return {
      value: 'Sem custos diretos',
      note: 'Nenhum gasto pré-venda registrado',
      tone: 'muted',
    }
  }
  if (directCostCents === 0) {
    return {
      value: formatBrlCents(directCostCents),
      note: `Zero declarado (${entryCount} ${entryCount === 1 ? 'registro' : 'registros'})`,
      tone: 'normal',
    }
  }
  return {
    value: formatBrlCents(directCostCents),
    note: `${entryCount} ${entryCount === 1 ? 'lançamento direto pré-venda' : 'lançamentos diretos pré-venda'}`,
    tone: 'normal',
  }
}

export interface TotalUnitCostDescription {
  readonly available: boolean
  readonly value: string
  readonly note: string
  readonly tone: 'normal' | 'attention'
}

/**
 * Custo total = custo atribuído da aquisição + custos diretos pré-venda (D-05).
 * Quando o custo de aquisição está pendente ou desconhecido (allocated_cost_cents === null),
 * o custo total permanece indisponível mesmo que existam custos diretos registrados.
 */
export function describeTotalUnitCost(
  costState: CostState,
  allocatedCostCents: MoneyCents | null,
  directCostCents: MoneyCents | null,
  totalCostCents: MoneyCents | null,
): TotalUnitCostDescription {
  if (allocatedCostCents === null || totalCostCents === null) {
    const baseReason =
      costState === 'pending'
        ? 'Custo de aquisição pendente de alocação'
        : 'Custo de aquisição desconhecido'
    return {
      available: false,
      value: 'Indisponível',
      note:
        directCostCents !== null
          ? `${baseReason} · custos diretos (${formatBrlCents(directCostCents)}) registrados à parte`
          : baseReason,
      tone: 'attention',
    }
  }

  if (directCostCents === null) {
    return {
      available: true,
      value: formatBrlCents(totalCostCents),
      note:
        allocatedCostCents === 0
          ? 'Zero declarado na compra · sem custos diretos'
          : 'Base de aquisição sem custos diretos adicionais',
      tone: 'normal',
    }
  }

  return {
    available: true,
    value: formatBrlCents(totalCostCents),
    note: `Compra ${formatBrlCents(allocatedCostCents)} + diretos ${formatBrlCents(directCostCents)}`,
    tone: 'normal',
  }
}

/**
 * Custo do ciclo vigente (NEG-04). No ciclo 1 vale a regra anterior (custo atribuído + diretos). A partir do
 * ciclo 2 a base é o custo total congelado da venda de origem e só entram gastos diretos do ciclo corrente.
 * Base desconhecida mantém o total indisponível mesmo com gastos diretos registrados.
 */
export function describeCycleUnitCost(
  costState: CostState,
  cycleNumber: number,
  allocatedCostCents: MoneyCents | null,
  cycleBaseCostCents: MoneyCents | null,
  directCostCents: MoneyCents | null,
  totalCostCents: MoneyCents | null,
): TotalUnitCostDescription {
  if (cycleNumber <= 1) {
    return describeTotalUnitCost(costState, allocatedCostCents, directCostCents, totalCostCents)
  }
  if (cycleBaseCostCents === null || totalCostCents === null) {
    const base = 'Custo do ciclo anterior desconhecido'
    return {
      available: false,
      value: 'Indisponível',
      note:
        directCostCents !== null
          ? `${base} · gastos deste ciclo (${formatBrlCents(directCostCents)}) registrados à parte`
          : base,
      tone: 'attention',
    }
  }
  if (directCostCents === null) {
    return {
      available: true,
      value: formatBrlCents(totalCostCents),
      note: 'Custo da venda anterior preservado como base, sem gastos neste ciclo',
      tone: 'normal',
    }
  }
  return {
    available: true,
    value: formatBrlCents(totalCostCents),
    note: `Base do ciclo anterior ${formatBrlCents(cycleBaseCostCents)} + gastos deste ciclo ${formatBrlCents(directCostCents)}`,
    tone: 'normal',
  }
}

/**
 * Após devolução (ciclo 2 em diante) a unidade só passa a disponível por inspeção ou conclusão de
 * manutenção com resultado aprovado. A regra vale para qualquer situação diferente de disponível.
 */
export function requiresApprovedEvaluation(
  cycleNumber: number,
  currentStatus: ItemOperationalStatus,
  targetStatus: TechnicalTargetStatus | null,
): boolean {
  return cycleNumber > 1 && targetStatus === 'available' && currentStatus !== 'available'
}

export function isApprovedEvaluation(
  recordKind: TechnicalRecordKind,
  inspectionResult: InspectionResult | null,
): boolean {
  return (
    (recordKind === 'inspection' || recordKind === 'maintenance_complete') &&
    inspectionResult === 'approved'
  )
}

export type ParseOptionalDirectCostResult =
  | { readonly ok: true; readonly value: MoneyCents | null }
  | { readonly ok: false; readonly error: string }

/**
 * Campo vazio retorna null (sem lançamento de custo).
 * Zero explícito ("0", "0,00") retorna 0 (lançamento com zero declarado).
 */
export function parseOptionalDirectCostInput(raw: string): ParseOptionalDirectCostResult {
  const parsed = parseBrlInputToCents(raw)
  if (!parsed.ok) {
    return parsed
  }
  if (parsed.value !== null && parsed.value > MAX_SAFE_CENTS) {
    return { ok: false, error: 'Valor fora da faixa numérica permitida.' }
  }
  return { ok: true, value: parsed.value }
}

export type ParseOptionalNumberResult =
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false; readonly error: string }

export function parseOptionalDurationMinutes(raw: string): ParseOptionalNumberResult {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { ok: true, value: null }
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: 'Informe a duração do teste em minutos inteiros (ex.: 30).' }
  }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value < 0 || value > 10080) {
    return { ok: false, error: 'A duração deve estar entre 0 e 10.080 minutos.' }
  }
  return { ok: true, value }
}

export function parseOptionalTemperatureCelsius(raw: string): ParseOptionalNumberResult {
  const trimmed = raw.trim().replace(',', '.')
  if (trimmed === '') {
    return { ok: true, value: null }
  }
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return { ok: false, error: 'Informe a temperatura em °C (ex.: 72 ou 72,5).' }
  }
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value < -50 || value > 200) {
    return { ok: false, error: 'A temperatura deve estar entre -50 °C e 200 °C.' }
  }
  return { ok: true, value }
}

export interface DefectUpdateRecord {
  readonly eventId: string
  readonly action: DefectResolutionAction
  readonly category: DefectCategory | null
  readonly severity: DefectSeverity | null
  readonly note: string
  readonly businessDate: string
  readonly recordedAt: string
  readonly actorUserId: string | null
  readonly actorSource: ActorSource
}

export interface TrackedDefect {
  readonly eventId: string
  readonly status: 'open' | 'resolved' | 'reclassified'
  readonly initialCategory: DefectCategory
  readonly initialSeverity: DefectSeverity
  readonly currentCategory: DefectCategory
  readonly currentSeverity: DefectSeverity
  readonly description: string
  readonly pricingImpact: string | null
  readonly businessDate: string
  readonly recordedAt: string
  readonly actorUserId: string | null
  readonly actorSource: ActorSource
  readonly updates: readonly DefectUpdateRecord[]
}

function isDefectCategory(value: unknown): value is DefectCategory {
  return value === 'aesthetic' || value === 'functional' || value === 'both'
}

function isDefectSeverity(value: unknown): value is DefectSeverity {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'critical'
}

function compareEventsAscending(a: InventoryItemEventRecord, b: InventoryItemEventRecord): number {
  const byTime = a.recorded_at.localeCompare(b.recorded_at)
  return byTime !== 0 ? byTime : a.id.localeCompare(b.id)
}

/**
 * Reconstrói a lista de avarias e o estado atual de cada uma a partir dos eventos imutáveis,
 * preservando o registro original e vinculando eventos posteriores via `details.related_event_id`.
 */
export function extractTrackedDefects(
  events: readonly InventoryItemEventRecord[],
): readonly TrackedDefect[] {
  const ascending = [...events].sort(compareEventsAscending)
  const map = new Map<
    string,
    {
      eventId: string
      status: 'open' | 'resolved' | 'reclassified'
      initialCategory: DefectCategory
      initialSeverity: DefectSeverity
      currentCategory: DefectCategory
      currentSeverity: DefectSeverity
      description: string
      pricingImpact: string | null
      businessDate: string
      recordedAt: string
      actorUserId: string | null
      actorSource: ActorSource
      updates: DefectUpdateRecord[]
    }
  >()

  for (const evt of ascending) {
    const kind = evt.details?.kind
    if (kind === 'defect_reported') {
      const cat = evt.details.defect_category
      const sev = evt.details.defect_severity
      const desc =
        typeof evt.details.defect_description === 'string' && evt.details.defect_description.trim()
          ? evt.details.defect_description.trim()
          : evt.summary
      if (!isDefectCategory(cat) || !isDefectSeverity(sev)) {
        continue
      }
      const pricingImpact =
        typeof evt.details.pricing_impact === 'string' && evt.details.pricing_impact.trim()
          ? evt.details.pricing_impact.trim()
          : null
      map.set(evt.id, {
        eventId: evt.id,
        status: 'open',
        initialCategory: cat,
        initialSeverity: sev,
        currentCategory: cat,
        currentSeverity: sev,
        description: desc,
        pricingImpact,
        businessDate: evt.business_date,
        recordedAt: evt.recorded_at,
        actorUserId: evt.actor_user_id,
        actorSource: evt.actor_source,
        updates: [],
      })
    } else if (kind === 'defect_update') {
      const relatedId =
        typeof evt.details.related_event_id === 'string' ? evt.details.related_event_id : null
      const action = evt.details.resolution_action
      if (!relatedId || (action !== 'resolved' && action !== 'reclassified')) {
        continue
      }
      const target = map.get(relatedId)
      if (!target) {
        continue
      }
      const nextCat = isDefectCategory(evt.details.defect_category)
        ? evt.details.defect_category
        : null
      const nextSev = isDefectSeverity(evt.details.defect_severity)
        ? evt.details.defect_severity
        : null
      const note =
        typeof evt.details.resolution_note === 'string' && evt.details.resolution_note.trim()
          ? evt.details.resolution_note.trim()
          : evt.summary

      target.status = action
      if (action === 'reclassified') {
        if (nextCat) target.currentCategory = nextCat
        if (nextSev) target.currentSeverity = nextSev
      }
      target.updates.push({
        eventId: evt.id,
        action,
        category: nextCat,
        severity: nextSev,
        note,
        businessDate: evt.business_date,
        recordedAt: evt.recorded_at,
        actorUserId: evt.actor_user_id,
        actorSource: evt.actor_source,
      })
    }
  }

  return [...map.values()].reverse()
}

export function getTechnicalEventKind(event: InventoryItemEventRecord): TechnicalRecordKind | null {
  const kind = event.details?.kind
  if (
    kind === 'inspection' ||
    kind === 'defect_reported' ||
    kind === 'defect_update' ||
    kind === 'maintenance_start' ||
    kind === 'maintenance_complete'
  ) {
    return kind
  }
  return null
}

export function readEventDirectCostCents(event: InventoryItemEventRecord): MoneyCents | null {
  const raw = event.details?.direct_cost_cents
  if (raw === null || raw === undefined) {
    return null
  }
  if (typeof raw === 'number' || typeof raw === 'string') {
    try {
      return parseMoneyCents(raw)
    } catch {
      return null
    }
  }
  return null
}

export function readEventConditionChange(event: InventoryItemEventRecord): {
  readonly previous: ItemCondition
  readonly next: ItemCondition
} | null {
  const prev = event.details?.previous_condition
  const next = event.details?.new_condition
  if (typeof prev === 'string' && typeof next === 'string' && prev !== next) {
    return {
      previous: prev as ItemCondition,
      next: next as ItemCondition,
    }
  }
  return null
}
