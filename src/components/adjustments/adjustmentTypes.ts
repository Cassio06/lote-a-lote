import type { MoneyCents } from '../../domain/contracts'

/**
 * Modelos de visualização das jornadas de ajuste (NEG-04). São formatos locais de
 * apresentação, não contratos de serviço: a etapa de integração coordenada adapta o
 * contrato TypeScript publicado a estes tipos. Valores e datas de efeito chegam prontos
 * de um resultado de revisão injetado; nada aqui calcula regra financeira.
 *
 * Convenção de dinheiro: `null` é "não apurado" e nunca vira zero. `0` só aparece quando o
 * servidor confirmou zero.
 */

export type LoadView<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'empty'; readonly message?: string }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: T }

export type ReviewView<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly result: T }

/** Estado do envio de uma gravação, informado pelo anfitrião. */
export type OperationView =
  | { readonly status: 'idle' }
  | { readonly status: 'saving' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'version_conflict'; readonly message?: string }
  | { readonly status: 'uncertain'; readonly detail?: string }
  | { readonly status: 'done'; readonly message: string }

export type EffectKind =
  | 'sale_adjustment'
  | 'balance_cancellation'
  | 'cash_refund'
  | 'fee_charge'
  | 'physical_return'
  | 'disposal_loss'

/** Um fato com data e valor próprios, devolvido pela revisão. Valor negativo reduz o resultado. */
export interface EffectLineView {
  readonly key: string
  readonly kind: EffectKind
  readonly label: string
  /** Data efetiva do fato (AAAA-MM-DD). */
  readonly effectiveDate: string | null
  /** Mês de competência (AAAA-MM), quando o fato entra em resultado gerencial. */
  readonly competenceMonth: string | null
  readonly amountCents: MoneyCents | null
  readonly cashMovement: 'none' | 'outflow'
  readonly note?: string
}

/* ---------- Venda original e linhas do kit ---------- */

export type SaleLineState = 'sold' | 'returned' | 'resold'

export interface SaleLineView {
  readonly lineId: string
  readonly unitLabel: string
  readonly sku: string | null
  readonly serial: string | null
  readonly cycleNumber: number
  /** Valor rateado registrado na venda original, em centavos exatos. */
  readonly allocatedPriceCents: MoneyCents | null
  readonly unitCostCents: MoneyCents | null
  readonly state: SaleLineState
  readonly selectable: boolean
  readonly unavailableReason?: string
}

export interface SaleHistoryEntryView {
  readonly key: string
  readonly label: string
  readonly date: string
  readonly amountCents: MoneyCents | null
  readonly note?: string
}

export interface OriginalSaleView {
  readonly saleId: string
  readonly saleCode: string
  readonly saleDate: string
  readonly customerLabel: string | null
  readonly version: number
  readonly chargedAmountCents: MoneyCents
  readonly isKit: boolean
  readonly lines: readonly SaleLineView[]
  /** Eventos já ordenados pelo anfitrião, do mais antigo ao mais recente. */
  readonly history: readonly SaleHistoryEntryView[]
}

/* ---------- Estorno gerencial ---------- */

export interface AdjustmentDraftView {
  readonly reversalDate: string
  readonly includeRefund: boolean
  readonly refundDate: string
  /** Texto digitado em reais; a conversão em centavos é local, só para validar o formato. */
  readonly refundAmount: string
}

export interface AdjustmentReviewView {
  /** Rascunho para o qual a revisão foi calculada. */
  readonly forDraft: AdjustmentDraftView
  readonly saleVersion: number
  readonly affectedLineLabels: readonly string[]
  readonly balanceToCancelCents: MoneyCents | null
  readonly refundCeilingCents: MoneyCents | null
  readonly effectiveRefundCents: MoneyCents | null
  readonly retainedChargesCents: MoneyCents | null
  readonly effects: readonly EffectLineView[]
  readonly blockers: readonly string[]
  readonly warnings: readonly string[]
}

/* ---------- Peça devolvida em avaliação ---------- */

export type PieceStatus = 'returned_for_inspection' | 'available'

export type InspectionStatus = 'not_started' | 'in_progress' | 'completed'

export interface ReturnedPieceView {
  readonly itemId: string
  readonly label: string
  readonly sku: string | null
  readonly serial: string | null
  readonly cycleNumber: number
  readonly status: PieceStatus
  readonly returnedOn: string
  readonly originalSaleCode: string
  readonly version: number
  readonly inspection: {
    readonly status: InspectionStatus
    readonly summary?: string
    readonly updatedAt?: string
  }
  /** Custo herdado da venda original; `null` mantém a base desconhecida. */
  readonly baseCostCents: MoneyCents | null
  /** Gastos diretos do ciclo atual. */
  readonly cycleDirectCostCents: MoneyCents | null
  readonly totalCostCents: MoneyCents | null
  readonly canReturnToAvailable: boolean
  readonly blockedReason?: string
}

/* ---------- Descarte ---------- */

export interface DisposalPieceView {
  readonly itemId: string
  readonly label: string
  readonly sku: string | null
  readonly serial: string | null
  readonly cycleNumber: number
  readonly statusLabel: string
  readonly version: number
  readonly remainingCostCents: MoneyCents | null
  readonly costNote?: string
}

export interface DisposalDraftView {
  readonly date: string
  readonly reason: string
}

export interface DisposalReviewView {
  readonly forDraft: DisposalDraftView
  readonly itemVersion: number
  readonly remainingCostCents: MoneyCents | null
  readonly coverage: 'complete' | 'partial'
  readonly effects: readonly EffectLineView[]
  readonly blockers: readonly string[]
  readonly warnings: readonly string[]
}

/* ---------- Reconciliação ---------- */

export type ReconciliationActivity = 'idle' | 'checking' | 'resending' | 'abandoning'

export interface ReconciliationFactView {
  readonly label: string
  readonly value: string
  readonly note?: string
}
