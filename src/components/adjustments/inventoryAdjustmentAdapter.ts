/**
 * Adaptador entre o contrato de Estoque da NEG-04 (`InventoryItemDetail`, ciclos e descarte) e os
 * modelos de visualização dos painéis de peça devolvida e descarte.
 *
 * Não há uma revisão calculada pelo servidor para o descarte: o efeito mostrado é o custo do
 * ciclo vigente já informado pelo detalhe (`totalCostCents`), o mesmo que o servidor reconhece ao
 * gravar. Custo ausente continua ausente: a perda fica sem valor e a cobertura, parcial.
 */
import { OPERATIONAL_STATUS_LABELS, formatIsoDatePtBr, generateIdempotencyKey } from '../../domain/acquisitions'
import type { InventoryItemEventRecord, ItemOperationalStatus } from '../../domain/contracts'
import { DISPOSAL_REASON_LABELS, isDisposableStatus, validateDisposalInput } from '../../domain/inventory'
import type { InventoryItemDetail, InventoryErrorCode, RecordDisposalInput, RecordDisposalResult } from '../../inventory/types'
import { isUncertainInventoryOutcome } from '../../inventory/types'
import { describeDisposalLoss } from '../../domain/inventory'
import type {
  DisposalDraftView,
  DisposalPieceView,
  DisposalReviewView,
  InspectionStatus,
  OperationView,
  ReturnedPieceView,
} from './adjustmentTypes'
import type { PreparedCommand } from './saleAdjustmentAdapter'

const INSPECTION_EVENT_TYPES: readonly InventoryItemEventRecord['event_type'][] = ['inspected', 'maintenance_started', 'maintenance_completed']

function currentCycleNumber(detail: InventoryItemDetail): number {
  return detail.row.cycleNumber ?? 1
}

function currentCycleEntryDate(detail: InventoryItemDetail): string | null {
  return detail.row.cycleEntryDate ?? detail.row.item.entry_date
}

/** Avaliação do ciclo vigente a partir dos eventos técnicos registrados depois da entrada do ciclo. */
function inspectionOf(detail: InventoryItemDetail): ReturnedPieceView['inspection'] {
  const cycleRecordedAt = detail.cycles?.[0]?.recordedAt ?? null
  const events = detail.events
    .filter((event) => INSPECTION_EVENT_TYPES.includes(event.event_type))
    .filter((event) => cycleRecordedAt === null || event.recorded_at >= cycleRecordedAt)
    .sort((a, b) => (a.recorded_at < b.recorded_at ? 1 : a.recorded_at > b.recorded_at ? -1 : 0))
  const latest = events[0]
  if (!latest) return { status: 'not_started' }
  const status: InspectionStatus = latest.event_type === 'maintenance_started' ? 'in_progress' : 'completed'
  return { status, summary: latest.summary, updatedAt: latest.recorded_at }
}

export function toReturnedPieceView(detail: InventoryItemDetail, originalSaleLabel: string): ReturnedPieceView {
  const { row } = detail
  const cycleNumber = currentCycleNumber(detail)
  return {
    itemId: row.item.id,
    label: row.item.title,
    sku: row.item.sku,
    serial: row.item.serial_number,
    cycleNumber,
    status: row.item.operational_status,
    returnedOn: currentCycleEntryDate(detail) ?? '',
    originalSaleCode: originalSaleLabel,
    version: row.item.version,
    inspection: inspectionOf(detail),
    // No ciclo 1 a base é o custo atribuído; depois, o custo congelado da venda de origem.
    baseCostCents: cycleNumber > 1 ? (row.cycleBaseCostCents ?? null) : row.item.allocated_cost_cents,
    cycleDirectCostCents: row.directCostCents ?? null,
    totalCostCents: row.totalCostCents ?? null,
    // A liberação exige avaliação aprovada, registrada pelo fluxo técnico (EST-03).
    canReturnToAvailable: false,
    blockedReason: 'Registre uma avaliação aprovada para liberar a peça. Nenhuma devolução é automática.',
  }
}

export function toDisposalPieceView(detail: InventoryItemDetail): DisposalPieceView {
  const { row } = detail
  return {
    itemId: row.item.id,
    label: row.item.title,
    sku: row.item.sku,
    serial: row.item.serial_number,
    cycleNumber: currentCycleNumber(detail),
    statusLabel: OPERATIONAL_STATUS_LABELS[row.item.operational_status],
    version: row.item.version,
    cycleEntryDate: currentCycleEntryDate(detail),
    remainingCostCents: row.totalCostCents ?? null,
    costNote: row.totalCostCents === undefined || row.totalCostCents === null ? 'Custo do ciclo não apurado' : undefined,
  }
}

