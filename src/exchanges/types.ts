import type {
  ActorSource,
  AggregateMoneyCents,
  CurrencyCode,
  ItemCondition,
  ItemOperationalStatus,
  MoneyCents,
} from '../domain/contracts'
import type { PaymentMethod, ReconciliationStatus } from '../domain/finance'
import type { SignedMoneyCents } from '../domain/sales'
import type {
  ExchangeAllocationMode,
  ExchangeBootKind,
  ExchangeBreakdown,
  ExchangeChainResaleStatus,
  ExchangeItemIneligibilityReason,
  ExchangeListQuery,
  ExchangeOriginScope,
  ExchangeOriginTraceabilityKind,
  ExchangePendingDecisionId,
  ExchangeReceivedInitialStatus,
  ExchangeRequestedBootKind,
  ExchangeScopeGuardIssue,
  ExchangeScopeGuardReason,
  ExchangeStatus,
  ExchangeUnitResaleStatus,
} from '../domain/exchanges'
import type { InventoryListItem, InventoryOriginSummary } from '../inventory/types'

/**
 * Contrato compartilhado de integração da NEG-03 (Trocas rastreáveis 1:1 e multi-unidade
 * de origem única, com rateio proporcional padrão + ajuste manual na conferência, volta
 * recebida na data efetiva, custo carregado líquido e recuperação separada do lucro).
 *
 * Fonte única compartilhada entre backend/integração (`src/exchanges/**`, futura migration
 * aditiva da NEG-03, `src/App.tsx`, Estoque, Vendas e Financeiro) e interface de trocas
 * (`src/components/exchanges/**`, reservada para Claude após aprovação deste checkpoint).
 *
 * Decisões refletidas:
 * - RF-06, seção 4.4 e CA-09/10/51 atualizados no commit `13511ff` (`origin/docs/equipe-frontend`).
 * - D-07 parcial aprovada: rateio proporcional padrão pelos valores atribuídos às peças
 *   recebidas, com ajuste manual durante a conferência, fechamento exato em centavos,
 *   confirmação explícita do proprietário e lucro no mês de cada revenda.
 * - Permanecem explicitamente pendentes (sem congelar fluxo ou fórmula): correção após
 *   confirmação da troca, atribuição a múltiplos lotes distintos, custo de origem nulo,
 *   volta a pagar/pendente, excesso de volta, despesas compartilhadas e métrica definitiva D-22.
 */

export type ExchangeCommandType = 'confirm_exchange'

export type ExchangeErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'not_found'
  | 'validation'
  | 'allocation_confirmation_required'
  | 'allocation_mismatch'
  | 'item_unavailable'
  | 'item_reserved'
  | 'sku_conflict'
  | 'version_conflict'
  | 'cost_unknown_pending_decision'
  | 'boot_exceeds_origin_cost'
  | 'pending_decision_scope'
  | 'idempotency_conflict'
  | 'command_abandoned'
  | 'network'
  | 'unknown'

export function isUncertainExchangeOutcome(code: ExchangeErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

export type ExchangeResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: ExchangeErrorCode
      readonly message: string
      /** Versão atual da unidade entregue em caso de `version_conflict`. */
      readonly currentVersion?: number
      /** IDs das unidades indisponíveis, reservadas ou com versão desatualizada. */
      readonly conflictingItemIds?: readonly string[]
      /** ID da reserva ativa que bloqueou a unidade em concorrência com NEG-01. */
      readonly conflictingReservationId?: string
      /** SKU que colidiu na empresa (case-insensitive) em caso de `sku_conflict`. */
      readonly conflictingSku?: string
      /** Decisão pendente associada quando o erro decorre de guarda de escopo (D-05/D-07/D-22). */
      readonly pendingDecisionId?: ExchangePendingDecisionId
      /** Código de guarda explícito quando `code === 'pending_decision_scope'` ou afins. */
      readonly scopeGuardReason?: ExchangeScopeGuardReason
    }

/**
 * Participação exata da origem nas unidades recebidas.
 * - Em trocas com aquisição conhecida (`traceabilityKind = 'acquisition'`), há 1 origem com
 *   `shareBasisPoints = 10000` (100,00%), preparada em array para evolução aditiva quando os
 *   complementos de D-07 fecharem múltiplos lotes distintos.
 * - Em troca 1:1 de unidade com custo-base conhecido e `originAcquisitionId === null`, preserva
 *   `traceabilityKind = 'delivered_item_only'` com referência explícita à unidade entregue
 *   (`originDeliveredItemId`, `originDeliveredItemSku`), sem inventar aquisição externa.
 */
