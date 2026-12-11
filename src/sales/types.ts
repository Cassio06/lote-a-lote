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
  ReservationInstallmentItem,
  ReservationItemSnapshot,
  ReservationPaymentItem,
  ReservationRefundItem,
  ReservationSummary,
} from '../reservations/types'
import type { ReservationPaymentKind } from '../domain/reservations'
import type {
  ReservationSaleIneligibilityReason,
  SaleChannel,
  SaleChargeKind,
  SaleChargeSettlementSummaryStatus,
  SaleChargeStatus,
  SaleCostCompleteness,
  SaleInstallmentStatus,
  SaleLineCostOrigin,
  SaleLineCostState,
  SaleListQuery,
  SaleOriginKind,
  SaleReceivableStatus,
  SaleStatus,
  SignedMoneyCents,
} from '../domain/sales'
import type { InventoryListItem } from '../inventory/types'

/**
 * Contrato compartilhado de integração da NEG-02 (Vendas, conversão de reserva vigente,
 * recebíveis, retenção na fonte e liquidação de encargos).
 *
 * Fonte única compartilhada entre backend/integração (`src/sales/**`, `src/App.tsx`,
 * Estoque, Reservas e Financeiro) e interface de vendas (`src/components/sales/**`,
 * implementada por Claude Sonnet 5.5 High).
 */

export type SaleCommandType =
  | 'confirm_sale'
  | 'record_sale_receipt'
  | 'record_sale_charge_settlement'

export type SaleErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'not_found'
  | 'validation'
  | 'item_unavailable'
  | 'reservation_ineligible'
  | 'reservation_expired'
  | 'deposit_exceeds_sale_charged'
  | 'overpayment'
  | 'charge_overpayment'
  | 'version_conflict'
  | 'idempotency_conflict'
  | 'command_abandoned'
  | 'network'
  | 'unknown'

export function isUncertainSaleOutcome(code: SaleErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

export type SaleResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: SaleErrorCode
      readonly message: string
      /** Versão atual da venda ou unidade em caso de `version_conflict`. */
      readonly currentVersion?: number
      /** IDs das unidades indisponíveis ou com versão desatualizada em concorrência. */
      readonly conflictingItemIds?: readonly string[]
      /** Versão atual da reserva em caso de `version_conflict` na conversão. */
      readonly currentReservationVersion?: number
      /** Sinal líquido atual da reserva quando divergir do conferido na revisão. */
      readonly currentNetDepositCents?: MoneyCents
    }

/**
 * Linha imutável de unidade vendida, preservando preços, rateio exato em centavos,
 * origem de aquisição/custo e competência da entrega para consulta e BI-01 (CA-22, CA-50).
 */
export interface SaleLineItem {
  readonly id: string
  readonly saleId: string
  readonly lineOrder: number
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly operationalStatusAfterSale: ItemOperationalStatus
  /** Versão da unidade imediatamente após a saída física de venda. */
  readonly itemVersionAfterSale: number
  /** Vínculo à aquisição de origem para apuração de lucro acumulado por lote/PC (CA-50 / BI-01). */
  readonly originAcquisitionId: string | null
  readonly originExchangeId?: string | null
  readonly originAcquisitionTitle: string | null
  /** Competência da compra de origem, preservada separadamente da competência da entrega. */
  readonly originAcquisitionCompetenceDate: string | null
  readonly itemEntryDate: string | null
  /** Preço anunciado vigente no momento da venda (referência histórica; `null` = não informado). */
  readonly listedPriceCents: MoneyCents | null
  readonly grossAmountCents: MoneyCents
  readonly discountAmountCents: MoneyCents
  readonly chargedAmountCents: MoneyCents
  readonly feeAmountCents: MoneyCents
  readonly sellerFreightAmountCents: MoneyCents
  readonly allocatedChargesCents: MoneyCents
  readonly netRevenueAmountCents: SignedMoneyCents
  readonly costState: SaleLineCostState
  readonly costOrigin: SaleLineCostOrigin
  /** Custo-base atribuído vigente no momento da venda (`null` = desconhecido/pendente; `0` = zero confirmado). */
  readonly allocatedCostCents: MoneyCents | null
  /** Soma dos custos diretos pré-venda (EST-03) vigentes no momento da venda. */
  readonly directCostCents: MoneyCents
  readonly directCostEntryCount: number
  /** `null` quando `allocatedCostCents === null`; nunca preenchido com zero fictício. */
  readonly totalCostCents: MoneyCents | null
  /** `null` quando `totalCostCents === null`; admite prejuízo negativo quando conhecido. */
  readonly profitCents: SignedMoneyCents | null
  readonly deliveryDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
}