export function initialDisposalDraft(businessDate: string): DisposalDraftView {
  return { date: businessDate, reasonCode: '', reasonNote: '' }
}

export interface DisposalPrepareOptions {
  readonly companyId: string
  readonly detail: InventoryItemDetail
  readonly draft: DisposalDraftView
  readonly newKey?: () => string
}

export function prepareDisposal(options: DisposalPrepareOptions): PreparedCommand<DisposalReviewView, RecordDisposalInput> {
  const { companyId, detail, draft, newKey = () => generateIdempotencyKey('neg04-disposal') } = options
  const status: ItemOperationalStatus = detail.row.item.operational_status
  const version = detail.row.item.version
  const fail = (message: string) => ({
    review: { forDraft: draft, baseVersion: version, facts: [], effects: [], blockers: [message], warnings: [], remainingCostCents: null, coverage: 'partial' as const },
    input: null,
  })

  if (!isDisposableStatus(status)) {
    return fail(`Uma peça ${OPERATIONAL_STATUS_LABELS[status].toLowerCase()} não pode ser descartada.`)
  }
  const checked = validateDisposalInput({
    reasonCode: draft.reasonCode,
    reasonNote: draft.reasonNote,
    disposalDate: draft.date,
    today: detail.businessDate,
    cycleEntryDate: currentCycleEntryDate(detail),
  })
  if (!checked.ok) return fail(checked.error)

  const cost = detail.row.totalCostCents ?? null
  const unavailable = cost === null
  const review: DisposalReviewView = {
    forDraft: draft,
    baseVersion: version,
    remainingCostCents: cost,
    coverage: unavailable ? 'partial' : 'complete',
    facts: [
      {
        key: 'loss',
        label: 'Perda gerencial',
        cents: cost,
        emptyLabel: 'Perda sem valor apurado',
        note: 'Sem movimento de caixa',
      },
      { key: 'coverage', label: 'Cobertura do resultado', cents: null, text: unavailable ? 'Parcial' : 'Completa', note: unavailable ? 'Há custo desconhecido nesta baixa' : undefined },
      { key: 'reason', label: 'Motivo', cents: null, text: DISPOSAL_REASON_LABELS[checked.reasonCode] },
    ],
    effects: [
      {
        key: 'disposal-loss',
        kind: 'disposal_loss',
        label: 'Perda gerencial por descarte',
        effectiveDate: draft.date,
        competenceMonth: draft.date.slice(0, 7),
        amountCents: cost,
        cashMovement: 'none',
        note: unavailable
          ? 'A baixa física é registrada, mas o custo é desconhecido: a perda fica sem valor apurado, nunca R$ 0,00.'
          : 'Custo do ciclo reconhecido como perda no mês do descarte. Não há lançamento de caixa.',
      },
    ],
    blockers: [],
    warnings: unavailable ? ['O custo desta peça é desconhecido: o resultado do mês passa a ter cobertura parcial.'] : [],
  }
  const input: RecordDisposalInput = {
    companyId,
    idempotencyKey: newKey(),
    itemId: detail.row.item.id,
    expectedVersion: version,
    disposalDate: draft.date,
    reasonCode: checked.reasonCode,
    reasonNote: checked.reasonNote,
  }
  return { review, input }
}

export function describeDisposalOutcome(result: RecordDisposalResult, recovered: boolean): string {
  const loss = describeDisposalLoss(result.lossState, result.managementLossCents, result.costState)
  const opening = recovered
    ? 'O descarte já estava gravado e foi recuperado sem duplicação'
    : 'Descarte registrado'
  return `${opening} em ${formatIsoDatePtBr(result.disposalDate)} (${DISPOSAL_REASON_LABELS[result.reasonCode]}). Perda gerencial: ${loss.value}. ${loss.note}.`
}

/** Traduz uma recusa do serviço de Estoque para o estado exibido pelo painel. */
export function operationFromInventoryError(code: InventoryErrorCode, message: string): OperationView {
  if (code === 'version_conflict') return { status: 'version_conflict' }
  if (isUncertainInventoryOutcome(code)) return { status: 'uncertain' }
  return { status: 'failed', message }
}