export interface ExchangeOriginAllocationSnapshot {
  readonly traceabilityKind: ExchangeOriginTraceabilityKind
  readonly originAcquisitionId: string | null
  readonly originAcquisitionTitle: string | null
  readonly originAcquisitionCompetenceDate: string | null
  readonly originDeliveredItemId: string | null
  readonly originDeliveredItemSku: string | null
  /** Fração exata em basis points (`10000` = 100,00%; soma dos registros = `10000`). */
  readonly shareBasisPoints: number
  /** Parcela do custo de origem vinculada a esta origem. */
  readonly originCostBasisCents: MoneyCents
  /** Parcela do custo carregado líquido vinculada a esta origem. */
  readonly carriedCostBasisCents: MoneyCents
}

/**
 * Linha imutável de unidade entregue na troca (`direction = 'out'`).
 */
export interface ExchangeDeliveredLineItem {
  readonly id: string
  readonly exchangeId: string
  readonly lineOrder: number
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly operationalStatusBefore: ItemOperationalStatus
  readonly operationalStatusAfter: 'traded'
  readonly itemVersionBefore: number
  readonly itemVersionAfter: number
  readonly tradedOutEventId: string
  readonly originAcquisitionId: string | null
  readonly originAcquisitionTitle: string | null
  readonly originAcquisitionCompetenceDate: string | null
  /** Quando a unidade entregue já veio de uma troca anterior (cadeia encadeada). */
  readonly priorOriginExchangeId: string | null
  readonly priorChainDepth: number
  readonly itemEntryDate: string | null
  readonly allocatedCostCents: MoneyCents
  readonly directCostCents: MoneyCents
  readonly directCostEntryCount: number
  readonly originCostBasisCents: MoneyCents
  /** Preço anunciado vigente no momento da troca (referência histórica; não é receita). */
  readonly listedPriceCents: MoneyCents | null
  /** Valor comercial atribuído/acordado na troca (conferência RF-06; não é receita nem caixa). */
  readonly agreedValueCents: MoneyCents
}

/**
 * Linha imutável de unidade recebida na troca (`direction = 'in'`), preservando a origem
 * herdada sem nova compra externa, o rateio exato de custo e volta (D-07) e o desfecho
 * individual de revenda (NEG-02).
 */
export interface ExchangeReceivedLineItem {
  readonly id: string
  readonly exchangeId: string
  readonly lineOrder: number
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly brand: string | null
  readonly model: string | null
  readonly serialNumber: string | null
  readonly condition: ItemCondition
  readonly initialOperationalStatus: ExchangeReceivedInitialStatus
  readonly currentOperationalStatus: ItemOperationalStatus
  readonly currentItemVersion: number
  readonly currentCycleNumber?: number
  readonly tradedInEventId: string
  readonly originAcquisitionId: string | null
  readonly originAcquisitionTitle: string | null
  readonly originAcquisitionCompetenceDate: string | null
  /** Profundidade da linhagem de troca (`1` na primeira troca; `max(priorChainDepth) + 1` em cadeia). */
  readonly chainDepth: number
  readonly entryDate: string
  /** Parcela do custo de origem alocada a esta unidade (soma exata = `originCostBasisTotalCents`). */
  readonly allocatedOriginCostCents: MoneyCents
  /** Parcela da volta recebida alocada a esta unidade (soma exata = `bootReceivedCents`). */
  readonly allocatedBootReceivedCents: MoneyCents
  /** Custo carregado líquido (`allocatedOriginCost - allocatedBoot`), gravado em `allocated_cost_cents`. */
  readonly carriedCostBasisCents: MoneyCents
  /** Valor comercial atribuído/acordado na troca (conferência RF-06 e peso do rateio proporcional). */
  readonly agreedValueCents: MoneyCents
  /** Preço anunciado inicial ou atual da unidade recebida (`null` = não informado). */
  readonly listedPriceCents: MoneyCents | null
  /** Custos diretos pré-venda (EST-03) lançados nesta unidade recebida após a troca. */
  readonly postTradeDirectCostCents: MoneyCents
  readonly resaleStatus: ExchangeUnitResaleStatus
  readonly resaleSaleId: string | null
  readonly resaleDeliveryDate: string | null
  readonly resaleCompetenceYear: number | null
  readonly resaleCompetenceMonth: number | null
  readonly resaleNetRevenueCents: SignedMoneyCents | null
  readonly resaleProfitCents: SignedMoneyCents | null
  readonly notes: string | null
}