/**
 * Resumo da reserva vigente consumida na conversão em venda.
 * Preserva o histórico de NEG-01 e expõe totais brutos exatos em `AggregateMoneyCents`.
 */
export interface SaleConversionSourceSummary {
  readonly reservationId: string
  readonly reservationVersionBeforeConversion: number
  readonly reservationVersionAfterConversion: number
  readonly reservationExpiresOn: string
  readonly reservationAgreedAmountCents: MoneyCents
  readonly reservationTotalReceivedCents: AggregateMoneyCents
  readonly reservationTotalRefundedCents: AggregateMoneyCents
  readonly reservationNetDepositCents: MoneyCents
  readonly convertedAt: string
}

/**
 * Referência a um recibo já registrado na reserva convertida (NEG-01),
 * conservando `cashEntryId` e `effectiveDate` originais sem duplicar caixa.
 */
export interface SaleCarriedReservationPayment {
  readonly reservationPaymentId: string
  readonly reservationId: string
  readonly cashEntryId: string
  readonly paymentKind: ReservationPaymentKind
  readonly effectiveDate: string
  readonly originalAmountCents: MoneyCents
  readonly refundedAmountCents: MoneyCents
  readonly netAppliedCents: MoneyCents
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
  readonly notes: string | null
  readonly recordedAt: string
}

/**
 * Parcela prevista do recebível da venda (planejamento e vencimento; nunca gera caixa).
 */
export interface SaleReceivableInstallmentItem {
  readonly id: string
  readonly saleId: string
  readonly sequenceNumber: number
  readonly label: string | null
  readonly dueDate: string
  readonly expectedAmountCents: MoneyCents
  readonly receivedAmountCents: MoneyCents
  readonly remainingAmountCents: MoneyCents
  readonly status: SaleInstallmentStatus
  readonly isOverdue: boolean
  readonly notes: string | null
}

/**
 * Recebimento efetivo da venda.
 * Quando há retenção na fonte (`withheldFeeCents` e/ou `withheldFreightCents` > 0):
 * - `grossAmountCents` abate o recebível do cliente;
 * - as retenções liquidam a parcela correspondente dos encargos da venda;
 * - `netCashInflowCents = gross - withheldFee - withheldFreight` é a entrada líquida real
 *   em `cash_entries` (`cashEntryId` único quando `netCashInflowCents > 0`, sem caixa duplicado).
 */
export interface SaleReceiptItem {
  readonly id: string
  readonly saleId: string
  readonly cashEntryId: string | null
  readonly installmentId: string | null
  readonly grossAmountCents: MoneyCents
  readonly withheldFeeCents: MoneyCents
  readonly withheldFeeChargeId: string | null
  readonly withheldFreightCents: MoneyCents
  readonly withheldFreightChargeId: string | null
  readonly netCashInflowCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
  readonly notes: string | null
  readonly actorUserId: string | null
  readonly actorSource: ActorSource
  readonly recordedAt: string
}

/**
 * Encargo suportado pelo negócio na venda (`sale_fee` ou `seller_freight`),
 * conciliando retenções na fonte e liquidações em separado para evitar dupla cobrança.
 */
