import type { LotProfitReport } from './lotProfit'
import type {
  AcquisitionType,
  AggregateMoneyCents,
  ItemOperationalStatus,
  MoneyCents,
} from '../domain/contracts'
import type {
  CashEntryDirection,
  CashEntryOrigin,
  FinancialObligationOrigin,
  FinancialObligationStatus,
} from '../domain/finance'
import type {
  AcquisitionMonthlyContribution,
  AnalyticsResult,
  MetricValue,
  OperationalAnalyticsDataset,
  UnitCostBasisState,
} from './types'

/**
 * Contrato tipado do desempenho das aquisições da BI-03 (RF-11 §3.11.3, §4.3, CA-09, CA-41 e CA-51),
 * construído sobre a linha integrada de BI-01/BI-02, NEG-03/NEG-04 e FIN-01.
 *
 * Princípios deste checkpoint:
 * - Somente tipos e funções puras; sem consultas, migrations, App, componentes ou escrita operacional.
 * - Dinheiro em centavos exatos: `MoneyCents` por registro e `AggregateMoneyCents` (`bigint`) nas somas.
 * - O lucro realizado por competência vem do acumulado por aquisição da BI-01 (alocação por linha já
 *   existente) e nunca se mistura com projeção nem com caixa.
 * - Caixa entra uma única vez (identificador persistido do lançamento) e só é atribuído a um lote por
 *   prova exclusiva ou por divisão comprovada; senão fica em lacuna tipada e nunca vira rateio inventado.
 * - Sinais ainda devolvíveis ficam fora da recuperação. Valor de contraprestação em itens nunca é presumido.
 */
export const BI03_CONTRACT_VERSION = 'bi-03-contract.v1' as const

// =============================================================================
// Motivos tipados de lacuna e exclusão
// =============================================================================

export type Bi03GapReason =
  | 'contracted_amount_missing'
  | 'consideration_value_not_attributed'
  | 'zero_contracted_capital'
  | 'no_principal_paid'
  | 'not_yet_covered'
  | 'principal_paid_not_covered'
  | 'principal_payment_unproven'
  | 'dataset_completeness_unproven'
  | 'cash_attribution_incomplete'
  | 'expense_payment_unproven'
  | 'reservation_release_unproven'
  | 'shared_cash_without_proven_attribution'
  | 'proven_attribution_does_not_match_entry'
  | 'cash_origin_not_in_dataset'
  | 'cash_entry_without_origin_link'
  | 'exchange_origin_not_proven'
  | 'conflicting_duplicate_cash_entry'
  | 'owner_transfer_not_attributable'
  | 'opening_balance_not_attributable'
  | 'general_expense_not_attributable'
  | 'unexpected_cash_direction'
  | 'future_dated_event'
  | 'no_remaining_stock'
  | 'cost_pending_in_stock'
  | 'estimate_missing'
  | 'exit_date_missing'
  | 'no_principal_obligation_recorded'
  | 'lot_not_financially_closed'

export const BI03_GAP_REASON_LABELS: Record<Bi03GapReason, string> = {
  contracted_amount_missing: 'Valor contratado não informado',
  consideration_value_not_attributed:
    'Contraprestação em itens sem valor histórico atribuído e rastreável: cobertura insuficiente',
  zero_contracted_capital: 'Capital contratado zero: cobertura e progresso indisponíveis',
  no_principal_paid: 'Nenhum principal pago até a data de referência',
  not_yet_covered: 'O valor contratado ainda não foi coberto pela recuperação líquida',
  principal_paid_not_covered: 'O principal pago ainda não foi coberto pela recuperação líquida',
  principal_payment_unproven: 'Há principal sem pagamento comprovado: o valor considera só as baixas registradas',
  dataset_completeness_unproven: 'Leitura incompleta ou sem declaração de completude: valor apenas conhecido',
  cash_attribution_incomplete:
    'Há caixa de venda compartilhada sem atribuição comprovada: o valor considera só o caixa atribuído',
  expense_payment_unproven:
    'Há custo direto sem obrigação que comprove o pagamento: o valor considera só o caixa registrado',
  reservation_release_unproven:
    'Há sinal convertido ou retido sem data de liberação comprovada: fica fora da recuperação',
  shared_cash_without_proven_attribution:
    'Venda ou reserva com vários lotes sem divisão comprovada do caixa',
  proven_attribution_does_not_match_entry: 'A divisão comprovada não fecha com o valor do lançamento',
  cash_origin_not_in_dataset: 'A venda ou reserva de origem do caixa não está no conjunto de dados',
  cash_entry_without_origin_link: 'Lançamento de caixa sem vínculo com aquisição',
  exchange_origin_not_proven: 'Volta de troca sem aquisição de origem comprovada',
  conflicting_duplicate_cash_entry: 'Lançamento duplicado com conteúdo divergente (ignorado)',
  owner_transfer_not_attributable: 'Movimento do titular sem atribuição a lote',
  opening_balance_not_attributable: 'Saldo de abertura sem atribuição a lote',
  general_expense_not_attributable: 'Despesa geral da empresa não é atribuível a um lote',
  unexpected_cash_direction: 'Direção do lançamento incompatível com a origem (ignorado)',
  future_dated_event: 'Evento com data efetiva posterior à data de referência (fora da leitura)',
  no_remaining_stock: 'Sem unidades remanescentes: projeção não se aplica',
  cost_pending_in_stock: 'Custo pendente em unidade remanescente',
  estimate_missing: 'Valor estimado de saída ausente em unidade remanescente',
  exit_date_missing: 'Saída sem data efetiva registrada',
  no_principal_obligation_recorded: 'Aquisição sem obrigação de principal registrada',
  lot_not_financially_closed: 'Lote ainda não encerrado financeiramente',
}