/**
 * Snapshot da liquidação monetária da volta efetivamente recebida na troca.
 * Quando `kind === 'none'`, `amountCents === 0`, `effectiveDate === null` e `cashEntryId === null`.
 */
export interface ExchangeBootSettlementSnapshot {
  readonly kind: ExchangeBootKind
  readonly amountCents: MoneyCents
  readonly effectiveDate: string | null
  readonly cashEntryId: string | null
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus | null
  readonly notes: string | null
  readonly recordedAt: string | null
}

/**
 * Resumo da revenda futura (NEG-02) de uma unidade recebida na troca, expondo a reconciliação
 * mensal da unidade (competência) separada do resumo de valor no nível da venda (`saleId`).
 *
 * Atenção a vendas de kit e múltiplos recebimentos:
 * - `saleCashCollectedCents` e `saleReceivableRemainingCents` são **resumos de valor no nível da venda**
 *   (`public.sales`), nunca por linha individual e sem forçar data única agregada.
 * - Quando duas peças da mesma troca são vendidas no mesmo kit (`saleId` repetido em `downstreamResales`),
 *   **nunca somar `saleCashCollectedCents` entre linhas**; a origem temporal comprovada e deduplicada
 *   por `cashEntryId` está em `ExchangeDetail.lineage.cashEvents`.
 */
export interface ExchangeDownstreamResaleSummary {
  readonly saleId: string
  readonly saleLineId: string
  readonly receivedItemId: string
  readonly receivedItemSku: string
  readonly itemCycleNumber?: number
  readonly returnedInAdjustmentId?: string | null
  readonly adjustedRevenueCents?: MoneyCents
  readonly adjustmentProfitImpactCents?: SignedMoneyCents | null
  readonly deliveryDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly chargedAmountCents: MoneyCents
  readonly netRevenueAmountCents: SignedMoneyCents
  readonly allocatedOriginCostCents: MoneyCents
  readonly allocatedBootReceivedCents: MoneyCents
  readonly carriedCostBasisCents: MoneyCents
  readonly postTradeDirectCostCents: MoneyCents
  readonly totalCostCents: MoneyCents
  /** Lucro gerencial realizado exclusivamente no mês da revenda (`netRevenue - totalCost`). */
  readonly profitCents: SignedMoneyCents
  /** Quantidade total de linhas na venda `saleId` (`> 1` indica venda em kit). */
  readonly saleLineCount: number
  /** `true` quando a venda `saleId` combina unidades desta linhagem com unidades externas. */
  readonly saleIncludesExternalItems: boolean
  /** Quantidade de movimentos reais de caixa vinculados à venda `saleId` (0, 1 ou N parcelas). */
  readonly saleCashReceiptCount: number
  /** Resumo de valor recebido no nível da venda `saleId` (não somar entre linhas do mesmo kit). */
  readonly saleCashCollectedCents: MoneyCents
  /** Saldo a receber no nível da venda `saleId`. */
  readonly saleReceivableRemainingCents: MoneyCents
}

export interface ExchangeSummary {
  readonly id: string
  readonly companyId: string
  readonly status: ExchangeStatus
  readonly originScope: ExchangeOriginScope
  readonly originTraceabilityKind: ExchangeOriginTraceabilityKind
  readonly allocationMode: ExchangeAllocationMode
  readonly allocationConfirmedByUser: boolean
  readonly version: number
  readonly exchangeDate: string
  readonly counterpartyName: string | null
  readonly counterpartyContact: string | null
  readonly currencyCode: CurrencyCode
  readonly originAcquisitionId: string | null
  readonly originAcquisitionTitle: string | null
  readonly deliveredItemCount: number
  readonly deliveredItemSkus: readonly string[]
  readonly receivedItemCount: number
  readonly receivedItemSkus: readonly string[]
  readonly originCostBasisTotalCents: MoneyCents
  readonly bootKind: ExchangeBootKind
  readonly bootReceivedCents: MoneyCents
  readonly bootEffectiveDate: string | null
  readonly carriedCostBasisTotalCents: MoneyCents
  readonly deliveredAgreedTotalCents: MoneyCents
  readonly receivedAgreedTotalCents: MoneyCents
  readonly agreedBalanceDifferenceCents: SignedMoneyCents
  readonly recognizedRevenueOnExchangeCents: MoneyCents
  readonly recognizedProfitOnExchangeCents: SignedMoneyCents
  readonly recoveryDeltaOnExchangeCents: MoneyCents
  readonly remainingCostToRecoverCents: MoneyCents
  readonly resoldUnitCount: number
  readonly inStockUnitCount: number
  /** Lucro gerencial acumulado das unidades recebidas já revendidas (cada uma no seu mês). */
  readonly accumulatedRealizedProfitCents: AggregateMoneyCents
  readonly resaleStatus: ExchangeChainResaleStatus
  readonly evidenceSummary: string | null
  readonly notes: string | null
  readonly createdBy: string | null
  readonly actorSource: ActorSource
  readonly recordedAt: string
  readonly updatedAt: string
}