export interface SaleChargeSummary {
  readonly id: string
  readonly saleId: string
  readonly chargeKind: SaleChargeKind
  readonly description: string
  readonly counterpartyName: string | null
  readonly dueDate: string | null
  readonly originalAmountCents: MoneyCents
  readonly withheldAmountCents: MoneyCents
  readonly paidSeparatelyCents: MoneyCents
  readonly settledAmountCents: MoneyCents
  readonly remainingAmountCents: MoneyCents
  readonly status: SaleChargeStatus
  readonly isOverdue: boolean
  readonly settlementCount: number
}

/**
 * Liquidação efetiva em separado de um encargo da venda, com movimento único de saída
 * em `cash_entries` (`sale_fee_settlement` ou `sale_freight_settlement`).
 */
export interface SaleChargeSettlementItem {
  readonly id: string
  readonly saleId: string
  readonly chargeId: string
  readonly chargeKind: SaleChargeKind
  readonly cashEntryId: string
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
  readonly notes: string | null
  readonly actorUserId: string | null
  readonly actorSource: ActorSource
  readonly recordedAt: string
}

export interface SaleSummary {
  readonly id: string
  readonly companyId: string
  readonly status: SaleStatus
  readonly originKind: SaleOriginKind
  readonly originReservationId: string | null
  readonly version: number
  readonly deliveryDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly customerName: string | null
  readonly customerContact: string | null
  readonly salesChannel: SaleChannel | null
  readonly salesChannelNote: string | null
  readonly currencyCode: CurrencyCode
  readonly grossAmountCents: MoneyCents
  readonly discountAmountCents: MoneyCents
  readonly chargedAmountCents: MoneyCents
  readonly feeAmountCents: MoneyCents
  readonly sellerFreightAmountCents: MoneyCents
  readonly totalChargesCents: MoneyCents
  readonly netRevenueAmountCents: SignedMoneyCents
  readonly costCompleteness: SaleCostCompleteness
  readonly knownCostItemCount: number
  readonly unknownCostItemCount: number
  /** `null` quando qualquer unidade da venda possui custo desconhecido. */
  readonly totalCostCents: MoneyCents | null
  /** `null` quando `totalCostCents === null`; admite valor negativo em prejuízo. */
  readonly profitCents: SignedMoneyCents | null
  /** Sinal líquido reaproveitado de reserva convertida (sem novo caixa na conversão). */
  readonly carriedReservationDepositCents: MoneyCents
  /** Soma bruta dos recebimentos registrados diretamente na venda. */
  readonly directReceiptsGrossCents: MoneyCents
  /** Soma líquida de caixa gerada pelos recebimentos registrados diretamente na venda. */
  readonly directReceiptsNetCashCents: MoneyCents
  /** `carriedReservationDepositCents + directReceiptsGrossCents`. */
  readonly totalReceivableSettledCents: MoneyCents
  readonly receivableRemainingCents: MoneyCents
  readonly receivableStatus: SaleReceivableStatus
  readonly chargesWithheldTotalCents: MoneyCents
  readonly chargesPaidSeparatelyTotalCents: MoneyCents
  readonly chargesRemainingTotalCents: MoneyCents
  readonly chargeSettlementStatus: SaleChargeSettlementSummaryStatus
  /** Entradas líquidas acumuladas (`carriedReservationDepositCents + directReceiptsNetCashCents`). */
  readonly totalCashCollectedCents: MoneyCents
  /** Efeito líquido real no caixa (`totalCashCollectedCents - chargesPaidSeparatelyTotalCents`). */
  readonly netCashEffectCents: SignedMoneyCents
  readonly itemCount: number
  readonly itemSkus: readonly string[]
  readonly installmentCount: number
  readonly overdueInstallmentCount: number
  readonly nextDueDate: string | null
  readonly notes: string | null
  readonly createdBy: string | null
  readonly recordedAt: string
  readonly updatedAt: string
}

