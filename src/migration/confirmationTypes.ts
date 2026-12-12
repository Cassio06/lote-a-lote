import type {
  AggregateMoneyCents,
  CurrencyCode,
  IdempotentCommandResult,
  LegacyBusinessDate,
  LegacyDatePrecision,
  LegacyRowProvenance,
  MoneyCents,
} from '../domain/contracts'
import type { MigrationLimits } from './limits'
import type {
  InformedAmountSource,
  PreparedProvenance,
  RowClassificationKind,
  RowIssue,
} from './types'

/**
 * Contrato aditivo de revisão, conferência, conflitos e confirmação idempotente
 * do histórico legado (MIG-02 · RF-10 · CA-25 a CA-30 e CA-33).
 *
 * Limites estritos deste checkpoint:
 * - Reaproveita tipos de dinheiro (`MoneyCents`, `AggregateMoneyCents`), data legada
 *   (`LegacyBusinessDate`, `LegacyDatePrecision`) e proveniência (`LegacyRowProvenance`,
 *   `PreparedProvenance`).
 * - Separa estritamente:
 *   1. Identidade canônica anti-duplicata por linha (`companyId + contentSha256 + sheetIndex + rowNumber`),
 *      imune a `fileName` e `mappingVersion` (CA-27).
 *   2. Hash canônico do conteúdo/pedido (`contentHash` / `requestHash`), que vincula
 *      todo o conteúdo validado e persistido (incluindo `original`, `provenance` completa,
 *      `auditFiles`, `revised`, decisões de conflito com candidatos reconhecidos e `expectedReviewVersion`).
 *   3. Hash de contexto server-side da revisão (`reviewContextHash`), que vincula o dia
 *      de negócio confiável do servidor e o conjunto exato de conflitos/candidatos apresentados.
 * - Fronteira server-only: autoria (`confirmedByUserId`), instante (`confirmedAt`),
 *   escopo/vínculo ativo da empresa, fuso horário, `serverBusinessDate` e registros
 *   existentes são sempre resolvidos pelo servidor — nunca aceitos como entrada confiável do cliente.
 * - Não cria migrations, não persiste em banco, não altera `src/App.tsx` nem
 *   `src/components/migration/**`, e não produz efeito operacional (caixa, estoque,
 *   venda operacional ou garantia).
 */

/**
 * Versão atual do contrato. A v2 acrescenta o custo ausente declarado (D-11). Lotes e recibos
 * gravados na v1 continuam válidos e recuperáveis.
 */
export const MIGRATION_CONFIRMATION_CONTRACT_VERSION = 'mig-02-contract.v2' as const

/** Versão anterior do contrato, ainda presente em lotes e recibos já gravados. */
export const MIGRATION_CONFIRMATION_LEGACY_CONTRACT_VERSION = 'mig-02-contract.v1' as const

export type MigrationConfirmationPersistedContractVersion =
  | typeof MIGRATION_CONFIRMATION_CONTRACT_VERSION
  | typeof MIGRATION_CONFIRMATION_LEGACY_CONTRACT_VERSION

/**
 * Rótulo gravado nos hashes de conteúdo e de contexto. Permanece na v1 de propósito: o mesmo
 * pedido antigo precisa gerar o mesmo hash depois da v2, para que chaves de idempotência e
 * recibos antigos continuem recuperáveis.
 */
export const MIGRATION_CONFIRMATION_HASH_CONTRACT_TAG = 'mig-02-contract.v1' as const

export interface MigrationBatchConfirmationLimits {
  readonly maxSalesRowsPerBatch: number
  readonly maxExpenseRowsPerBatch: number
  readonly maxAuditFilesPerBatch: number
  readonly maxRowIdLength: number
  readonly maxFileNameLength: number
  readonly maxSheetNameLength: number
  readonly maxMappingVersionLength: number
  readonly maxFieldTextLength: number
  readonly maxNotesLength: number
  readonly maxSimilarCandidatesPerRow: number
  readonly maxAcknowledgedCandidatesPerRow: number
  readonly maxQuantityPerRow: number
  readonly maxUnitAmountCents: number
}

export const MIGRATION_BATCH_CONFIRMATION_LIMITS: MigrationBatchConfirmationLimits = {
  maxSalesRowsPerBatch: 2_000,
  maxExpenseRowsPerBatch: 500,
  maxAuditFilesPerBatch: 24,
  maxRowIdLength: 256,
  maxFileNameLength: 512,
  maxSheetNameLength: 256,
  maxMappingVersionLength: 64,
  maxFieldTextLength: 2_000,
  maxNotesLength: 2_000,
  maxSimilarCandidatesPerRow: 200,
  maxAcknowledgedCandidatesPerRow: 200,
  maxQuantityPerRow: 1_000_000,
  maxUnitAmountCents: 100_000_000_000,
} as const

export type MigrationCommandType = 'confirm_migration_batch'

export type MigrationPendingDecisionId = 'D-11' | 'D-18' | 'D-11_D-18' | 'PRODUCT'