export type Bi03Metric<T> =
  | { readonly status: 'available'; readonly value: T }
  | {
      readonly status: 'partial'
      readonly knownValue: T
      readonly reason: Bi03GapReason
    }
  | { readonly status: 'unavailable'; readonly value: null; readonly reason: Bi03GapReason }

// =============================================================================
// Entrada: fatos de origem (somente leitura)
// =============================================================================

export type Bi03ConsiderationKind = 'cash' | 'items' | 'mixed'

/** Fonte rastreável do valor histórico atribuído a um item dado como contraprestação. */
export type Bi03ConsiderationValueSource =
  | 'negotiated_value'
  | 'documented_appraisal'
  | 'owner_declared_with_evidence'

export interface Bi03ConsiderationItem {
  readonly description: string
  /** Valor histórico atribuído; `null` quando o valor não foi comprovado (nunca presumido). */
  readonly attributedValueCents: MoneyCents | null
  readonly valueSource: Bi03ConsiderationValueSource | null
  readonly evidenceRef: string | null
}

export interface Bi03Consideration {
  readonly kind: Bi03ConsiderationKind
  readonly items: readonly Bi03ConsiderationItem[]
}

export interface Bi03AcquisitionRecord {
  readonly acquisitionId: string
  readonly title: string
  readonly acquisitionType: AcquisitionType
  readonly competenceDate: string
  /** Valor histórico em dinheiro da aquisição (`contracted_amount_cents`); `null` quando ausente. */
  readonly contractedAmountCents: MoneyCents | null
  /** Padrão `{ kind: 'cash', items: [] }`. */
  readonly consideration?: Bi03Consideration
  readonly counterpartyName?: string | null
}

export interface Bi03SettlementRecord {
  readonly settlementId: string
  readonly cashEntryId: string
  readonly settlementDate: string
  readonly amountCents: MoneyCents
}

/** Projeção de `FinancialObligationSummary` + `FinancialSettlementItem` de FIN-01. */
export interface Bi03ObligationRecord {
  readonly obligationId: string
  readonly originAcquisitionId: string | null
  readonly origin: FinancialObligationOrigin
  readonly originalAmountCents: MoneyCents
  readonly status: FinancialObligationStatus
  readonly dueDate: string | null
  readonly settlements: readonly Bi03SettlementRecord[]
}

export type Bi03EstimateBasis = 'listed_price' | 'liquidation_estimate' | 'owner_estimate'

/** Unidade e descendentes (inclusive recebidos em troca com `originAcquisitionId` herdado). */
export interface Bi03ItemRecord {
  readonly itemId: string
  readonly title: string
  readonly originAcquisitionId: string | null
  readonly originExchangeId: string | null
  readonly operationalStatus: ItemOperationalStatus
  readonly costBasis: UnitCostBasisState
  /** Custo carregado da unidade (alocado + direto); `null` quando pendente. */
  readonly carriedCostCents: MoneyCents | null
  /** Data da saída final (venda entregue, troca ou descarte); `null` enquanto em estoque. */
  readonly exitDate: string | null
  readonly estimatedExitValueCents: MoneyCents | null
  readonly estimateBasis: Bi03EstimateBasis | null
}

