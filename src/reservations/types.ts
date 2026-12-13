import type {
  ActorSource,
  AggregateMoneyCents,
  CurrencyCode,
  ItemCondition,
  ItemOperationalStatus,
  MoneyCents,
} from '../domain/contracts'
import type { PaymentMethod, ReconciliationStatus } from '../domain/finance'
import type {
  ReservationCloseAction,
  ReservationDepositHandlingStatus,
  ReservationDisplayState,
  ReservationInstallmentStatus,
  ReservationListQuery,
  ReservationPaymentKind,
  ReservationStatus,
} from '../domain/reservations'
import type { InventoryListItem } from '../inventory/types'

/**
 * Contrato compartilhado de integração da NEG-01 (Reservas, sinais e liberação do estoque).
 *
 * Fonte única compartilhada entre backend/integração (`src/reservations/**`, `src/App.tsx`)
 * e interface de reservas (`src/components/reservations/**`).
 */

export type ReservationCommandType =
  | 'create_reservation'
  | 'record_reservation_payment'
  | 'record_reservation_refund'
  | 'close_reservation'

export type ReservationErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'not_found'
  | 'validation'
  | 'item_unavailable'
  | 'version_conflict'
  | 'idempotency_conflict'
  | 'command_abandoned'
  | 'network'
  | 'unknown'

export function isUncertainReservationOutcome(code: ReservationErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

export type ReservationResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: ReservationErrorCode
      readonly message: string
      readonly currentVersion?: number
      readonly conflictingItemIds?: readonly string[]
    }

/**
 * Unidade física vinculada a uma reserva, preservando origem, custo e versão (EST-01..EST-03).
 */
export interface ReservationItemSnapshot {
  readonly reservationItemId: string
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly operationalStatus: ItemOperationalStatus
  readonly itemVersion: number
  readonly originAcquisitionId: string | null
  readonly originAcquisitionTitle: string | null
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly totalCostCents: MoneyCents | null
  readonly listedPriceCents: MoneyCents | null
  readonly reservedAt: string
  readonly releasedAt: string | null
}

/**
 * Unidade legada marcada como `reserved` sem reserva ativa de origem conhecida.
 * Nunca tem reserva presumida; permanece bloqueada e sinalizada até tratamento explícito.
 */
export interface LegacyReservedItemSummary {
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly originAcquisitionId: string | null
  readonly entryDate: string | null
  readonly itemVersion: number
}

/**
 * Parcela prevista da reserva (planejamento e vencimento; nunca movimenta caixa).
 */
export interface ReservationInstallmentItem {
  readonly id: string
  readonly reservationId: string
  readonly sequenceNumber: number
  readonly label: string | null
  readonly dueDate: string
  readonly expectedAmountCents: MoneyCents
  readonly receivedAmountCents: MoneyCents
  readonly remainingAmountCents: MoneyCents
  readonly status: ReservationInstallmentStatus
  readonly isOverdue: boolean
  readonly notes: string | null
}

/**
 * Recebimento efetivo (sinal ou complemento), com movimento único de entrada em `cash_entries`.
 */
export interface ReservationPaymentItem {
  readonly id: string
  readonly reservationId: string
  readonly cashEntryId: string
  readonly installmentId: string | null
  readonly paymentKind: ReservationPaymentKind
  readonly amountCents: MoneyCents
  readonly refundedAmountCents: MoneyCents
  readonly refundableRemainingCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
  readonly notes: string | null
  readonly actorUserId: string | null
  readonly actorSource: ActorSource
  readonly recordedAt: string
}

/**
 * Devolução efetiva vinculada a um recebimento específico, com movimento único de saída em `cash_entries`.
 */
export interface ReservationRefundItem {
  readonly id: string
  readonly reservationId: string
  readonly paymentId: string
  readonly cashEntryId: string
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
  readonly reason: string | null
  readonly notes: string | null
  readonly actorUserId: string | null
  readonly actorSource: ActorSource
  readonly recordedAt: string
}