export type MigrationPendingScopeReason =
  | 'consolidation_with_operational_pending_d11_d18'
  | 'expense_operational_scope_pending_d11_d18'
  | 'ongoing_operation_acquisition_link_pending_d11_d18'
  | 'existing_record_link_or_merge_pending_d11_d18'
  | 'same_origin_revision_policy_pending_d11_d18'
  | 'batch_reversal_policy_pending_d11_d18'
  | 'bulk_zero_confirmation_pending_product'
  | 'report_export_pending_product'
  | 'initial_stock_opening_belongs_to_mig03'
  | 'patrimony_snapshot_belongs_to_mig04'

export interface MigrationPendingPoliciesSummary {
  readonly consolidationWithOperational: 'pending_d11_d18_approval'
  readonly expenseOperationalScope: 'pending_d11_d18_approval'
  readonly ongoingOperationLinkPolicy: 'pending_d11_d18_approval'
  readonly existingRecordLinkOrMergePolicy: 'pending_d11_d18_approval'
  readonly batchReversalPolicy: 'pending_d11_d18_approval'
  readonly bulkZeroConfirmationPolicy: 'pending_product_decision'
  readonly reportExportPolicy: 'pending_product_decision'
  readonly expenseDefaultBasePolicy: 'explicit_user_choice_no_silent_default'
  readonly initialStockOpeningScope: 'deferred_to_mig03'
  readonly patrimonySnapshotsScope: 'deferred_to_mig04'
}

export const MIGRATION_PENDING_POLICIES_SNAPSHOT: MigrationPendingPoliciesSummary = {
  consolidationWithOperational: 'pending_d11_d18_approval',
  expenseOperationalScope: 'pending_d11_d18_approval',
  ongoingOperationLinkPolicy: 'pending_d11_d18_approval',
  existingRecordLinkOrMergePolicy: 'pending_d11_d18_approval',
  batchReversalPolicy: 'pending_d11_d18_approval',
  bulkZeroConfirmationPolicy: 'pending_product_decision',
  reportExportPolicy: 'pending_product_decision',
  expenseDefaultBasePolicy: 'explicit_user_choice_no_silent_default',
  initialStockOpeningScope: 'deferred_to_mig03',
  patrimonySnapshotsScope: 'deferred_to_mig04',
} as const

/**
 * Identidade canônica anti-duplicata de uma linha de planilha (CA-27):
 * composta estritamente por empresa, hash SHA-256 do conteúdo e posição na aba
 * (`sheetIndex` + `rowNumber`).
 *
 * `fileName` e `mappingVersion` ficam na trilha de auditoria (`MigrationAuditProvenance`)
 * e no `requestHash` do comando, mas nunca tornam o mesmo conteúdo+posição uma venda
 * ou despesa nova.
 */
export interface CanonicalRowOrigin {
  readonly companyId: string
  readonly contentSha256: string
  readonly sheetIndex: number
  readonly rowNumber: number
}

/**
 * Proveniência de auditoria unificada entre preparação local (MIG-01) e registro
 * legado persistido (FND-03 `LegacyRowProvenance`).
 *
 * Em submissões vindas do cliente, `importedByUserId` e `importedAt` não são
 * autoritativos — o servidor deriva autoria, instante e escopo da sessão.
 */
export interface MigrationAuditProvenance extends LegacyRowProvenance {
  readonly sheetIndex: number
  readonly preparedAt: string
}

export interface MigrationAuditFileEntry {
  readonly fileName: string
  readonly contentSha256: string
  readonly sheetName: string
  readonly sheetIndex: number
  readonly mappingVersion: string
  readonly preparedAt: string
}

/**
 * Contexto estritamente server-side (nunca aceito como entrada confiável do cliente).
 * Resolvido pelo servidor a partir da sessão autenticada, `public.companies.timezone`
 * e leitura transacional sob trava dos registros legados da empresa.
 */
export interface MigrationServerValidationContext {
  /** Data de negócio atual da empresa resolvida no servidor (`YYYY-MM-DD`). */
  readonly serverBusinessDate?: string | null
  /** Fuso horário IANA da empresa resolvido no servidor (ex.: `America/Sao_Paulo`). */
  readonly serverTimezone?: string | null
  /** Registros legados já confirmados da empresa lidos no servidor. */
  readonly existingRecords?: readonly ExistingLegacyRecordSummary[]
  /** Limites de validação ativos no servidor. */
  readonly limits?: MigrationLimits
}

export type MigrationSalesRowDisposition =
  | 'confirm_legacy_sale'
  | 'keep_in_review'
  | 'ignore'
  | 'ongoing_operation_link_pending_decision'

export type MigrationExpenseRowDisposition =
  | 'confirm_legacy_expense'
  | 'keep_in_review'
  | 'ignore'

export type MigrationEditableSalesField =
  | 'productName'
  | 'quantity'
  | 'unitCostCents'
  | 'unitSalePriceCents'
  | 'competence'
  | 'disposition'
  | 'conflictResolution'
  | 'ongoingAcquisitionRef'
  | 'subtotals'
  | 'row'

export type MigrationEditableExpenseField =
  | 'label'
  | 'inputMode'
  | 'percentBasisPoints'
  | 'baseKind'
  | 'baseCents'
  | 'fixedAmountCents'
  | 'competence'
  | 'acceptance'
  | 'scope'
  | 'disposition'
  | 'conflictResolution'
  | 'row'