export interface Bi03ExchangeRecord {
  readonly exchangeId: string
  readonly exchangeDate: string
  /** Aquisição da linhagem (troca de origem única da NEG-03); `null` quando não comprovada. */
  readonly originAcquisitionId: string | null
  readonly deliveredItemIds: readonly string[]
  readonly receivedItemIds: readonly string[]
}

export type Bi03ReservationStatus = 'open' | 'converted' | 'cancelled' | 'expired'

export interface Bi03ReservationRecord {
  readonly reservationId: string
  readonly status: Bi03ReservationStatus
  readonly itemIds: readonly string[]
  /** Sinal retido com confirmação explícita no encerramento: deixa de ser devolvível. */
  readonly retentionConfirmed?: boolean
  /**
   * Data de negócio (fuso da empresa) da conversão ou da confirmação da retenção. Antes dela o sinal
   * era devolvível; sem ela o saldo não entra na recuperação.
   */
  readonly releaseDate?: string | null
}

export interface Bi03ReceivableRecord {
  readonly receivableId: string
  readonly saleId: string
  readonly openAmountCents: MoneyCents
  readonly dueDate: string | null
}

export interface Bi03ProvenCashPart {
  readonly acquisitionId: string
  readonly amountCents: MoneyCents
}

/** Divisão de um lançamento compartilhado, comprovada fora do rateio proporcional. */
export interface Bi03ProvenCashAttribution {
  readonly cashEntryId: string
  readonly parts: readonly Bi03ProvenCashPart[]
  readonly evidenceRef: string
}

export type Bi03CommitmentKind =
  | 'direct_cost_payment_unproven'
  | 'freight_payment_unproven'
  | 'sale_charge_open'

/** Despesa ou encargo registrado sem quitação comprovada: impede o encerramento financeiro. */
export interface Bi03CommitmentRecord {
  readonly commitmentId: string
  readonly kind: Bi03CommitmentKind
  readonly amountCents: MoneyCents
  readonly acquisitionId: string | null
  /** Encargo de venda: o lote é o da venda. */
  readonly saleId: string | null
}

/** Prova que não fecha na leitura; a contagem é exata e os identificadores são amostra. */
export interface Bi03ReadGap {
  readonly code: string
  readonly count: number
  readonly sampleIds: readonly string[]
}

export interface Bi03Dataset {
  /**
   * Declaração do leitor de que todas as coleções vieram inteiras (sem corte de página ou de janela).
   * Ausente equivale a `not_provided`: nenhum lote é apresentado como encerrado ou ranqueado.
   */
  readonly readCompleteness?: 'complete' | 'partial'
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  /** Fatos da BI-01: vendas, ajustes, recuperações de encargo, descartes e caixa. */
  readonly operational: OperationalAnalyticsDataset
  readonly acquisitions: readonly Bi03AcquisitionRecord[]
  readonly obligations: readonly Bi03ObligationRecord[]
  readonly items: readonly Bi03ItemRecord[]
  readonly exchanges?: readonly Bi03ExchangeRecord[]
  readonly reservations?: readonly Bi03ReservationRecord[]
  readonly receivables?: readonly Bi03ReceivableRecord[]
  readonly provenCashAttributions?: readonly Bi03ProvenCashAttribution[]
  readonly commitments?: readonly Bi03CommitmentRecord[]
  /** Qualquer lacuna declarada impede tratar a leitura como completa. */
  readonly readGaps?: readonly Bi03ReadGap[]
}

/**
 * Recorte de lotes comparados. Filtra quais aquisições aparecem (nunca corta fatos de um lote):
 * cada lote exibido usa todo o histórico até o dia de negócio da empresa.
 */
export interface Bi03Query {
  /** Competência da aquisição, inclusive. */
  readonly acquiredFrom?: string
  readonly acquiredTo?: string
  readonly acquisitionTypes?: readonly AcquisitionType[]
  readonly acquisitionIds?: readonly string[]
}

export interface Bi03ScopeSnapshot {
  readonly acquiredFrom: string | null
  readonly acquiredTo: string | null
  readonly acquisitionTypes: readonly AcquisitionType[]
  readonly acquisitionIds: readonly string[]
}