/**
 * Totais exatos calculados no servidor sobre o recorte ou empresa, usando `AggregateMoneyCents`
 * (`bigint`) para evitar perda de precisão em grandes volumes acumulados.
 */
export interface SaleTotalsSummary {
  readonly totalCount: number
  readonly directCount: number
  readonly reservationConversionCount: number
  readonly openReceivableCount: number
  readonly partiallyReceivedCount: number
  readonly receivedCount: number
  readonly overdueReceivableCount: number
  readonly pendingChargeCount: number
  readonly completeCostSaleCount: number
  readonly incompleteCostSaleCount: number
  readonly grossTotalCents: AggregateMoneyCents
  readonly discountTotalCents: AggregateMoneyCents
  readonly chargedTotalCents: AggregateMoneyCents
  readonly feeTotalCents: AggregateMoneyCents
  readonly sellerFreightTotalCents: AggregateMoneyCents
  readonly netRevenueTotalCents: AggregateMoneyCents
  /** Soma do lucro somente das vendas com `costCompleteness === 'complete'`. */
  readonly knownProfitTotalCents: AggregateMoneyCents
  readonly receivableRemainingTotalCents: AggregateMoneyCents
  readonly chargeRemainingTotalCents: AggregateMoneyCents
}

export interface SaleListPage {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly totals: SaleTotalsSummary
  readonly filteredTotalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
  readonly items: readonly SaleSummary[]
}

export interface SaleDetail {
  readonly businessDate: string
  readonly timezone: string
  readonly sale: SaleSummary
  readonly lines: readonly SaleLineItem[]
  readonly conversionSource: SaleConversionSourceSummary | null
  readonly carriedReservationPayments: readonly SaleCarriedReservationPayment[]
  readonly installments: readonly SaleReceivableInstallmentItem[]
  readonly receipts: readonly SaleReceiptItem[]
  readonly charges: readonly SaleChargeSummary[]
  readonly chargeSettlements: readonly SaleChargeSettlementItem[]
}

/**
 * Consulta paginada de unidades elegíveis para venda direta (`operational_status = 'available'`),
 * reutilizando `InventoryListItem` da EST-02/EST-03.
 */
export interface EligibleSaleItemsQuery {
  readonly search?: string
  readonly page?: number
  readonly limit?: number
}

export interface EligibleSaleItemsPage {
  readonly businessDate: string
  readonly timezone: string
  readonly items: readonly InventoryListItem[]
  readonly totalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
}

/**
 * Consulta pontual por IDs para seleção direta a partir do Estoque ("Vender unidade"),
 * diferenciando itens inelegíveis (`unavailableItemIds`) de erro operacional (`ok: false`).
 */
export interface EligibleSaleItemsByIdsResult {
  readonly businessDate: string
  readonly timezone: string
  readonly items: readonly InventoryListItem[]
  readonly unavailableItemIds: readonly string[]
}

/**
 * Consulta paginada de reservas vigentes e abertas elegíveis para conversão integral em venda
 * (`status = 'open'` e `expiresOn >= businessDate` no fuso da empresa).
 */
export interface EligibleSaleReservationsQuery {
  readonly search?: string
  readonly page?: number
  readonly limit?: number
}

export interface EligibleSaleReservationSummary {
  readonly reservationId: string
  readonly version: number
  readonly expiresOn: string
  readonly customerName: string | null
  readonly customerContact: string | null
  readonly agreedAmountCents: MoneyCents
  readonly totalReceivedCents: AggregateMoneyCents
  readonly totalRefundedCents: AggregateMoneyCents
  readonly netDepositCents: MoneyCents
  readonly itemCount: number
  readonly itemSkus: readonly string[]
  readonly paymentCount: number
  readonly notes: string | null
  readonly recordedAt: string
}

export interface EligibleSaleReservationsPage {
  readonly businessDate: string
  readonly timezone: string
  readonly items: readonly EligibleSaleReservationSummary[]
  readonly totalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
}