export type MigrationRowValidationCode =
  | 'invalid_company_scope'
  | 'invalid_row_id'
  | 'duplicate_row_id_in_batch'
  | 'invalid_origin_identity'
  | 'invalid_provenance'
  | 'duplicate_origin_in_batch'
  | 'missing_product_name'
  | 'numeric_product_name_requires_confirmation'
  | 'missing_quantity_blocks_confirmation'
  | 'zero_quantity_blocks_legacy_sale'
  | 'invalid_quantity'
  | 'quantity_out_of_range'
  | 'missing_unit_cost_blocks_confirmation'
  | 'explicit_zero_cost_requires_confirmation'
  | 'cost_absent_and_zero_confirmed_exclusive'
  | 'cost_absent_conflicts_with_value'
  | 'absent_cost_ignores_informed_total'
  | 'invalid_unit_cost'
  | 'missing_unit_sale_price_blocks_confirmation'
  | 'explicit_zero_sale_price_requires_confirmation'
  | 'invalid_unit_sale_price'
  | 'value_out_of_range'
  | 'subtotal_overflow'
  | 'subtotal_divergence_requires_confirmation'
  | 'missing_competence_period'
  | 'invalid_competence_date'
  | 'future_business_date_not_allowed'
  | 'exact_origin_already_confirmed'
  | 'same_origin_revision_pending_decision'
  | 'similarity_conflict_unresolved'
  | 'similarity_candidates_partial_coverage'
  | 'conflict_candidates_changed'
  | 'invalid_conflict_action'
  | 'missing_expense_label'
  | 'control_row_forbidden_as_expense'
  | 'expense_mode_conflict_requires_single_choice'
  | 'missing_expense_amount'
  | 'explicit_zero_expense_requires_confirmation'
  | 'invalid_expense_amount'
  | 'missing_expense_percent'
  | 'invalid_expense_percent'
  | 'missing_expense_base'
  | 'invalid_expense_base'
  | 'expense_calculation_overflow'
  | 'expense_divergence_requires_confirmation'
  | 'expense_acceptance_required'
  | 'pending_decision_scope'
  | 'empty_batch_selection'
  | 'batch_limit_exceeded'
  | 'unexpected_payload_fields'
  | 'review_version_mismatch'
  | 'effect_confirmation_required'
  | 'missing_idempotency_key'

export interface MigrationFieldValidationError {
  readonly rowId: string | null
  readonly rowKind: 'sales' | 'expense' | 'batch'
  readonly field: MigrationEditableSalesField | MigrationEditableExpenseField | 'batch'
  readonly code: MigrationRowValidationCode
  readonly severity: 'error' | 'warning'
  readonly message: string
  readonly pendingDecisionId?: MigrationPendingDecisionId
  readonly scopeGuardReason?: MigrationPendingScopeReason
}

/**
 * Confirmações explícitas de zero por linha e por campo (CA-26 / D-11/D-18).
 * Zero informado ou digitado nunca é aceito silenciosamente; cada campo exige gesto
 * isolado e desfazível por linha.
 */
export interface MigrationExplicitZeroConfirmations {
  readonly unitCostZeroConfirmed: boolean
  readonly unitSalePriceZeroConfirmed: boolean
  /**
   * Escolha explícita "Não sei quanto custou" (D-11): o custo fica ausente, nunca zero.
   * Só vale com `unitCostCents` nulo e é excludente com `unitCostZeroConfirmed`.
   * Na forma canônica só aparece quando verdadeira.
   */
  readonly unitCostAbsentConfirmed?: boolean
}

export interface MigrationExpenseExplicitZeroConfirmations {
  readonly fixedAmountZeroConfirmed: boolean
  readonly percentZeroConfirmed: boolean
}

/**
 * Referência opcional para a classificação "operação em andamento" (ex.: PC ainda
 * em venda parcial), preservando escopo de empresa e versão esperada sem antecipar
 * a regra financeira de vínculo (pendente D-11/D-18).
 */
export interface MigrationOngoingAcquisitionRef {
  readonly acquisitionId: string
  readonly expectedVersion?: number | null
  readonly note?: string | null
}

/**
 * Valores originais extraídos da planilha, preservados imutavelmente para auditoria
 * e comparação lado a lado com os valores revisados pelo usuário (CA-25/CA-26).
 */
export interface MigrationSalesOriginalSnapshot {
  readonly rawProductName: string | null
  readonly normalizedProductName: string | null
  readonly isNumericProductName: boolean
  readonly rawQuantity: string | null
  readonly quantity: number | null
  readonly rawUnitCost: string | null
  readonly unitCostCents: MoneyCents | null
  readonly isExplicitZeroCost: boolean
  readonly rawUnitSalePrice: string | null
  readonly unitSalePriceCents: MoneyCents | null
  readonly isExplicitZeroSalePrice: boolean
  readonly informedTotalCostCents: MoneyCents | null
  readonly informedTotalCostSource: InformedAmountSource
  readonly informedTotalRevenueCents: MoneyCents | null
  readonly informedTotalRevenueSource: InformedAmountSource
  readonly suggestedCompetence: LegacyBusinessDate
  readonly originalIssues: readonly RowIssue[]
}