export interface Bi03AnalyticsService {
  queryPerformance(companyId: string, query?: Bi03Query): Promise<AnalyticsResult<Bi03PerformanceReport>>
}

// =============================================================================
// Caixa: classificação única por lançamento
// =============================================================================

export type Bi03CashRole =
  | 'principal_payment'
  | 'entry_cost'
  | 'recovery_inflow'
  | 'recovery_outflow'
  | 'attributable_expense'
  | 'returnable_signal_in'
  | 'returnable_signal_out'
  | 'not_lot_related'

export type Bi03CashAttributionKind = 'exclusive' | 'proven_split'

export interface Bi03CashPart {
  readonly acquisitionId: string
  readonly amountCents: AggregateMoneyCents
}

export interface Bi03ClassifiedCashEntry {
  readonly cashEntryId: string
  readonly effectiveDate: string
  readonly direction: CashEntryDirection
  readonly origin: CashEntryOrigin
  readonly amountCents: AggregateMoneyCents
  readonly role: Bi03CashRole
  readonly status: 'attributed' | 'unattributed' | 'excluded'
  readonly attribution: Bi03CashAttributionKind | null
  readonly parts: readonly Bi03CashPart[]
  /** Lotes candidatos de um lançamento não atribuído (para marcar cobertura parcial). */
  readonly candidateAcquisitionIds: readonly string[]
  readonly reason: Bi03GapReason | null
  /** Venda, reserva ou troca de origem do lançamento. */
  readonly sourceId: string | null
  readonly reservationStatus: Bi03ReservationStatus | null
  /** Liberação comprovada do sinal convertido ou retido; `null` nos demais lançamentos ou sem prova. */
  readonly releaseDate: string | null
}

// =============================================================================
// Saída: lote, cadeia, capital, recuperação, resultado, projeção e ciclo de vida
// =============================================================================

export interface Bi03ChainView {
  readonly rootItemIds: readonly string[]
  readonly descendantItemIds: readonly string[]
  readonly exchangeIds: readonly string[]
  readonly depthByItemId: Readonly<Record<string, number>>
  readonly itemCount: number
}

export interface Bi03ConsiderationAssessment {
  readonly kind: Bi03ConsiderationKind
  readonly status: 'sufficient' | 'insufficient'
  readonly itemValueCents: AggregateMoneyCents
  readonly unattributedItemCount: number
}

export interface Bi03TimelinePoint {
  readonly date: string
  readonly principalPaidCents: AggregateMoneyCents
  /** Saldo das obrigações de principal na data; `null` quando a aquisição não tem obrigação registrada. */
  readonly principalRemainingCents: AggregateMoneyCents | null
  readonly netRecoveryCents: AggregateMoneyCents
  /** Base: capital contratado comparável. `null` quando ele não está provado. */
  readonly remainingToCoverCents: AggregateMoneyCents | null
  /** Base: capital contratado comparável. */
  readonly covered: boolean | null
  /** Base: principal pago acumulado até a data. `null` sem principal pago positivo ou sem desembolso provado. */
  readonly remainingToCoverPrincipalPaidCents: AggregateMoneyCents | null
  /** Base: principal pago acumulado até a data, no saldo do fim do dia. */
  readonly coveredPrincipalPaid: boolean | null
}

export interface Bi03CoverageTransition {
  readonly date: string
  readonly covered: boolean
  readonly netRecoveryCents: AggregateMoneyCents
}

export interface Bi03PaidCoverageTransition extends Bi03CoverageTransition {
  /** Principal pago acumulado na data da transição. */
  readonly principalPaidCents: AggregateMoneyCents
}

/**
 * Recuperação do desembolso (§4.3, D-22). Base de todos os campos: principal em dinheiro
 * efetivamente pago até cada data (baixas de `acquisition_supplier`), no saldo do fim do dia.
 * Frete de entrada e itens dados como contraprestação não entram na base.
 */
export interface Bi03PaidPrincipalRecovery {
  /** Primeira data com principal pago positivo e recuperação líquida atribuível que o cobre. */
  readonly firstCoveredDate: Bi03Metric<string>
  /** Dias da aquisição até `firstCoveredDate`. */
  readonly recoveryDays: Bi03Metric<number>
  readonly currentlyCovered: boolean | null
  readonly coverageLostAfterFirst: boolean
  /** Cruzamentos e perdas, por nova parcela paga ou saída de caixa atribuível. */
  readonly coverageHistory: readonly Bi03PaidCoverageTransition[]
  /** `partial`: histórico calculado só sobre os fatos conhecidos. */
  readonly coverageHistoryStatus: 'complete' | 'partial'
}