/**
 * Totais exatos calculados no servidor sobre o recorte ou empresa, usando `AggregateMoneyCents`
 * (`bigint`) para evitar overflow ou perda de precisão em volumes acumulados.
 */
export interface ExchangeTotalsSummary {
  readonly totalCount: number
  readonly withBootCount: number
  readonly withoutBootCount: number
  readonly inStockCount: number
  readonly partiallyResoldCount: number
  readonly fullyResoldCount: number
  readonly exitedNonSaleCount: number
  readonly originCostBasisTotalCents: AggregateMoneyCents
  readonly bootReceivedTotalCents: AggregateMoneyCents
  readonly carriedCostBasisTotalCents: AggregateMoneyCents
  readonly deliveredAgreedTotalCents: AggregateMoneyCents
  readonly receivedAgreedTotalCents: AggregateMoneyCents
  readonly accumulatedRealizedProfitTotalCents: AggregateMoneyCents
}

export interface ExchangeListPage {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly totals: ExchangeTotalsSummary
  readonly filteredTotalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
  readonly items: readonly ExchangeSummary[]
}

export interface ExchangeLineageNode {
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly operationalStatus: ItemOperationalStatus
  readonly currentCycleNumber?: number
  readonly chainDepth: number
  readonly entryDate: string | null
  readonly originAcquisitionId: string | null
  readonly originExchangeId: string | null
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly totalCostCents: MoneyCents | null
  readonly resaleSaleId: string | null
  readonly resaleDeliveryDate: string | null
  readonly resaleProfitCents: SignedMoneyCents | null
}

export interface ExchangeLineageEdge {
  readonly exchangeId: string
  readonly exchangeDate: string
  readonly allocationMode: ExchangeAllocationMode
  readonly deliveredItemIds: readonly string[]
  readonly receivedItemIds: readonly string[]
  readonly bootKind: ExchangeBootKind
  readonly bootReceivedCents: MoneyCents
  readonly bootEffectiveDate: string | null
  readonly cashEntryId: string | null
  readonly originCostBasisTotalCents: MoneyCents
  readonly carriedCostBasisTotalCents: MoneyCents
}

export type ExchangeLineageCashEventKind =
  | 'exchange_boot_receipt'
  | 'sale_receipt'
  | 'reservation_deposit_carried'

export type ExchangeLineagePostSaleCashEventKind = 'sale_refund' | 'sale_charge_recovery'

/**
 * Escopo de atribuição de um evento real de caixa na linhagem:
 * - `'exchange_lineage_only'`: movimento pertence exclusivamente a unidades desta linhagem
 *   (inclusive venda em kit contendo apenas unidades nascidas desta linhagem).
 * - `'shared_kit_sale'`: movimento pertence a uma venda em kit que combina unidades desta
 *   linhagem com unidades externas; listado uma única vez por `cashEntryId` sem inventar
 *   rateio arbitrário de caixa por linha.
 */
export type ExchangeLineageCashEventScope = 'exchange_lineage_only' | 'shared_kit_sale'

/**
 * Origem temporal comprovada de cada movimento real em `public.cash_entries` vinculado à linhagem.
 * Regras de integridade:
 * - Deduplicação obrigatória por `cashEntryId` (`DISTINCT cash_entries.id`): mesmo quando 2+ peças
 *   da linhagem são vendidas no mesmo kit (`saleId`), o lançamento entra uma única vez.
 * - `effectiveDate` vem sempre de `public.cash_entries.effective_date`, preservando cada parcela
 *   no seu mês real, sem imputar data de entrega nem colapsar múltiplos movimentos em uma data única.
 */
export interface ExchangeLineageCashEvent {
  readonly cashEntryId: string
  readonly kind: ExchangeLineageCashEventKind
  readonly entryDirection?: 'inflow' | 'outflow'
  readonly sourceId: string
  /** IDs das unidades desta linhagem alcançadas por este lançamento real de caixa. */
  readonly relatedItemIds: readonly string[]
  readonly attributionScope: ExchangeLineageCashEventScope
  readonly effectiveDate: string
  readonly amountCents: MoneyCents
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
}