/**
 * Snapshot completo de uma reserva para revisão e conversão em venda.
 * Reutiliza diretamente os contratos de `NEG-01` (`ReservationSummary`, `ReservationItemSnapshot`,
 * `ReservationPaymentItem`, `ReservationRefundItem`, `ReservationInstallmentItem`).
 */
export interface EligibleSaleReservationDetail {
  readonly businessDate: string
  readonly timezone: string
  readonly isEligibleForConversion: boolean
  readonly ineligibilityReason: ReservationSaleIneligibilityReason | null
  readonly reservation: ReservationSummary
  readonly items: readonly ReservationItemSnapshot[]
  readonly payments: readonly ReservationPaymentItem[]
  readonly refunds: readonly ReservationRefundItem[]
  readonly installments: readonly ReservationInstallmentItem[]
  readonly carriedPayments: readonly SaleCarriedReservationPayment[]
}

/**
 * Unidade incluída na confirmação da venda, com versão revisada e valor bruto atribuído.
 * Desconto, taxa e frete por item são opcionais: quando omitidos em todas as linhas,
 * o servidor aplica rateio proporcional determinístico (maior resto por ordem das linhas).
 */
export interface ConfirmSaleItemInput {
  readonly itemId: string
  readonly expectedVersion: number
  readonly grossAmountCents: MoneyCents
  readonly discountAmountCents?: MoneyCents | null
  readonly feeAmountCents?: MoneyCents | null
  readonly sellerFreightAmountCents?: MoneyCents | null
}

export interface CreateSaleInstallmentInput {
  readonly dueDate: string
  readonly expectedAmountCents: MoneyCents
  readonly label?: string | null
  readonly notes?: string | null
}

export interface ConfirmSaleInitialReceiptInput {
  readonly grossAmountCents: MoneyCents
  readonly effectiveDate: string
  readonly withheldFeeCents?: MoneyCents
  readonly withheldFreightCents?: MoneyCents
  readonly paymentMethod?: PaymentMethod | null
  /**
   * Índice opcional 1-based em `installments`, preenchido apenas quando a pessoa
   * vincula explicitamente o recebimento inicial a uma parcela prevista.
   */
  readonly installmentSequence?: number | null
  readonly notes?: string | null
}

export interface ConfirmSaleInitialChargeSettlementInput {
  readonly chargeKind: SaleChargeKind
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod?: PaymentMethod | null
  readonly notes?: string | null
}

interface ConfirmSaleBaseInput {
  readonly companyId: string
  readonly idempotencyKey: string
  /** Data efetiva de entrega/saída (ISO `YYYY-MM-DD`); define o mês de competência da venda. */
  readonly deliveryDate: string
  readonly items: readonly ConfirmSaleItemInput[]
  readonly discountAmountCents?: MoneyCents
  readonly feeAmountCents?: MoneyCents
  readonly feeCounterpartyName?: string | null
  readonly feeDueDate?: string | null
  readonly sellerFreightAmountCents?: MoneyCents
  readonly sellerFreightCounterpartyName?: string | null
  readonly sellerFreightDueDate?: string | null
  readonly customerName?: string | null
  readonly customerContact?: string | null
  readonly salesChannel?: SaleChannel | null
  readonly salesChannelNote?: string | null
  readonly notes?: string | null
  readonly installments?: readonly CreateSaleInstallmentInput[]
  readonly initialReceipt?: ConfirmSaleInitialReceiptInput | null
  readonly initialChargeSettlements?: readonly ConfirmSaleInitialChargeSettlementInput[]
}

export interface ConfirmDirectSaleInput extends ConfirmSaleBaseInput {
  readonly originKind: 'direct'
}