export interface MigrationSalesRevisedValues {
  readonly productName: string | null
  readonly numericProductNameConfirmed: boolean
  readonly quantity: number | null
  readonly unitCostCents: MoneyCents | null
  readonly unitSalePriceCents: MoneyCents | null
  readonly zeroConfirmations: MigrationExplicitZeroConfirmations
  readonly subtotalDivergenceConfirmed: boolean
  readonly competence: LegacyBusinessDate
  readonly notes?: string | null
}

export type MigrationConflictKind =
  | 'exact_origin_already_confirmed'
  | 'similar_cross_file_record'
  | 'concurrent_session_conflict'

export type MigrationConflictSourceScope =
  | 'existing_record'
  | 'intra_batch_cross_file'
  | 'existing_and_intra_batch'

export type MigrationConflictAction =
  | 'keep_existing_history'
  | 'import_as_distinct_occurrence'
  | 'discard_as_same_record'
  | 'keep_in_review_decide_later'
  | 'link_existing_pending_decision'
  | 'refresh_review'

export type MigrationSimilarityDecision =
  | 'import_as_distinct_occurrence'
  | 'discard_as_same_record'
  | 'keep_in_review_decide_later'
  | 'link_existing_pending_decision'

export type MigrationExactOriginDecision =
  | 'keep_existing_history'
  | 'link_existing_pending_decision'

/**
 * Decisão de conflito por linha vinculada explicitamente ao conjunto de candidatos
 * apresentado na revisão (`acknowledgedCandidateIds`).
 *
 * Para `similar_cross_file_record`, `acknowledgedCandidateIds` deve cobrir todos
 * os `candidateIds` efetivamente expostos (registros já persistidos e/ou linhas
 * candidatas de outro arquivo no mesmo lote). Se surgir novo candidato não
 * reconhecido, a validação exige nova revisão (`conflict_candidates_changed`).
 */
export interface MigrationRowConflictResolution {
  readonly action: MigrationSimilarityDecision | MigrationExactOriginDecision
  readonly targetExistingRecordId?: string | null
  readonly acknowledgedCandidateIds?: readonly string[]
  readonly note?: string | null
}

export interface MigrationConflictFieldComparison {
  readonly field: string
  readonly label: string
  readonly incomingDisplay: string
  readonly existingDisplay: string
  readonly comparison: 'equal' | 'different'
}

export interface ExistingLegacyRecordSummary {
  readonly recordId: string
  readonly recordKind: 'legacy_sale' | 'legacy_expense'
  readonly companyId: string
  readonly canonicalOriginKey: string
  readonly provenance: MigrationAuditProvenance
  readonly productOrLabel: string
  readonly competence: LegacyBusinessDate
  readonly quantity: number | null
  readonly unitCostCents: MoneyCents | null
  readonly unitSalePriceCents: MoneyCents | null
  readonly totalCostCents: MoneyCents | null
  readonly totalRevenueCents: MoneyCents | null
  readonly expenseAmountCents: MoneyCents | null
  readonly expensePercentBasisPoints: number | null
}

/**
 * Resumo de uma linha concorrente de outro arquivo (`contentSha256` distinto)
 * carregada conjuntamente no mesmo lote (CA-28 em rodada conjunta).
 */
export interface IntraBatchSimilarRowSummary {
  readonly candidateId: string
  readonly rowId: string
  readonly rowKind: 'sales' | 'expense'
  readonly canonicalOriginKey: string
  readonly provenance: PreparedProvenance
  readonly productOrLabel: string
  readonly competence: LegacyBusinessDate
  readonly quantity: number | null
  readonly unitCostCents: MoneyCents | null
  readonly unitSalePriceCents: MoneyCents | null
  readonly expenseAmountCents: MoneyCents | null
  readonly expensePercentBasisPoints: number | null
}

export type MigrationConflictCandidateCoverage = 'complete' | 'partial_bounded'

export interface MigrationRowConflictDetail {
  readonly kind: MigrationConflictKind
  readonly sourceScope: MigrationConflictSourceScope
  readonly resolutionScope: 'per_row'
  readonly allowedActions: readonly MigrationConflictAction[]
  /**
   * Lista ordenada e única dos identificadores dos candidatos efetivamente
   * apresentados nesta revisão (`existing:<recordId>` / `batch:<rowId>` ou IDs
   * normalizados), usada para vincular a decisão do usuário ao conjunto visto.
   */
  readonly candidateIds: readonly string[]
  /**
   * Contagem total de candidatos semelhantes encontrados pelo servidor (pode
   * exceder `candidateIds.length` quando o limite acotado `maxSimilarCandidatesPerRow`
   * é atingido).
   */
  readonly totalCandidateCount?: number
  /**
   * Indica se todos os candidatos semelhantes couberam na lista auditável (`complete`)
   * ou se houve truncamento acotado (`partial_bounded`, que bloqueia importação como
   * ocorrência distinta e mantém alternativas operacionais como revisão/descarte).
   */
  readonly candidateCoverage?: MigrationConflictCandidateCoverage
  /** Quantidade de candidatos semelhantes omitidos além do limite acotado por linha. */
  readonly omittedCandidateCount?: number
  readonly revisionDiffersFromExisting: boolean
  readonly existingRecord: ExistingLegacyRecordSummary | null
  readonly similarRecords: readonly ExistingLegacyRecordSummary[]
  readonly intraBatchSimilarRows: readonly IntraBatchSimilarRowSummary[]
  readonly fieldComparisons: readonly MigrationConflictFieldComparison[]
  readonly message: string
}