export interface ExchangeLineagePostSaleCashEvent {
  readonly cashEntryId: string
  readonly kind: ExchangeLineagePostSaleCashEventKind
  readonly entryDirection: 'inflow' | 'outflow'
  readonly sourceId: string
  readonly relatedItemIds: readonly string[]
  readonly attributionScope: ExchangeLineageCashEventScope
  readonly effectiveDate: string
  readonly amountCents: MoneyCents
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
}

export interface ExchangeMonthlyProfitSlice {
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly resoldItemCount: number
  readonly realizedProfitCents: AggregateMoneyCents
}

/**
 * Resumo de valor da linhagem (sem data agregada fictícia; a origem temporal comprovada de cada
 * recebimento permanece em `ExchangeLineageChain.cashEvents`).
 */
export interface ExchangeLineageChainSummary {
  readonly hopCount: number
  readonly rootOriginCostCents: MoneyCents | null
  readonly cumulativeDirectCostsCents: AggregateMoneyCents
  readonly totalCapitalBasisCents: AggregateMoneyCents | null
  /** Soma dos lançamentos reais `exchange_boot_receipt` (deduplicados por `cashEntryId`). */
  readonly totalBootCashReceivedCents: AggregateMoneyCents
  /**
   * Soma dos lançamentos reais de venda (`sale_receipt` e sinais reaproveitados de reserva)
   * com `attributionScope === 'exchange_lineage_only'`, deduplicados por `cashEntryId`
   * (evita duplicação quando várias peças da linhagem são vendidas no mesmo kit).
   */
  readonly totalSaleCashCollectedCents: AggregateMoneyCents
  /**
   * Soma deduplicada por `cashEntryId` de lançamentos em vendas de kit misto (`shared_kit_sale`,
   * contendo também peças externas à linhagem), mantida em campo separado para não superestimar
   * o caixa exclusivo da linhagem nem inventar rateio de caixa por linha.
   */
  readonly sharedKitSaleCashCollectedCents: AggregateMoneyCents
  readonly hasSharedKitSaleCashEvents: boolean
  /** Caixa exclusivo da linhagem (`totalBootCashReceivedCents + totalSaleCashCollectedCents`). */
  readonly totalCashCollectedCents: AggregateMoneyCents
  readonly totalSaleCashRefundedCents?: AggregateMoneyCents
  readonly totalSaleChargeRecoveredCents?: AggregateMoneyCents
  readonly currentInStockCarriedCostTotalCents: AggregateMoneyCents
  readonly accumulatedRealizedProfitCents: AggregateMoneyCents
  /** Lucro gerencial discriminado por mês de competência das revendas (RF-06 / CA-09). */
  readonly realizedProfitByMonth: readonly ExchangeMonthlyProfitSlice[]
  readonly isChainClosed: boolean
  readonly definitiveInvestmentRecoveryMetricStatus: 'pending_d22_approval'
}

/**
 * Linhagem rastreável completa da aquisição raiz até as unidades atuais ou revendas finais,
 * sem criação de compra externa fictícia e com separação explícita entre lucro por mês,
 * acumulado da cadeia e recuperação efetiva de caixa.
 */
export interface ExchangeLineageChain {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly rootAcquisition: InventoryOriginSummary | null
  readonly nodes: readonly ExchangeLineageNode[]
  readonly edges: readonly ExchangeLineageEdge[]
  readonly cashEvents: readonly ExchangeLineageCashEvent[]
  readonly postSaleCashEvents?: readonly ExchangeLineagePostSaleCashEvent[]
  readonly summary: ExchangeLineageChainSummary
}

export interface ExchangeDetail {
  readonly businessDate: string
  readonly timezone: string
  readonly exchange: ExchangeSummary
  readonly deliveredLines: readonly ExchangeDeliveredLineItem[]
  readonly receivedLines: readonly ExchangeReceivedLineItem[]
  readonly bootSettlement: ExchangeBootSettlementSnapshot
  readonly originAllocations: readonly ExchangeOriginAllocationSnapshot[]
  readonly lineage: ExchangeLineageChain
  readonly downstreamResales: readonly ExchangeDownstreamResaleSummary[]
  /**
   * Explicita que a edição/correção de rateio ou valores após a confirmação segue bloqueada
   * até o fechamento da política pós-confirmação em D-07.
   */
  readonly postConfirmationAdjustmentStatus: 'pending_d07_approval'
}