export interface Bi03ReturnableSignals {
  /** Sinal líquido de reservas ainda abertas (pode ser devolvido). */
  readonly openReservationCents: AggregateMoneyCents
  /** Sinal líquido retido em reservas encerradas sem decisão; fica fora da recuperação. */
  readonly unresolvedAfterClosureCents: AggregateMoneyCents
  readonly reservationIds: readonly string[]
}

/**
 * Os campos sem estado próprio (`principalPaidCents`, `netRecoveryCents`, entradas, saídas,
 * `currentlyCovered`, históricos e linha do tempo) são valores conhecidos; `cashIncompleteReason`
 * e `principalIncompleteReason` dizem quando não são completos.
 */
export interface Bi03RecoveryView {
  readonly cashIncompleteReason:
    | 'dataset_completeness_unproven'
    | 'cash_attribution_incomplete'
    | 'expense_payment_unproven'
    | 'reservation_release_unproven'
    | null
  readonly principalIncompleteReason: 'dataset_completeness_unproven' | 'principal_payment_unproven' | null
  /** Recuperação do desembolso efetivo, base principal pago. */
  readonly paidPrincipal: Bi03PaidPrincipalRecovery
  readonly contractedComparableCents: Bi03Metric<AggregateMoneyCents>
  readonly principalPaidCents: AggregateMoneyCents
  readonly principalRemainingCents: Bi03Metric<AggregateMoneyCents>
  /** Frete de entrada pago, mantido à parte enquanto a classificação em D-05 estiver pendente. */
  readonly entryCostsPaidCents: AggregateMoneyCents
  readonly isInstallmentPurchase: boolean
  readonly netRecoveryCents: AggregateMoneyCents
  readonly inflowsCents: AggregateMoneyCents
  readonly refundsCents: AggregateMoneyCents
  readonly attributableExpensesCents: AggregateMoneyCents
  /** Base: principal pago até a data de referência. */
  readonly recoveryOverPrincipalPaidPercent: Bi03Metric<number>
  /** Base: capital contratado comparável. */
  readonly progressOverContractedPercent: Bi03Metric<number>
  /** Base: capital contratado comparável. */
  readonly surplusOrShortfallCents: Bi03Metric<AggregateMoneyCents>
  /** Primeira cobertura do capital contratado comparável; não é recuperação do desembolso. */
  readonly firstCoveredDate: Bi03Metric<string>
  /** Dias até a primeira cobertura do contratado; base do ranking de prazo. */
  readonly recoveryDays: Bi03Metric<number>
  /** Base: capital contratado comparável. */
  readonly currentlyCovered: boolean | null
  /** Base: capital contratado comparável. */
  readonly coverageLostAfterFirst: boolean
  /** Base: capital contratado comparável. */
  readonly coverageHistory: readonly Bi03CoverageTransition[]
  /** Rótulo do histórico e da linha do tempo sobre o contratado. */
  readonly coverageHistoryStatus: 'complete' | 'partial'
  readonly timeline: readonly Bi03TimelinePoint[]
  readonly attributedCashEntryIds: readonly string[]
  readonly unattributedCash: {
    readonly cashEntryIds: readonly string[]
    readonly inflowsCents: AggregateMoneyCents
    readonly outflowsCents: AggregateMoneyCents
  }
  /** Sinal convertido ou retido sem data de liberação: atribuído ao lote, mas fora da recuperação. */
  readonly unreleasedReservationCash: {
    readonly cashEntryIds: readonly string[]
    readonly netCents: AggregateMoneyCents
  }
  readonly returnableSignals: Bi03ReturnableSignals
}

export interface Bi03RealizedView {
  /** Lucro por competência da BI-01: nunca inclui projeção nem caixa. */
  readonly accumulatedRealizedProfit: MetricValue<AggregateMoneyCents>
  readonly roiPercent: MetricValue<number>
  readonly costCoverage: 'complete' | 'partial' | 'unknown'
  readonly soldUnitCount: number
  readonly byCompetenceMonth: readonly AcquisitionMonthlyContribution[]
  /** Ajustes e recuperações de venda mista sem atribuição: o lucro do lote não é definitivo. */
  readonly unattributedResultEventIds: readonly string[]
  /** Leitura incompleta: unidades, receitas e a série mensal são apenas os valores conhecidos. */
  readonly incompleteReason: 'dataset_completeness_unproven' | null
}