export interface MigrationSalesRowSubmissionInput {
  readonly rowId: string
  readonly selected: boolean
  readonly provenance: PreparedProvenance
  readonly original: MigrationSalesOriginalSnapshot
  readonly revised: MigrationSalesRevisedValues
  readonly disposition: MigrationSalesRowDisposition
  readonly conflictResolution?: MigrationRowConflictResolution | null
  readonly ongoingAcquisitionRef?: MigrationOngoingAcquisitionRef | null
}

export type LegacyExpenseInputMode =
  | 'fixed_amount'
  | 'percentage_of_base'
  | 'percentage_with_confirmed_override'

export type LegacyExpenseBaseKind =
  | 'selected_sales_revenue'
  | 'sheet_calculated_revenue'
  | 'sheet_control_revenue'
  | 'manual_confirmed_base'

/**
 * Escopo solicitado para uma despesa legada.
 * - `legacy_period_history`: registra 1 lançamento no histórico legado mensal, sem
 *   criar desembolso de caixa nem misturar automaticamente ao lucro operacional.
 * - Demais opções dependem das decisões pendentes D-11/D-18 e retornam bloqueio
 *   tipado `pending_decision_scope`.
 */
export type MigrationExpenseScopeRequest =
  | 'legacy_period_history'
  | 'operational_deal_link_pending_decision'
  | 'consolidated_profit_deduction_pending_decision'

export interface MigrationExpenseOriginalSnapshot {
  readonly label: string
  readonly sourceRowKind: RowClassificationKind
  readonly percentBasisPoints: number | null
  readonly rawPercentText: string | null
  readonly baseCents: MoneyCents | null
  readonly calculatedAmountCents: MoneyCents | null
  readonly informedAmountCents: MoneyCents | null
  readonly informedAmountSource: InformedAmountSource
  readonly divergenceCents: MoneyCents | null
  readonly hasFormula: boolean
  readonly originalIssues: readonly RowIssue[]
}

export interface MigrationExpenseRevisedValues {
  readonly label: string
  readonly inputMode: LegacyExpenseInputMode
  readonly percentBasisPoints: number | null
  readonly baseKind: LegacyExpenseBaseKind | null
  readonly baseCents: MoneyCents | null
  readonly fixedAmountCents: MoneyCents | null
  readonly zeroConfirmations: MigrationExpenseExplicitZeroConfirmations
  readonly divergenceConfirmed: boolean
  readonly acceptedByUser: boolean
  readonly competence: LegacyBusinessDate
  readonly scopeRequest: MigrationExpenseScopeRequest
  readonly notes?: string | null
}

export interface MigrationExpenseRowSubmissionInput {
  readonly rowId: string
  readonly selected: boolean
  readonly provenance: PreparedProvenance
  readonly original: MigrationExpenseOriginalSnapshot
  readonly revised: MigrationExpenseRevisedValues
  readonly disposition: MigrationExpenseRowDisposition
  readonly conflictResolution?: MigrationRowConflictResolution | null
}

export type MigrationRowReviewState =
  | 'ready_to_confirm'
  | 'revised_ready'
  | 'zero_confirmation_required'
  | 'pending_review'
  | 'validation_error'
  | 'conflict_unresolved'
  | 'already_existing_same_origin'
  | 'excluded_from_selection'
  | 'ignored'
  | 'pending_decision_blocked'

export interface MigrationRowEffectDeclaration {
  readonly affectsLegacyHistory: boolean
  readonly createsCashEntry: false
  readonly createsStockItem: false
  readonly createsOperationalSale: false
  readonly createsWarranty: false
  readonly turnoverEligible: boolean
}

export interface ReviewedSalesRowResult {
  readonly rowId: string
  readonly canonicalOriginKey: string
  readonly selected: boolean
  readonly disposition: MigrationSalesRowDisposition
  readonly reviewState: MigrationRowReviewState
  readonly wasRevisedByUser: boolean
  readonly calculatedTotalCostCents: MoneyCents | null
  readonly calculatedTotalRevenueCents: MoneyCents | null
  readonly totalCostDivergenceCents: MoneyCents | null
  readonly totalRevenueDivergenceCents: MoneyCents | null
  readonly hasConfirmedZeroCost: boolean
  /** Custo declarado como desconhecido pelo usuário (D-11); nunca é zero. */
  readonly hasConfirmedAbsentCost: boolean
  readonly hasConfirmedZeroSalePrice: boolean
  readonly conflict: MigrationRowConflictDetail | null
  readonly fieldErrors: readonly MigrationFieldValidationError[]
  readonly effects: MigrationRowEffectDeclaration
}

