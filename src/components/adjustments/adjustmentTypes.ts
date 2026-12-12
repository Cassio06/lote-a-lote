import type { ItemOperationalStatus, MoneyCents } from '../../domain/contracts'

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
  | 'physical_return'
  | 'balance_cancellation'
  | 'cash_refund'
  | 'charge_recovery'
  | 'disposal_loss'

export type CashMovement = 'none' | 'outflow' | 'inflow'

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
  readonly cashMovement: CashMovement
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
  /** Valor cobrado da linha que ainda pode receber contra-receita. */
  readonly remainingAdjustableRevenueCents: MoneyCents | null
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

/* ---------- Comandos pós-venda: revisão compartilhada ---------- */

/** Um número da revisão, já calculado pelo domínio; `null` é "não apurado". */
export interface ReviewFactView {
  readonly key: string
  readonly label: string
  readonly cents: MoneyCents | null
  /** Texto no lugar do valor, para fatos que não são dinheiro (por exemplo, cobertura). */
  readonly text?: string
  readonly note?: string
  /** Texto para `cents === null`; o padrão é "Não apurado". */
  readonly emptyLabel?: string
}

export interface CommandReviewView<TDraft> {
  /** Rascunho para o qual a revisão foi calculada. */
  readonly forDraft: TDraft
  /** Versão da venda sobre a qual a revisão foi feita. */
  readonly baseVersion: number
  readonly facts: readonly ReviewFactView[]
  readonly effects: readonly EffectLineView[]
  readonly blockers: readonly string[]
  readonly warnings: readonly string[]
}

/* ---------- Ajuste de receita e retorno físico ---------- */

export type AdjustmentKindView = 'physical_return' | 'post_sale_discount' | 'receivable_cancellation'

export interface AdjustmentLineView {
  readonly lineId: string
  readonly label: string
  /** Quanto da linha ainda pode receber contra-receita, só para orientar o campo. */
  readonly remainingAdjustableCents: MoneyCents | null
}

export interface AdjustmentDraftView {
  readonly effectiveDate: string
  readonly reason: string
  /** Contra-receita por linha, como digitada em reais. */
  readonly lineRevenue: Readonly<Record<string, string>>
  /** Vazio deixa o servidor aplicar o cancelamento de saldo padrão. */
  readonly cancelReceivable: string
}

export type AdjustmentReviewView = CommandReviewView<AdjustmentDraftView>

/* ---------- Reembolso efetivo ---------- */

export interface RefundSourceView {
  readonly key: string
  readonly label: string
  readonly receivedOn: string | null
  readonly refundableRemainingCents: MoneyCents | null
}

export interface RefundDraftView {
  readonly sourceKey: string
  readonly amount: string
  readonly effectiveDate: string
  readonly paymentMethod: string
  readonly reason: string
}

export type RefundReviewView = CommandReviewView<RefundDraftView>

/* ---------- Recuperação de encargo ---------- */

export interface RecoverableChargeView {
  readonly chargeId: string
  readonly label: string
  readonly recoverableRemainingCents: MoneyCents | null
}

export interface ChargeRecoveryDraftView {
  readonly chargeId: string
  readonly amount: string
  readonly effectiveDate: string
  readonly paymentMethod: string
  readonly creditReference: string
  readonly reason: string
}

export type ChargeRecoveryReviewView = CommandReviewView<ChargeRecoveryDraftView>

/* ---------- Peça devolvida em avaliação ---------- */

export type InspectionStatus = 'not_started' | 'in_progress' | 'completed'

export interface ReturnedPieceView {
  readonly itemId: string
  readonly label: string
  readonly sku: string | null
  readonly serial: string | null
  readonly cycleNumber: number
  readonly status: ItemOperationalStatus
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
  /** Entrada do ciclo atual; a data do descarte não pode ser anterior. */
  readonly cycleEntryDate: string | null
  readonly remainingCostCents: MoneyCents | null
  readonly costNote?: string
}

export interface DisposalDraftView {
  readonly date: string
  /** Código do motivo escolhido; vazio até a pessoa escolher. */
  readonly reasonCode: string
  readonly reasonNote: string
}

export interface DisposalReviewView extends CommandReviewView<DisposalDraftView> {
  readonly remainingCostCents: MoneyCents | null
  readonly coverage: 'complete' | 'partial'
}

/* ---------- Reconciliação ---------- */

export type ReconciliationActivity = 'idle' | 'checking' | 'resending' | 'abandoning'

export interface ReconciliationFactView {
  readonly label: string
  readonly value: string
  readonly note?: string
}