/**
 * Resumo auditável do tratamento de sinal (devoluções e eventual retenção confirmada).
 */
export interface ReservationDepositResolution {
  readonly handlingStatus: ReservationDepositHandlingStatus
  readonly totalReceivedCents: AggregateMoneyCents
  readonly totalRefundedCents: AggregateMoneyCents
  readonly netReceivedCents: MoneyCents
  readonly retainedAmountCents: MoneyCents
  readonly unsettledBalanceCents: MoneyCents
  readonly retentionConfirmedAt: string | null
  readonly retentionConfirmedBy: string | null
  readonly retentionReason: string | null
}

export interface ReservationSummary {
  readonly id: string
  readonly companyId: string
  readonly status: ReservationStatus
  readonly displayState: ReservationDisplayState
  readonly isExpiredPending: boolean
  readonly version: number
  readonly customerName: string | null
  readonly customerContact: string | null
  readonly currencyCode: CurrencyCode
  readonly agreedAmountCents: MoneyCents
  readonly totalReceivedCents: AggregateMoneyCents
  readonly totalRefundedCents: AggregateMoneyCents
  readonly netReceivedCents: MoneyCents
  readonly retainedAmountCents: MoneyCents
  readonly remainingAgreedCents: MoneyCents
  readonly unsettledDepositCents: MoneyCents
  readonly depositHandlingStatus: ReservationDepositHandlingStatus
  readonly expiresOn: string
  readonly itemCount: number
  readonly itemSkus: readonly string[]
  readonly installmentCount: number
  readonly overdueInstallmentCount: number
  readonly nextDueDate: string | null
  readonly notes: string | null
  readonly closedAt: string | null
  readonly closedAction: ReservationCloseAction | null
  readonly closedReason: string | null
  readonly closedBy: string | null
  readonly convertedSaleId?: string | null
  readonly convertedAt?: string | null
  readonly convertedBy?: string | null
  readonly createdBy: string | null
  readonly recordedAt: string
  readonly updatedAt: string
}

/**
 * Totais globais da empresa para reservas, calculados no servidor com precisão exata
 * (`AggregateMoneyCents` para somas que podem exceder `Number.MAX_SAFE_INTEGER`).
 */
export interface ReservationTotalsSummary {
  readonly totalCount: number
  readonly openCount: number
  readonly expiredPendingCount: number
  readonly convertedCount?: number
  readonly cancelledCount: number
  readonly expiredCount: number
  readonly openAgreedTotalCents: AggregateMoneyCents
  readonly openNetReceivedTotalCents: AggregateMoneyCents
  readonly openRemainingTotalCents: AggregateMoneyCents
  readonly unlinkedLegacyReservedItemCount: number
}

export interface ReservationListPage {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly totals: ReservationTotalsSummary
  readonly filteredTotalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
  readonly items: readonly ReservationSummary[]
  readonly legacyReservedItems: readonly LegacyReservedItemSummary[]
}

export interface ReservationDetail {
  readonly businessDate: string
  readonly timezone: string
  readonly reservation: ReservationSummary
  readonly depositResolution: ReservationDepositResolution
  readonly items: readonly ReservationItemSnapshot[]
  readonly installments: readonly ReservationInstallmentItem[]
  readonly payments: readonly ReservationPaymentItem[]
  readonly refunds: readonly ReservationRefundItem[]
}

/**
 * Consulta paginada de unidades elegíveis (`operational_status = 'available'`),
 * reutilizando `InventoryListItem` da EST-02/EST-03.
 */
export interface EligibleReservationItemsQuery {
  readonly search?: string
  readonly page?: number
  readonly limit?: number
}

export interface EligibleReservationItemsPage {
  readonly businessDate: string
  readonly timezone: string
  readonly items: readonly InventoryListItem[]
  readonly totalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
}

/**
 * Consulta pontual por IDs para seleção direta (ex.: atalho a partir do Estoque),
 * retornando apenas unidades elegíveis (`available`, sem reserva ativa) da empresa
 * e listando explicitamente os IDs não retornados/indisponíveis em `unavailableItemIds`,
 * diferenciando item ausente/indisponível de erro operacional (`ok: false`).
 */