export interface ReviewedExpenseRowResult {
  readonly rowId: string
  readonly canonicalOriginKey: string
  readonly selected: boolean
  readonly disposition: MigrationExpenseRowDisposition
  readonly reviewState: MigrationRowReviewState
  readonly wasRevisedByUser: boolean
  readonly singleRecordGuarantee: true
  readonly cashImpactStatus: 'not_paid_not_cash'
  readonly calculatedAmountCents: MoneyCents | null
  readonly resolvedAmountCents: MoneyCents | null
  readonly divergenceCents: MoneyCents | null
  readonly roundingAdjusted: boolean
  readonly conflict: MigrationRowConflictDetail | null
  readonly fieldErrors: readonly MigrationFieldValidationError[]
  readonly effects: MigrationRowEffectDeclaration
}

/**
 * Declaração explícita de não-efeitos operacionais da confirmação de histórico
 * legado (RF-10 §3.10.4 · CA-29/CA-30).
 */
export interface MigrationNonEffectsDeclaration {
  readonly createsCashEntries: false
  readonly createsStockItems: false
  readonly createsOperationalSales: false
  readonly createsWarranties: false
  readonly altersOperationalProfit: false
  readonly recordsDayWhenMonthOnly: false
}

export const MIGRATION_LEGACY_NON_EFFECTS: MigrationNonEffectsDeclaration = {
  createsCashEntries: false,
  createsStockItems: false,
  createsOperationalSales: false,
  createsWarranties: false,
  altersOperationalProfit: false,
  recordsDayWhenMonthOnly: false,
} as const

/**
 * Contagens e totais exatos por período de competência (usados tanto no pré-voo
 * "O que esta confirmação faz" quanto no relatório final do lote).
 */
export interface MigrationCompetenceSummary {
  readonly competenceKey: string
  readonly precision: LegacyDatePrecision
  readonly competenceYear: number | null
  readonly competenceMonth: number | null
  readonly dayRecorded: boolean
  readonly salesConfirmedCount: number
  readonly salesKeptInReviewCount: number
  readonly salesIgnoredCount: number
  readonly salesAlreadyExistingCount: number
  readonly salesExcludedCount: number
  readonly salesMissingCostCount: number
  readonly salesMissingQuantityCount: number
  readonly salesConfirmedZeroCostCount: number
  /** Vendas confirmadas com custo declarado como desconhecido. */
  readonly salesConfirmedAbsentCostCount: number
  readonly salesConfirmedZeroSalePriceCount: number
  readonly salesTotalCostAggregateCents: AggregateMoneyCents
  readonly salesTotalRevenueAggregateCents: AggregateMoneyCents
  readonly salesTotalQuantity: number
  readonly expensesConfirmedCount: number
  readonly expensesKeptInReviewCount: number
  readonly expensesIgnoredCount: number
  readonly expensesAlreadyExistingCount: number
  readonly expensesTotalAggregateCents: AggregateMoneyCents
}

export interface MigrationBatchEffectSummary {
  readonly currencyCode: CurrencyCode
  readonly totalSubmittedSalesRows: number
  readonly totalSubmittedExpenseRows: number
  readonly unselectedCandidateRowsCount: number
  readonly salesReadyToConfirmCount: number
  readonly salesKeptInReviewCount: number
  readonly salesIgnoredCount: number
  readonly salesAlreadyExistingCount: number
  readonly salesBlockedCount: number
  readonly expensesReadyToConfirmCount: number
  readonly expensesKeptInReviewCount: number
  readonly expensesIgnoredCount: number
  readonly expensesAlreadyExistingCount: number
  readonly expensesBlockedCount: number
  readonly conflictsTotalCount: number
  readonly conflictsUnresolvedCount: number
  readonly conflictsResolvedAsDistinctCount: number
  readonly confirmedZeroFieldsCount: number
  /** Vendas confirmadas com custo desconhecido; o total de custo soma só os custos informados. */
  readonly confirmedAbsentCostCount: number
  readonly totalSalesCostAggregateCents: AggregateMoneyCents
  readonly totalSalesRevenueAggregateCents: AggregateMoneyCents
  readonly totalSalesQuantity: number
  readonly totalExpensesAggregateCents: AggregateMoneyCents
  readonly byCompetence: readonly MigrationCompetenceSummary[]
  readonly nonEffects: MigrationNonEffectsDeclaration
}

/**
 * Entrada do pré-voo vinda do cliente.
 *
 * Fronteira server-only: não aceita `serverBusinessDate`, `serverTimezone`,
 * `confirmedByUserId`, `confirmedAt` nem `existingRecords` do cliente — esses
 * contextos confiáveis são sempre resolvidos no servidor (`MigrationServerValidationContext`).
 */
export interface ReviewMigrationBatchInput {
  readonly companyId: string
  readonly auditFiles: readonly MigrationAuditFileEntry[]
  readonly salesRows: readonly MigrationSalesRowSubmissionInput[]
  readonly expenseRows: readonly MigrationExpenseRowSubmissionInput[]
  readonly unselectedCandidateRowsCount?: number
}