export interface Bi03ProjectionPremise {
  readonly itemId: string
  readonly basis: Bi03EstimateBasis | null
  readonly estimatedExitValueCents: MoneyCents | null
  readonly carriedCostCents: MoneyCents | null
}

export interface Bi03ProjectionView {
  /** Sempre `false`: a projeção nunca é somada ao lucro realizado. */
  readonly isRealized: false
  readonly remainingUnitCount: number
  readonly capitalInStockCents: Bi03Metric<AggregateMoneyCents>
  readonly estimatedExitValueCents: Bi03Metric<AggregateMoneyCents>
  readonly projectedResultCents: Bi03Metric<AggregateMoneyCents>
  readonly premises: readonly Bi03ProjectionPremise[]
}

export type Bi03PendingKind =
  | 'principal_obligation_open'
  | 'other_obligation_open'
  | 'receivable_open'
  | 'receivable_attribution_pending'
  | 'principal_payment_unproven'
  | 'dataset_completeness_unproven'
  | 'returnable_signal_open'
  | 'reservation_signal_unresolved'
  /** Saldo convertido ou retido sem data de liberação comprovada. */
  | 'reservation_release_unproven'
  | Bi03CommitmentKind

export interface Bi03PendingItem {
  readonly kind: Bi03PendingKind
  readonly amountCents: AggregateMoneyCents | null
  readonly refs: readonly string[]
}

export type Bi03Lifecycle =
  | 'in_progress'
  | 'physically_closed_financially_open'
  | 'financially_closed'
  | 'physical_state_unproven'

export interface Bi03PhysicalClosure {
  readonly status: 'open' | 'closed' | 'unproven'
  readonly unitsInStock: number
  readonly unitsExited: number
  readonly closedDate: string | null
  readonly exitDateMissingItemIds: readonly string[]
}

export interface Bi03FinancialClosure {
  readonly status: 'closed' | 'open'
  readonly pending: readonly Bi03PendingItem[]
  readonly closedDate: string | null
}

export interface Bi03LotCalculation {
  /** Itens e eventos que sustentam cada número, para abrir o detalhe de uma posição. */
  readonly itemIds: readonly string[]
  readonly cashEntryIds: readonly string[]
  readonly settlementIds: readonly string[]
  readonly exchangeIds: readonly string[]
  readonly saleIds: readonly string[]
}

export interface Bi03LotPerformance {
  readonly acquisitionId: string
  readonly title: string
  readonly acquisitionType: AcquisitionType
  readonly competenceDate: string
  readonly counterpartyName: string | null
  readonly chain: Bi03ChainView
  readonly consideration: Bi03ConsiderationAssessment
  readonly recovery: Bi03RecoveryView
  readonly realized: Bi03RealizedView
  readonly projection: Bi03ProjectionView
  readonly physical: Bi03PhysicalClosure
  readonly financial: Bi03FinancialClosure
  readonly lifecycle: Bi03Lifecycle
  readonly closureDays: Bi03Metric<number>
  readonly unknownCostItemIds: readonly string[]
  readonly calculation: Bi03LotCalculation
}

// =============================================================================
// Rankings definitivos
// =============================================================================

export type Bi03RankingMetric = 'realizedProfit' | 'knownRoi' | 'recoveryDays' | 'closureDays'

export type Bi03ExclusionReason =
  | 'dataset_completeness_unproven'
  | 'not_financially_closed'
  | 'unattributed_result_event'
  | 'no_realized_result'
  | 'zero_contracted_capital'
  | 'closure_date_unproven'
  | 'physical_state_unproven'
  | 'consideration_value_not_attributed'
  | 'cost_incomplete'
  | 'zero_cost_denominator'
  | 'non_positive_cost_denominator'
  | 'contracted_capital_unproven'
  | 'recovery_not_covered'
  | 'recovery_coverage_lost'
  | 'recovery_cash_attribution_incomplete'