/**
 * Consulta paginada de unidades elegíveis para entrega em troca (`available` + custo-base conhecido),
 * reutilizando diretamente `InventoryListItem` da EST-02/EST-03.
 */
export interface EligibleExchangeItemsQuery {
  readonly search?: string
  readonly originAcquisitionId?: string | null
  readonly page?: number
  readonly limit?: number
}

export interface EligibleExchangeItemsPage {
  readonly businessDate: string
  readonly timezone: string
  readonly items: readonly InventoryListItem[]
  readonly totalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
}

export interface IneligibleExchangeItem {
  readonly itemId: string
  readonly sku: string | null
  readonly title: string | null
  readonly operationalStatus: ItemOperationalStatus | null
  readonly reason: ExchangeItemIneligibilityReason
  readonly pendingDecisionId: ExchangePendingDecisionId | null
  readonly message: string
}

/**
 * Consulta pontual por IDs (ex.: atalho "Trocar unidade(s)" vindo do Estoque), diferenciando
 * itens elegíveis de itens inelegíveis com motivo estruturado (reservado, vendido, custo nulo).
 */
export interface EligibleExchangeItemsByIdsResult {
  readonly businessDate: string
  readonly timezone: string
  readonly items: readonly InventoryListItem[]
  readonly ineligibleItems: readonly IneligibleExchangeItem[]
}

export interface ReviewExchangeDeliveredItemInput {
  readonly itemId: string
  readonly expectedVersion?: number
  readonly agreedValueCents: MoneyCents
}

export interface ReviewExchangeReceivedItemInput {
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly condition: ItemCondition
  readonly initialOperationalStatus: ExchangeReceivedInitialStatus
  readonly agreedValueCents: MoneyCents
  readonly listedPriceCents?: MoneyCents | null
  /** Preenchido apenas quando `allocationMode === 'manual'` durante a conferência. */
  readonly manualAllocatedOriginCostCents?: MoneyCents | null
  /** Preenchido apenas quando `allocationMode === 'manual'` e houver volta (`boot > 0`). */
  readonly manualAllocatedBootReceivedCents?: MoneyCents | null
}

export type ReviewExchangeBootInput =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'received_now'
      readonly amountCents: MoneyCents
      readonly effectiveDate: string
    }
  | {
      readonly kind: Exclude<ExchangeRequestedBootKind, ExchangeBootKind>
      readonly amountCents: MoneyCents
      readonly effectiveDate?: string | null
    }

/**
 * Entrada para revisão autoritativa no servidor antes da confirmação: verifica versões atuais,
 * elegibilidade, custos vigentes, mesma origem de aquisição, disponibilidade de SKUs e
 * sugestão proporcional / validação do ajuste manual (D-07 parcial).
 */
export interface ReviewExchangeInput {
  readonly companyId: string
  readonly exchangeDate: string
  readonly allocationMode?: ExchangeAllocationMode
  readonly deliveredItems: readonly ReviewExchangeDeliveredItemInput[]
  readonly receivedItems: readonly ReviewExchangeReceivedItemInput[]
  readonly boot: ReviewExchangeBootInput
  readonly hasSharedExchangeExpenses?: boolean
}

export interface ReviewedExchangeDeliveredItem {
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly operationalStatus: ItemOperationalStatus
  readonly currentVersion: number
  readonly versionMatchesExpected: boolean
  readonly originAcquisition: InventoryOriginSummary | null
  readonly priorOriginExchangeId: string | null
  readonly priorChainDepth: number
  /** Data de entrada conhecida em `inventory_items.entry_date` (`null` se ausente; jamais presumida). */
  readonly itemEntryDate: string | null
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly directCostEntryCount: number
  readonly originCostBasisCents: MoneyCents | null
  readonly listedPriceCents: MoneyCents | null
  readonly agreedValueCents: MoneyCents
  readonly eligible: boolean
  readonly ineligibilityReason: ExchangeItemIneligibilityReason | null
}

export interface ReviewedExchangeReceivedItem {
  readonly lineIndex: number
  readonly sku: string
  readonly skuAvailable: boolean
  readonly conflictingItemId: string | null
  readonly duplicateSkuInDraft: boolean
  readonly category: string
  readonly title: string
  readonly condition: ItemCondition
  readonly initialOperationalStatus: ExchangeReceivedInitialStatus
  readonly agreedValueCents: MoneyCents
  readonly listedPriceCents: MoneyCents | null
  readonly allocatedOriginCostCents: MoneyCents | null
  readonly allocatedBootReceivedCents: MoneyCents | null
  readonly carriedCostBasisCents: MoneyCents | null
}