export interface ConfirmReservationSaleInput extends ConfirmSaleBaseInput {
  readonly originKind: 'reservation_conversion'
  readonly reservationId: string
  /** Versão da reserva conferida na revisão (trava otimista contra alteração concorrente). */
  readonly expectedReservationVersion: number
  /** Sinal líquido (recebido - devolvido) conferido na revisão antes da conversão. */
  readonly expectedNetDepositCents: MoneyCents
}

export type ConfirmSaleInput = ConfirmDirectSaleInput | ConfirmReservationSaleInput

export interface ConfirmSaleResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly saleId: string
  readonly originKind: SaleOriginKind
  readonly originReservationId: string | null
  readonly status: SaleStatus
  readonly version: number
  readonly deliveryDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly itemCount: number
  readonly itemIds: readonly string[]
  readonly grossAmountCents: MoneyCents
  readonly discountAmountCents: MoneyCents
  readonly chargedAmountCents: MoneyCents
  readonly feeAmountCents: MoneyCents
  readonly sellerFreightAmountCents: MoneyCents
  readonly netRevenueAmountCents: SignedMoneyCents
  readonly costCompleteness: SaleCostCompleteness
  readonly totalCostCents: MoneyCents | null
  readonly profitCents: SignedMoneyCents | null
  readonly carriedReservationDepositCents: MoneyCents
  readonly carriedReservationPaymentCount: number
  readonly initialReceiptId: string | null
  readonly initialReceiptCashEntryId: string | null
  readonly initialReceiptGrossCents: MoneyCents | null
  readonly initialReceiptNetCashCents: MoneyCents | null
  readonly initialChargeSettlementIds: readonly string[]
  readonly receivableRemainingCents: MoneyCents
  readonly receivableStatus: SaleReceivableStatus
  readonly chargesRemainingTotalCents: MoneyCents
  readonly chargeSettlementStatus: SaleChargeSettlementSummaryStatus
  readonly recordedAt: string
}

export interface RecordSaleReceiptInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly saleId: string
  readonly expectedVersion: number
  /** Valor bruto pago pelo cliente que abate o saldo do recebível. */
  readonly grossAmountCents: MoneyCents
  /** Data efetiva de entrada no caixa (ISO `YYYY-MM-DD`). */
  readonly effectiveDate: string
  /** Parcela da taxa da venda retida na fonte neste recebimento (default `0`). */
  readonly withheldFeeCents?: MoneyCents
  /** Parcela do frete suportado retida na fonte neste recebimento (default `0`). */
  readonly withheldFreightCents?: MoneyCents
  readonly paymentMethod?: PaymentMethod | null
  /** Vincula a uma parcela prevista somente quando selecionada explicitamente. */
  readonly installmentId?: string | null
  readonly notes?: string | null
}

export interface RecordSaleReceiptResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly receiptId: string
  readonly cashEntryId: string | null
  readonly saleId: string
  readonly installmentId: string | null
  readonly grossAmountCents: MoneyCents
  readonly withheldFeeCents: MoneyCents
  readonly withheldFreightCents: MoneyCents
  readonly netCashInflowCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly totalReceivableSettledCents: MoneyCents
  readonly receivableRemainingCents: MoneyCents
  readonly receivableStatus: SaleReceivableStatus
  readonly chargesRemainingTotalCents: MoneyCents
  readonly chargeSettlementStatus: SaleChargeSettlementSummaryStatus
  readonly previousVersion: number
  readonly version: number
  readonly recordedAt: string
}

export interface RecordSaleChargeSettlementInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly saleId: string
  readonly expectedVersion: number
  readonly chargeId: string
  readonly amountCents: MoneyCents
  /** Data efetiva da saída de caixa (ISO `YYYY-MM-DD`). */
  readonly effectiveDate: string
  readonly paymentMethod?: PaymentMethod | null
  readonly notes?: string | null
}

export interface RecordSaleChargeSettlementResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly settlementId: string
  readonly cashEntryId: string
  readonly saleId: string
  readonly chargeId: string
  readonly chargeKind: SaleChargeKind
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly chargeSettledTotalCents: MoneyCents
  readonly chargeRemainingCents: MoneyCents
  readonly chargeStatus: SaleChargeStatus
  readonly saleChargesRemainingTotalCents: MoneyCents
  readonly saleChargeSettlementStatus: SaleChargeSettlementSummaryStatus
  readonly previousVersion: number
  readonly version: number
  readonly recordedAt: string
}

export type ReconciledSaleCommand =
  | { readonly status: 'in_progress' }
  | { readonly status: 'not_found' }
  | { readonly status: 'abandoned' }
  | {
      readonly status: 'completed'
      readonly commandType: 'confirm_sale'
      readonly result: ConfirmSaleResult
    }
  | {
      readonly status: 'completed'
      readonly commandType: 'record_sale_receipt'
      readonly result: RecordSaleReceiptResult
    }
  | {
      readonly status: 'completed'
      readonly commandType: 'record_sale_charge_settlement'
      readonly result: RecordSaleChargeSettlementResult
    }

export type AbandonedSaleCommand =
  | { readonly outcome: 'abandoned' }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'confirm_sale'
      readonly result: ConfirmSaleResult
    }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'record_sale_receipt'
      readonly result: RecordSaleReceiptResult
    }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'record_sale_charge_settlement'
      readonly result: RecordSaleChargeSettlementResult
    }

export interface SalesService {
  listSales(
    companyId: string,
    query?: Partial<SaleListQuery>,
  ): Promise<SaleResult<SaleListPage>>
  getSaleDetail(companyId: string, saleId: string): Promise<SaleResult<SaleDetail>>
  queryEligibleItems(
    companyId: string,
    query?: EligibleSaleItemsQuery,
  ): Promise<SaleResult<EligibleSaleItemsPage>>
  getEligibleItemsByIds(
    companyId: string,
    itemIds: readonly string[],
  ): Promise<SaleResult<EligibleSaleItemsByIdsResult>>
  queryEligibleReservations(
    companyId: string,
    query?: EligibleSaleReservationsQuery,
  ): Promise<SaleResult<EligibleSaleReservationsPage>>
  getEligibleReservationForSale(
    companyId: string,
    reservationId: string,
  ): Promise<SaleResult<EligibleSaleReservationDetail>>
  confirmSale(input: ConfirmSaleInput): Promise<SaleResult<ConfirmSaleResult>>
  recordReceipt(input: RecordSaleReceiptInput): Promise<SaleResult<RecordSaleReceiptResult>>
  recordChargeSettlement(
    input: RecordSaleChargeSettlementInput,
  ): Promise<SaleResult<RecordSaleChargeSettlementResult>>
  checkCommandResult(
    companyId: string,
    commandType: SaleCommandType,
    idempotencyKey: string,
  ): Promise<SaleResult<ReconciledSaleCommand>>
  abandonCommand(
    companyId: string,
    commandType: SaleCommandType,
    idempotencyKey: string,
  ): Promise<SaleResult<AbandonedSaleCommand>>
}

/**
 * Assinatura de montagem de `SalesSection` (implementada em
 * `src/components/sales/SalesSection.tsx` por Claude Sonnet 5.5 High
 * e integrada ao `App.tsx`, Estoque, Reservas e Financeiro pelo Antigravity).
 */
export interface SalesSectionProps {
  readonly userId: string
  readonly companyId: string
  readonly service: SalesService | null
  readonly initialSaleId?: string | null
  readonly initialItemIds?: readonly string[]
  readonly initialReservationId?: string | null
  readonly initialView?: 'list' | 'create_direct' | 'convert_reservation'
  readonly detailBackLabel?: string
  readonly onDetailBackOverride?: () => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenReservation?: (reservationId: string) => void
  readonly onOpenExchange?: (exchangeId: string) => void
  readonly onOpenFinance?: () => void
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}