export interface EligibleReservationItemsByIdsResult {
  readonly businessDate: string
  readonly timezone: string
  readonly items: readonly InventoryListItem[]
  readonly unavailableItemIds: readonly string[]
}

export interface CreateReservationItemInput {
  readonly itemId: string
  readonly expectedVersion: number
}

export interface CreateReservationInstallmentInput {
  readonly dueDate: string
  readonly expectedAmountCents: MoneyCents
  readonly label?: string | null
  readonly notes?: string | null
}

export interface CreateReservationInitialPaymentInput {
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod?: PaymentMethod | null
  /**
   * Índice opcional 1-based em `installments`, preenchido apenas quando a pessoa
   * vincula explicitamente o sinal inicial a uma parcela prevista.
   */
  readonly installmentSequence?: number | null
  readonly notes?: string | null
}

export interface CreateReservationInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly items: readonly CreateReservationItemInput[]
  readonly agreedAmountCents: MoneyCents
  /** Data limite inclusiva (ISO `YYYY-MM-DD`) no fuso da empresa. */
  readonly expiresOn: string
  readonly customerName?: string | null
  readonly customerContact?: string | null
  readonly notes?: string | null
  readonly installments?: readonly CreateReservationInstallmentInput[]
  readonly initialPayment?: CreateReservationInitialPaymentInput | null
}

export interface CreateReservationResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly reservationId: string
  readonly status: ReservationStatus
  readonly version: number
  readonly agreedAmountCents: MoneyCents
  readonly expiresOn: string
  readonly itemCount: number
  readonly itemIds: readonly string[]
  readonly initialPaymentId: string | null
  readonly initialCashEntryId: string | null
  readonly initialPaymentCents: MoneyCents | null
  readonly initialPaymentDate: string | null
  readonly recordedAt: string
}

export interface RecordReservationPaymentInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly reservationId: string
  readonly expectedVersion: number
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentKind?: ReservationPaymentKind
  readonly paymentMethod?: PaymentMethod | null
  /** Vincula a uma parcela prevista somente quando selecionada explicitamente. */
  readonly installmentId?: string | null
  readonly notes?: string | null
}

export interface RecordReservationPaymentResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly paymentId: string
  readonly cashEntryId: string
  readonly reservationId: string
  readonly installmentId: string | null
  readonly paymentKind: ReservationPaymentKind
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly totalReceivedCents: AggregateMoneyCents
  readonly totalRefundedCents: AggregateMoneyCents
  readonly netReceivedCents: MoneyCents
  readonly remainingAgreedCents: MoneyCents
  readonly previousVersion: number
  readonly version: number
  readonly recordedAt: string
}

export interface RecordReservationRefundInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly reservationId: string
  readonly expectedVersion: number
  /** Identificador obrigatório do recebimento de origem sendo devolvido (parcial ou integral). */
  readonly paymentId: string
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod?: PaymentMethod | null
  readonly reason?: string | null
  readonly notes?: string | null
}

export interface RecordReservationRefundResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly refundId: string
  readonly cashEntryId: string
  readonly reservationId: string
  readonly paymentId: string
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly paymentRefundedTotalCents: MoneyCents
  readonly paymentRefundableRemainingCents: MoneyCents
  readonly reservationTotalRefundedCents: AggregateMoneyCents
  readonly reservationNetReceivedCents: MoneyCents
  readonly previousVersion: number
  readonly version: number
  readonly recordedAt: string
}

export interface CloseReservationInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly reservationId: string
  readonly expectedVersion: number
  readonly action: ReservationCloseAction
  readonly reason: string
  /**
   * Quando houver saldo líquido de sinal após devoluções, deve cobrir exatamente o
   * saldo pendente (`unsettledBalanceCents`) e vir acompanhado de `retentionReason`.
   */
  readonly retainedAmountCents?: MoneyCents | null
  readonly retentionReason?: string | null
}