export interface ExchangeReviewSnapshot {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly reviewedAt: string
  readonly canConfirm: boolean
  readonly deliveredItems: readonly ReviewedExchangeDeliveredItem[]
  readonly receivedItems: readonly ReviewedExchangeReceivedItem[]
  readonly breakdown: ExchangeBreakdown | null
  readonly blockingIssues: readonly ExchangeScopeGuardIssue[]
}

export interface ConfirmExchangeDeliveredItemInput {
  readonly itemId: string
  /** Versão da unidade conferida na revisão (trava otimista contra concorrência com venda/reserva). */
  readonly expectedVersion: number
  /**
   * Custo de origem total (`allocated + direct`) conferido na revisão (opcional; quando enviado,
   * protege contra lançamento técnico/custo direto concorrente entre revisão e confirmação).
   */
  readonly expectedOriginCostBasisCents?: MoneyCents
  readonly agreedValueCents: MoneyCents
}

export interface ConfirmExchangeReceivedItemInput {
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly brand?: string | null
  readonly model?: string | null
  readonly serialNumber?: string | null
  readonly condition: ItemCondition
  readonly initialOperationalStatus: ExchangeReceivedInitialStatus
  readonly agreedValueCents: MoneyCents
  readonly listedPriceCents?: MoneyCents | null
  /**
   * Divisão de custo de origem revisada pelo proprietário:
   * - Em `allocationMode = 'proportional'`: opcional (ou enviada como snapshot conferido para
   *   validação de consistência contra o cálculo determinístico do servidor).
   * - Em `allocationMode = 'manual'`: obrigatória em todas as linhas, fechando exatamente o total.
   */
  readonly allocatedOriginCostCents?: MoneyCents | null
  /**
   * Divisão da volta recebida revisada pelo proprietário:
   * - Em `allocationMode = 'proportional'`: opcional (ou enviada como snapshot conferido).
   * - Em `allocationMode = 'manual'` com volta > 0: obrigatória em todas as linhas, fechando o total.
   */
  readonly allocatedBootReceivedCents?: MoneyCents | null
  readonly notes?: string | null
}

export type ConfirmExchangeBootInput =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'received_now'
      readonly amountCents: MoneyCents
      /** Data efetiva de entrada da volta no caixa (ISO `YYYY-MM-DD`). */
      readonly effectiveDate: string
      readonly paymentMethod?: PaymentMethod | null
      readonly notes?: string | null
    }

/**
 * Comando atômico e idempotente de confirmação de troca (CA-09 / CA-10 / CA-51).
 * Aceita 1:1 ou múltiplas unidades da mesma origem de aquisição, com rateio proporcional
 * padrão ou ajuste manual revisado e confirmação explícita do proprietário (`true`).
 */
export interface ConfirmExchangeInput {
  readonly companyId: string
  readonly idempotencyKey: string
  /** Data efetiva da troca (ISO `YYYY-MM-DD`); define `entry_date` das recebidas e `business_date` dos eventos. */
  readonly exchangeDate: string
  readonly allocationMode: ExchangeAllocationMode
  /** Confirmação explícita na conferência da divisão de custo, volta e valores atribuídos (D-07). */
  readonly allocationConfirmedByUser: true
  readonly deliveredItems: readonly ConfirmExchangeDeliveredItemInput[]
  readonly receivedItems: readonly ConfirmExchangeReceivedItemInput[]
  readonly boot: ConfirmExchangeBootInput
  readonly counterpartyName?: string | null
  readonly counterpartyContact?: string | null
  readonly evidenceSummary?: string | null
  readonly notes?: string | null
}

export interface ConfirmExchangeDeliveredItemReceipt {
  readonly itemId: string
  readonly sku: string
  readonly versionBefore: number
  readonly versionAfter: number
  readonly previousStatus: ItemOperationalStatus
  readonly newStatus: 'traded'
  readonly tradedOutEventId: string
  readonly originAcquisitionId: string | null
  readonly originCostBasisCents: MoneyCents
  readonly agreedValueCents: MoneyCents
}