export interface ReviewMigrationBatchResult {
  readonly contractVersion: MigrationConfirmationPersistedContractVersion
  readonly companyId: string
  /**
   * Hash SHA-256 canônico do conteúdo validado do pedido (inclui `auditFiles`,
   * `provenance` completa, `original`, `revised`, seleção, disposições e decisões
   * de conflito com candidatos reconhecidos).
   */
  readonly contentHash: string
  /**
   * Hash SHA-256 do contexto confiável server-side efetivamente apresentado nesta
   * revisão (`serverBusinessDate`, `serverTimezone` e conjunto exato de conflitos
   * e candidatos detectados no banco e no lote).
   */
  readonly reviewContextHash: string
  /**
   * Token opaco da revisão em duas partes (`${contentHash}.${reviewContextHash}`):
   * - Alterar seleção, valores, originais, proveniência ou `auditFiles` altera `contentHash`
   *   e invalida a revisão localmente ou no servidor (`review_version_mismatch`).
   * - Alteração concorrente no servidor (novo conflito/origem confirmada ou mudança de
   *   dia de negócio) altera `reviewContextHash` no primeiro commit (`concurrent_conflict_detected`).
   */
  readonly reviewVersion: string
  /** Data de negócio resolvida pelo servidor usada na validação (informativa). */
  readonly resolvedServerBusinessDate: string | null
  readonly canConfirm: boolean
  readonly salesRows: readonly ReviewedSalesRowResult[]
  readonly expenseRows: readonly ReviewedExpenseRowResult[]
  readonly fieldErrors: readonly MigrationFieldValidationError[]
  readonly batchErrors: readonly MigrationFieldValidationError[]
  readonly effectSummary: MigrationBatchEffectSummary
  readonly pendingPolicies: MigrationPendingPoliciesSummary
}

export interface ConfirmMigrationBatchInput extends ReviewMigrationBatchInput {
  readonly idempotencyKey: string
  readonly expectedReviewVersion: string
  readonly userConfirmedEffect: boolean
}

/**
 * Mapa explícito dos IDs efetivamente persistidos pelo banco para cada linha/despesa
 * confirmada na transação, impedindo geração artificial de IDs em código de domínio.
 */
export interface PersistedMigrationRecordIds {
  readonly salesRecordIdsByRowId: Readonly<Record<string, string>>
  readonly expenseRecordIdsByRowId: Readonly<Record<string, string>>
}

export type MigrationSalesRowOutcomeStatus =
  | 'confirmed_legacy_sale'
  | 'already_processed_same_origin'
  | 'kept_in_review'
  | 'ignored'
  | 'not_selected'
  | 'blocked_conflict'
  | 'blocked_validation'
  | 'blocked_pending_decision'

export type MigrationExpenseRowOutcomeStatus =
  | 'confirmed_legacy_expense'
  | 'already_processed_same_origin'
  | 'kept_in_review'
  | 'ignored'
  | 'not_selected'
  | 'blocked_conflict'
  | 'blocked_validation'
  | 'blocked_pending_decision'

export interface MigrationSalesRowOutcome {
  readonly rowId: string
  readonly canonicalOriginKey: string
  readonly provenance: MigrationAuditProvenance
  readonly disposition: MigrationSalesRowDisposition
  readonly outcomeStatus: MigrationSalesRowOutcomeStatus
  readonly createdLegacyRecordId: string | null
  readonly existingRecordId: string | null
  readonly competence: LegacyBusinessDate
  readonly calculatedTotalCostCents: MoneyCents | null
  readonly calculatedTotalRevenueCents: MoneyCents | null
  readonly conflictDecision: MigrationRowConflictResolution | null
  readonly reason: string
  readonly fieldErrors: readonly MigrationFieldValidationError[]
}

export interface MigrationExpenseRowOutcome {
  readonly rowId: string
  readonly canonicalOriginKey: string
  readonly provenance: MigrationAuditProvenance
  readonly disposition: MigrationExpenseRowDisposition
  readonly outcomeStatus: MigrationExpenseRowOutcomeStatus
  readonly singleRecordGuarantee: true
  readonly cashImpactStatus: 'not_paid_not_cash'
  readonly createdLegacyExpenseId: string | null
  readonly existingRecordId: string | null
  readonly competence: LegacyBusinessDate
  readonly resolvedAmountCents: MoneyCents | null
  readonly conflictDecision: MigrationRowConflictResolution | null
  readonly reason: string
  readonly fieldErrors: readonly MigrationFieldValidationError[]
}

export interface MigrationBatchReversalState {
  readonly policyStatus: 'pending_d11_d18_approval'
  readonly undoAvailable: false
  readonly cascadeDeleteForbidden: true
  readonly dependencyCheckRequired: true
  readonly reason: string
}

export const MIGRATION_REVERSAL_PENDING_STATE: MigrationBatchReversalState = {
  policyStatus: 'pending_d11_d18_approval',
  undoAvailable: false,
  cascadeDeleteForbidden: true,
  dependencyCheckRequired: true,
  reason:
    'A reversão de lotes confirmados não está disponível. A exclusão em cascata permanece proibida.',
} as const