export const BI03_EXCLUSION_REASON_LABELS: Record<Bi03ExclusionReason, string> = {
  dataset_completeness_unproven: 'Leitura incompleta ou sem declaração de completude',
  not_financially_closed: 'Lote ainda não encerrado financeiramente: fica na visão em andamento',
  unattributed_result_event: 'Ajuste ou recuperação de venda mista sem atribuição ao lote',
  no_realized_result: 'Lote sem venda reconhecida para a métrica',
  zero_contracted_capital: 'Capital contratado zero: prazo de cobertura do contratado indisponível',
  closure_date_unproven: 'Data de encerramento sem prova',
  physical_state_unproven: 'Estado físico do lote sem prova',
  consideration_value_not_attributed: 'Cobertura insuficiente: contraprestação em itens sem valor atribuído',
  cost_incomplete: 'Custo incompleto ou pendente: lucro e ROI não são definitivos',
  zero_cost_denominator: 'Custo zero confirmado: ROI indisponível por denominador zero',
  non_positive_cost_denominator: 'Custo reconhecido não positivo: ROI indisponível',
  contracted_capital_unproven: 'Capital contratado não comprovado: prazo de cobertura indisponível',
  recovery_not_covered: 'O valor contratado não foi coberto: sem prazo de cobertura',
  recovery_coverage_lost: 'A cobertura do contratado foi perdida depois do primeiro cruzamento',
  recovery_cash_attribution_incomplete:
    'Caixa compartilhado sem atribuição comprovada: prazo de cobertura não definitivo',
}

export type Bi03RankingValue = AggregateMoneyCents | number

export interface Bi03RankingEntry {
  readonly acquisitionId: string
  readonly rank: number
  readonly isTied: boolean
  readonly tiedAcquisitionIds: readonly string[]
  readonly value: Bi03RankingValue
  /** Identificador do detalhe (`lots[].acquisitionId`) com itens, eventos e cálculo. */
  readonly detailRef: string
}

export interface Bi03RankingExclusion {
  readonly acquisitionId: string
  readonly reason: Bi03ExclusionReason
}

export interface Bi03Ranking {
  readonly metric: Bi03RankingMetric
  readonly direction: 'descending' | 'ascending'
  /** Base declarada do valor ordenado. */
  readonly basis: string
  /** Capital que define o prazo ordenado; `null` nas métricas que não dependem de cobertura. */
  readonly coverageBasis: 'contracted_capital' | null
  /** Critério explícito e determinístico de empate. */
  readonly tieBreak: 'shared_rank_then_acquisition_id_codepoint'
  readonly ranked: readonly Bi03RankingEntry[]
  readonly excluded: readonly Bi03RankingExclusion[]
}

// =============================================================================
// Relatório
// =============================================================================

export interface Bi03DataQuality {
  readonly duplicateCashEntryRows: number
  readonly conflictingCashEntryIds: readonly string[]
  readonly futureDatedCashEntryIds: readonly string[]
  readonly principalCashWithoutSettlementIds: readonly string[]
  readonly cashEntriesForUnlistedAcquisitionIds: readonly string[]
  readonly unattributedCash: {
    readonly cashEntryIds: readonly string[]
    readonly inflowsCents: AggregateMoneyCents
    readonly outflowsCents: AggregateMoneyCents
  }
  readonly saleUnitsWithoutOriginAcquisition: number
  readonly principalObligationsDifferFromContractedIds: readonly string[]
  readonly readGaps: readonly Bi03ReadGap[]
}

export interface Bi03PendingPolicy {
  readonly decisionId: 'D-05' | 'D-07' | 'D-22'
  readonly summary: string
}

export interface Bi03PerformanceReport {
  readonly lotProfit: LotProfitReport
  readonly contractVersion: typeof BI03_CONTRACT_VERSION
  readonly companyId: string
  /** Data de referência de todos os números (dia de negócio no fuso da empresa). */
  readonly businessDate: string
  readonly timezone: string
  readonly scope: Bi03ScopeSnapshot
  readonly outOfScopeAcquisitionCount: number
  readonly datasetCompleteness: 'complete' | 'partial' | 'not_provided'
  readonly lots: readonly Bi03LotPerformance[]
  readonly closedAcquisitionIds: readonly string[]
  readonly inProgressAcquisitionIds: readonly string[]
  readonly rankings: Readonly<Record<Bi03RankingMetric, Bi03Ranking>>
  readonly cashEntries: readonly Bi03ClassifiedCashEntry[]
  readonly dataQuality: Bi03DataQuality
  readonly pendingPolicies: readonly Bi03PendingPolicy[]
}