export interface CloseReservationResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly reservationId: string
  readonly action: ReservationCloseAction
  readonly status: Exclude<ReservationStatus, 'open' | 'converted'>
  readonly releasedItemIds: readonly string[]
  readonly releasedItemCount: number
  readonly totalReceivedCents: AggregateMoneyCents
  readonly totalRefundedCents: AggregateMoneyCents
  readonly retainedAmountCents: MoneyCents
  readonly depositHandlingStatus: ReservationDepositHandlingStatus
  readonly retentionReason: string | null
  readonly reason: string
  readonly previousVersion: number
  readonly version: number
  readonly closedAt: string
}

export type ReconciledReservationCommand =
  | { readonly status: 'in_progress' }
  | { readonly status: 'not_found' }
  | { readonly status: 'abandoned' }
  | {
      readonly status: 'completed'
      readonly commandType: 'create_reservation'
      readonly result: CreateReservationResult
    }
  | {
      readonly status: 'completed'
      readonly commandType: 'record_reservation_payment'
      readonly result: RecordReservationPaymentResult
    }
  | {
      readonly status: 'completed'
      readonly commandType: 'record_reservation_refund'
      readonly result: RecordReservationRefundResult
    }
  | {
      readonly status: 'completed'
      readonly commandType: 'close_reservation'
      readonly result: CloseReservationResult
    }

export type AbandonedReservationCommand =
  | { readonly outcome: 'abandoned' }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'create_reservation'
      readonly result: CreateReservationResult
    }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'record_reservation_payment'
      readonly result: RecordReservationPaymentResult
    }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'record_reservation_refund'
      readonly result: RecordReservationRefundResult
    }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'close_reservation'
      readonly result: CloseReservationResult
    }

export interface ReservationsService {
  listReservations(
    companyId: string,
    query?: Partial<ReservationListQuery>,
  ): Promise<ReservationResult<ReservationListPage>>
  getReservationDetail(
    companyId: string,
    reservationId: string,
  ): Promise<ReservationResult<ReservationDetail>>
  queryEligibleItems(
    companyId: string,
    query?: EligibleReservationItemsQuery,
  ): Promise<ReservationResult<EligibleReservationItemsPage>>
  getEligibleItemsByIds(
    companyId: string,
    itemIds: readonly string[],
  ): Promise<ReservationResult<EligibleReservationItemsByIdsResult>>
  createReservation(
    input: CreateReservationInput,
  ): Promise<ReservationResult<CreateReservationResult>>
  recordPayment(
    input: RecordReservationPaymentInput,
  ): Promise<ReservationResult<RecordReservationPaymentResult>>
  recordRefund(
    input: RecordReservationRefundInput,
  ): Promise<ReservationResult<RecordReservationRefundResult>>
  closeReservation(
    input: CloseReservationInput,
  ): Promise<ReservationResult<CloseReservationResult>>
  checkCommandResult(
    companyId: string,
    commandType: ReservationCommandType,
    idempotencyKey: string,
  ): Promise<ReservationResult<ReconciledReservationCommand>>
  abandonCommand(
    companyId: string,
    commandType: ReservationCommandType,
    idempotencyKey: string,
  ): Promise<ReservationResult<AbandonedReservationCommand>>
}

/**
 * Assinatura de montagem de `ReservationsSection` (implementada em
 * `src/components/reservations/ReservationsSection.tsx` pelo lead de frontend
 * e ligada ao `App.tsx`, Estoque e Financeiro pelo lead de backend/integração).
 */
export interface ReservationsSectionProps {
  readonly userId: string
  readonly companyId: string
  readonly service: ReservationsService | null
  readonly initialReservationId?: string | null
  readonly initialItemIds?: readonly string[]
  readonly initialView?: 'list' | 'create'
  readonly detailBackLabel?: string
  readonly onDetailBackOverride?: () => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenFinance?: () => void
  readonly onConvertToSale?: (reservationId: string) => void
  readonly onOpenSale?: (saleId: string) => void
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}