export interface ConfirmMigrationBatchResult {
  readonly contractVersion: MigrationConfirmationPersistedContractVersion
  readonly batchId: string
  readonly companyId: string
  readonly executionId: string
  readonly idempotencyKey: string
  readonly contentHash: string
  readonly reviewContextHash: string
  readonly reviewVersion: string
  readonly replayed: boolean
  readonly atomicityMode: 'atomic_logical_batch'
  /** Derivado exclusivamente da sessão autenticada no servidor. */
  readonly confirmedByUserId: string
  /** Derivado exclusivamente do relógio do servidor. */
  readonly confirmedAt: string
  readonly auditFiles: readonly MigrationAuditFileEntry[]
  readonly rowOutcomes: readonly MigrationSalesRowOutcome[]
  readonly expenseOutcomes: readonly MigrationExpenseRowOutcome[]
  readonly summary: MigrationBatchEffectSummary
  readonly reversalState: MigrationBatchReversalState
  readonly pendingPolicies: MigrationPendingPoliciesSummary
}

export type MigrationConfirmationErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'not_found'
  | 'validation'
  | 'review_version_mismatch'
  | 'conflict_unresolved'
  | 'concurrent_conflict_detected'
  | 'pending_decision_scope'
  | 'idempotency_conflict'
  | 'command_abandoned'
  | 'network'
  | 'unknown'

/**
 * Distingue resultado incerto (falha de rede ou erro desconhecido onde o servidor
 * pode já ter confirmado o lote) de recusa determinística (onde nada foi gravado).
 */
export function isUncertainMigrationOutcome(code: MigrationConfirmationErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

export type MigrationServiceResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: MigrationConfirmationErrorCode
      readonly message: string
      readonly fieldErrors?: readonly MigrationFieldValidationError[]
      readonly batchErrors?: readonly MigrationFieldValidationError[]
      readonly currentReviewVersion?: string
      readonly conflictingRowIds?: readonly string[]
      readonly pendingDecisionId?: MigrationPendingDecisionId
      readonly scopeGuardReason?: MigrationPendingScopeReason
    }

export type MigrationCommandCheckStatus = 'completed' | 'in_progress' | 'abandoned' | 'not_found'

export type MigrationCommandCheckResult =
  | {
      readonly status: 'completed'
      readonly executionId: string
      readonly receipt: ConfirmMigrationBatchResult
    }
  | {
      readonly status: 'in_progress' | 'abandoned' | 'not_found'
      readonly executionId: string | null
      readonly receipt: null
    }

export type MigrationCommandAbandonResult =
  | {
      readonly status: 'completed'
      readonly executionId: string
      readonly receipt: ConfirmMigrationBatchResult
    }
  | {
      readonly status: 'abandoned'
      readonly executionId: string
      readonly receipt: null
    }

export interface MigrationBatchListQuery {
  readonly limit?: number
  readonly offset?: number
}

export interface MigrationBatchListItem {
  readonly batchId: string
  readonly companyId: string
  readonly idempotencyKey: string
  readonly reviewVersion: string
  readonly confirmedByUserId: string
  readonly confirmedAt: string
  readonly fileCount: number
  readonly salesConfirmedCount: number
  readonly expensesConfirmedCount: number
  readonly keptInReviewCount: number
  readonly alreadyExistingCount: number
  readonly reversalState: MigrationBatchReversalState
}

export interface MigrationBatchListResult {
  readonly companyId: string
  readonly items: readonly MigrationBatchListItem[]
  readonly totalCount: number
  readonly limit: number
  readonly offset: number
}

export interface MigrationBatchDetail {
  readonly batch: ConfirmMigrationBatchResult
}

/**
 * Contrato do serviço de confirmação da MIG-02 a ser injetado na UI
 * (`src/components/migration/`) na etapa de implementação paralela.
 *
 * Sem comando de reversão/exclusão neste checkpoint: a política de desfazer
 * permanece tipada em `reversalState` aguardando D-11/D-18.
 */
export interface MigrationConfirmationService {
  reviewBatch(
    input: ReviewMigrationBatchInput,
  ): Promise<MigrationServiceResult<ReviewMigrationBatchResult>>
  confirmBatch(
    input: ConfirmMigrationBatchInput,
  ): Promise<MigrationServiceResult<ConfirmMigrationBatchResult>>
  checkCommandResult(
    companyId: string,
    commandType: MigrationCommandType,
    idempotencyKey: string,
  ): Promise<MigrationServiceResult<MigrationCommandCheckResult>>
  abandonCommand(
    companyId: string,
    commandType: MigrationCommandType,
    idempotencyKey: string,
  ): Promise<MigrationServiceResult<MigrationCommandAbandonResult>>
  listImportBatches(
    companyId: string,
    query?: MigrationBatchListQuery,
  ): Promise<MigrationServiceResult<MigrationBatchListResult>>
  getImportBatchDetail(
    companyId: string,
    batchId: string,
  ): Promise<MigrationServiceResult<MigrationBatchDetail>>
}

export type MigrationIdempotentExecutionRecord = IdempotentCommandResult<ConfirmMigrationBatchResult>