export interface ConfirmExchangeReceivedItemReceipt {
  readonly itemId: string
  readonly sku: string
  readonly version: number
  readonly operationalStatus: ExchangeReceivedInitialStatus
  readonly tradedInEventId: string
  readonly originAcquisitionId: string | null
  readonly originExchangeId: string
  readonly chainDepth: number
  readonly allocatedOriginCostCents: MoneyCents
  readonly allocatedBootReceivedCents: MoneyCents
  readonly carriedCostBasisCents: MoneyCents
  readonly agreedValueCents: MoneyCents
  readonly listedPriceCents: MoneyCents | null
}

export interface ConfirmExchangeResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly exchangeId: string
  readonly status: ExchangeStatus
  readonly originScope: ExchangeOriginScope
  readonly originTraceabilityKind: ExchangeOriginTraceabilityKind
  readonly allocationMode: ExchangeAllocationMode
  readonly allocationConfirmedByUser: boolean
  readonly version: number
  readonly exchangeDate: string
  readonly deliveredItems: readonly ConfirmExchangeDeliveredItemReceipt[]
  readonly receivedItems: readonly ConfirmExchangeReceivedItemReceipt[]
  readonly boot: {
    readonly kind: ExchangeBootKind
    readonly amountCents: MoneyCents
    readonly effectiveDate: string | null
    readonly cashEntryId: string | null
    readonly paymentMethod: PaymentMethod | null
  }
  readonly originCostBasisTotalCents: MoneyCents
  readonly carriedCostBasisTotalCents: MoneyCents
  readonly cashInflowCents: MoneyCents
  readonly recoveryDeltaOnExchangeCents: MoneyCents
  readonly remainingCostToRecoverCents: MoneyCents
  readonly recognizedRevenueOnExchangeCents: MoneyCents
  readonly recognizedProfitOnExchangeCents: SignedMoneyCents
  readonly deliveredAgreedTotalCents: MoneyCents
  readonly receivedAgreedTotalCents: MoneyCents
  readonly agreedBalanceDifferenceCents: SignedMoneyCents
  readonly recordedAt: string
}

export type ReconciledExchangeCommand =
  | { readonly status: 'in_progress' }
  | { readonly status: 'not_found' }
  | { readonly status: 'abandoned' }
  | {
      readonly status: 'completed'
      readonly commandType: 'confirm_exchange'
      readonly result: ConfirmExchangeResult
    }

export type AbandonedExchangeCommand =
  | { readonly outcome: 'abandoned' }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'confirm_exchange'
      readonly result: ConfirmExchangeResult
    }

export interface ExchangesService {
  listExchanges(
    companyId: string,
    query?: Partial<ExchangeListQuery>,
  ): Promise<ExchangeResult<ExchangeListPage>>
  getExchangeDetail(companyId: string, exchangeId: string): Promise<ExchangeResult<ExchangeDetail>>
  getItemLineage(companyId: string, itemId: string): Promise<ExchangeResult<ExchangeLineageChain>>
  queryEligibleItems(
    companyId: string,
    query?: EligibleExchangeItemsQuery,
  ): Promise<ExchangeResult<EligibleExchangeItemsPage>>
  getEligibleItemsByIds(
    companyId: string,
    itemIds: readonly string[],
  ): Promise<ExchangeResult<EligibleExchangeItemsByIdsResult>>
  reviewExchange(input: ReviewExchangeInput): Promise<ExchangeResult<ExchangeReviewSnapshot>>
  confirmExchange(input: ConfirmExchangeInput): Promise<ExchangeResult<ConfirmExchangeResult>>
  checkCommandResult(
    companyId: string,
    commandType: ExchangeCommandType,
    idempotencyKey: string,
  ): Promise<ExchangeResult<ReconciledExchangeCommand>>
  abandonCommand(
    companyId: string,
    commandType: ExchangeCommandType,
    idempotencyKey: string,
  ): Promise<ExchangeResult<AbandonedExchangeCommand>>
}

/**
 * Assinatura de montagem de `ExchangesSection` (proposta final para
 * `src/components/exchanges/ExchangesSection.tsx`, reservada para Claude após aprovação
 * deste checkpoint pelo Codex, e integrada ao `App.tsx`, Estoque, Vendas e Financeiro
 * pelo Antigravity na etapa de integração).
 */
export interface ExchangesSectionProps {
  readonly userId: string
  readonly companyId: string
  readonly service: ExchangesService | null
  readonly initialExchangeId?: string | null
  readonly initialDeliveredItemIds?: readonly string[]
  readonly initialView?: 'list' | 'create'
  readonly detailBackLabel?: string
  readonly onDetailBackOverride?: () => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenFinance?: () => void
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}
