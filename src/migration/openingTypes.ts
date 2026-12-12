import type {
  AggregateMoneyCents,
  ItemCondition,
  ItemOperationalStatus,
  LegacyBusinessDate,
  MoneyCents,
} from '../domain/contracts'
import type {
  ExistingLegacyRecordSummary,
  MigrationAuditFileEntry,
  MigrationAuditProvenance,
  MigrationConflictFieldComparison,
} from './confirmationTypes'

/**
 * Contrato aditivo de abertura e conciliação (MIG-03 · RF-10 §3.10.4 · CA-29, CA-31 e CA-43).
 *
 * Limites estritos deste checkpoint:
 * - Somente tipos e invariantes. Sem migration, sem persistência, sem alteração em
 *   `src/App.tsx` ou `src/components/**`, sem arquivo real e sem efeito operacional.
 * - Reaproveita MIG-02 (`MigrationAuditProvenance`, `MigrationAuditFileEntry`,
 *   `ExistingLegacyRecordSummary`, `MigrationConflictFieldComparison`), os contratos de
 *   dinheiro (`MoneyCents`, `AggregateMoneyCents`), de data legada (`LegacyBusinessDate`)
 *   e de estoque (`ItemCondition`, `ItemOperationalStatus`).
 * - Mantém quatro universos separados e nunca os soma implicitamente: histórico legado
 *   mensal (MIG-02), operação detalhada (NEG), caixa/obrigações (FIN) e patrimônio (MIG-04).
 * - A abertura é uma fotografia na data de referência. Ela não recria vendas,
 *   recebimentos, despesas ou pagamentos anteriores e nunca presume dívida liquidada.
 */

export const OPENING_LEGACY_CONTRACT_VERSION = 'mig-03-contract.v3' as const
export const OPENING_CONTRACT_VERSION = 'mig-03-contract.v4' as const
export type OpeningPersistedContractVersion =
  | typeof OPENING_LEGACY_CONTRACT_VERSION
  | typeof OPENING_CONTRACT_VERSION

/**
 * Resumo server-side do razão `public.cash_entries` até `referenceDate` (inclusive),
 * vinculado à revisão atestada pelo usuário (D-CAIXA-01).
 */
export interface OpeningCashCutoffContext {
  readonly referenceDate: string
  readonly cutoffSemantics: 'end_of_day_inclusive'
  readonly entryCount: number
  readonly inflowsCents: AggregateMoneyCents
  readonly outflowsCents: AggregateMoneyCents
}

/** Limite do recorte mensal devolvido pelo servidor (janela de competências até o corte). */
export const OPENING_MONTHLY_HISTORY_PROOF_MAX_MONTHS = 120

/**
 * Base mensal do histórico até o corte, calculada no servidor quando o pedido opta por ela
 * (`includeMonthlyHistoryProof: true`). Protocolo aditivo em `mig-03-contract.v4`: sem a opção a
 * chave não existe no pedido nem na resposta, e o `reviewContextHash` é exatamente o anterior.
 * Nunca carrega valor financeiro: só um digest, a competência inicial e a contagem de meses.
 *
 * - `available`: há base mensal; `sourceMonthsDigest` (SHA-256 hex) entra no `reviewContextHash`.
 * - `empty`: não há histórico mensal até o corte.
 * - `unavailable`: o servidor não pôde ler a base (não é "vazio"; nada se conclui).
 */
export type OpeningMonthlyHistoryProof =
  | {
      readonly status: 'available'
      readonly sourceMonthsDigest: string
      readonly windowFromMonth: string
      readonly monthCount: number
    }
  | { readonly status: 'empty' }
  | { readonly status: 'unavailable' }

/** Opções do transporte Supabase da abertura. Tudo opt-in: o padrão é o protocolo anterior. */
export interface OpeningSupabaseServiceOptions {
  /** Pede ao servidor a base mensal até o corte na revisão e na confirmação. Padrão: `false`. */
  readonly includeMonthlyHistoryProof?: boolean
}

/**
 * Evidência selada na confirmação da abertura (`public.opening_cash_coverage_evidence`).
 * Sempre ausente (`null`) em aberturas `mig-03-contract.v3` confirmadas antes da v4.
 */
export interface PersistedOpeningCashCutoffEvidence {
  readonly contractVersion: 'bi04-opening-cash-proof.v1'
  readonly companyId?: string
  readonly openingId?: string
  readonly referenceDate: string
  readonly cutoffSemantics: 'end_of_day_inclusive'
  readonly serverTimezone: string
  readonly boundReviewVersion: string
  readonly cutoffEntryCount: number
  readonly cutoffInflowsCents: AggregateMoneyCents
  readonly cutoffOutflowsCents: AggregateMoneyCents
}

/**
 * Versão dos critérios de detecção (sugestão de estoque e candidatos de sobreposição).
 * Entra no `reviewContextHash`: mudar o critério invalida revisões abertas.
 */
export const OPENING_DETECTION_CRITERIA_VERSION = 'mig-03-detection.v1' as const

export type OpeningCommandType = 'confirm_opening'

// ---------------------------------------------------------------------------
// Decisões de negócio ainda abertas (identificadas, nunca resolvidas pelo contrato)
// ---------------------------------------------------------------------------

/**
 * Cada identificador aponta uma decisão que o contrato NÃO elege. O código só tipa a
 * fronteira e bloqueia ou sinaliza o que depende da decisão.
 */
export type OpeningPendingDecisionId =
  | 'MIG03-CUTOFF-REAL'
  | 'MIG03-CUTOFF-INCLUSIVITY'
  | 'MIG03-STRADDLING-METHOD'
  | 'MIG03-RESERVED-UNITS'
  | 'MIG03-PARTIAL-OPENING'
  | 'MIG03-CASH-BOXES'
  | 'MIG03-OBLIGATION-DETAIL'
  | 'MIG03-OVERLAP-VALUE-PRECEDENCE'
  | 'MIG03-OVERLAP-CARDINALITY'
  | 'MIG03-REOPENING'
  | 'MIG03-NEGATIVE-CASH'

export interface OpeningPendingDecisionDescriptor {
  readonly id: OpeningPendingDecisionId
  /** Decisão de origem em DECISOES.md (D-11/D-18) ou `PRODUCT` quando é nova. */
  readonly origin: 'D-11_D-18' | 'D-10_D-15' | 'PRODUCT'
  readonly question: string
  /** O que o contrato faz enquanto a decisão não existe. */
  readonly contractBehavior: string
}

export interface OpeningPendingPoliciesSummary {
  readonly cutoffRealDateAndValues: 'pending_d11_d18_approval'
  readonly cutoffInclusivity: 'pending_product_decision'
  readonly straddlingMonthMethod: 'pending_product_decision'
  readonly reservedUnitsAtOpening: 'pending_product_decision'
  readonly partialOpening: 'pending_product_decision'
  readonly cashBoxes: 'pending_d10_d15'
  readonly obligationDetail: 'aggregate_only_until_decision'
  readonly overlapValuePrecedence: 'pending_product_decision'
  readonly overlapCardinality: 'one_to_one_until_decision'
  readonly reopening: 'one_opening_per_company_until_decision'
  readonly negativeCash: 'rejected_until_decision'
}

export const OPENING_PENDING_POLICIES_SNAPSHOT: OpeningPendingPoliciesSummary = {
  cutoffRealDateAndValues: 'pending_d11_d18_approval',
  cutoffInclusivity: 'pending_product_decision',
  straddlingMonthMethod: 'pending_product_decision',
  reservedUnitsAtOpening: 'pending_product_decision',
  partialOpening: 'pending_product_decision',
  cashBoxes: 'pending_d10_d15',
  obligationDetail: 'aggregate_only_until_decision',
  overlapValuePrecedence: 'pending_product_decision',
  overlapCardinality: 'one_to_one_until_decision',
  reopening: 'one_opening_per_company_until_decision',
  negativeCash: 'rejected_until_decision',
} as const

export const OPENING_PENDING_DECISIONS: readonly OpeningPendingDecisionDescriptor[] = [
  {
    id: 'MIG03-CUTOFF-REAL',
    origin: 'D-11_D-18',
    question:
      'Qual é a data de corte real e quais são os valores reais de caixa, a receber e a pagar? Cássio aprova antes do ensaio privado (MIG-05).',
    contractBehavior:
      'Aceita qualquer data válida e não futura como entrada sintética. Nenhum valor real é codificado nem presumido.',
  },
  {
    id: 'MIG03-CUTOFF-INCLUSIVITY',
    origin: 'PRODUCT',
    question:
      'A fotografia reflete o fim do dia da data de referência (inclusiva) ou o início dele (exclusiva)?',
    contractBehavior:
      'Proposta provisória: fim do dia, inclusiva. Só afeta a detecção de mês atravessado e a data limite de entrada de unidades.',
  },
  {
    id: 'MIG03-STRADDLING-METHOD',
    origin: 'PRODUCT',
    question:
      'Como conciliar um mês legado atravessado pelo corte? Quais evidências bastam e o mês entra no consolidado depois disso?',
    contractBehavior:
      'Registra apenas a atestação explícita do usuário. Não deduz dia, não rateia valores e mantém o mês fora do consolidado até a decisão.',
  },
  {
    id: 'MIG03-RESERVED-UNITS',
    origin: 'PRODUCT',
    question:
      'Como representar na abertura uma unidade já reservada (reserva e sinal anteriores ao corte) sem recriar caixa nem obrigação de sinal?',
    contractBehavior:
      'Aceita o status `reserved` na entrada, mas bloqueia a confirmação com `reserved_unit_pending_decision`.',
  },
  {
    id: 'MIG03-PARTIAL-OPENING',
    origin: 'PRODUCT',
    question:
      'Pode confirmar a abertura só com parte das naturezas de saldo (por exemplo, só estoque)?',
    contractBehavior:
      'Exige as três naturezas (caixa, a receber, a pagar) declaradas ou com zero confirmado. Natureza ausente bloqueia.',
  },
  {
    id: 'MIG03-CASH-BOXES',
    origin: 'D-10_D-15',
    question: 'O saldo de caixa de abertura é único ou separado por caixa (D-10/D-15, P1)?',
    contractBehavior: 'Um único saldo de caixa por empresa. Caixas separados ficam fora deste contrato.',
  },
  {
    id: 'MIG03-OBLIGATION-DETAIL',
    origin: 'PRODUCT',
    question:
      'Contas a receber e a pagar entram como total agregado ou por documento/contraparte, com vencimento?',
    contractBehavior:
      'Total agregado obrigatório. Detalhamento opcional, com soma exata igual ao total e vencimento nunca deduzido.',
  },
  {
    id: 'MIG03-OVERLAP-VALUE-PRECEDENCE',
    origin: 'D-11_D-18',
    question:
      'Quando venda detalhada e candidata legada vinculadas divergem em valor, qual fonte prevalece no consolidado?',
    contractBehavior:
      'Nenhuma prevalece. O par vinculado com divergência fica `pending_value_decision` e fora do consolidado. As duas fontes continuam consultáveis.',
  },
  {
    id: 'MIG03-OVERLAP-CARDINALITY',
    origin: 'D-11_D-18',
    question:
      'Uma linha legada agregada pode cobrir várias vendas detalhadas (ou o contrário)?',
    contractBehavior: 'Vínculo estritamente 1:1. Qualquer outra relação é recusada com `overlap_link_not_one_to_one`.',
  },
  {
    id: 'MIG03-REOPENING',
    origin: 'PRODUCT',
    question:
      'É permitido corrigir ou refazer uma abertura já confirmada? Com qual evento compensatório?',
    contractBehavior:
      'Uma abertura confirmada por empresa. Nova tentativa é recusada com `opening_already_confirmed`.',
  },
  {
    id: 'MIG03-NEGATIVE-CASH',
    origin: 'PRODUCT',
    question: 'O caixa de abertura pode ser negativo (conta descoberta)?',
    contractBehavior: 'Valor negativo é rejeitado (`balance_amount_invalid`). Zero exige confirmação explícita.',
  },
] as const

// ---------------------------------------------------------------------------
// Limites
// ---------------------------------------------------------------------------

export interface OpeningLimits {
  readonly maxStockUnitsPerBatch: number
  readonly maxUnitsPerSourceRow: number
  readonly maxOverlapDecisionsPerBatch: number
  readonly maxStraddlingDecisionsPerBatch: number
  readonly maxBreakdownItemsPerBalance: number
  readonly maxFieldTextLength: number
  /** Limites do cadastro de estoque (`inventory_items`): a abertura não cria unidade que o estoque recusa. */
  readonly maxItemTitleLength: number
  readonly maxItemCategoryLength: number
  readonly maxNotesLength: number
  readonly maxAcknowledgedCandidatesPerPair: number
  /** Teto de sugestões de unidade existente exibidas por unidade. Precisa ser <= o teto de reconhecimento. */
  readonly maxSuggestionsPerUnit: number
  /** Teto de ids de registros legados listados por mês atravessado. A contagem é sempre exata. */
  readonly maxStraddlingRecordIds: number
  /** Teto de ids de registros legados posteriores ao corte listados. A contagem é sempre exata. */
  readonly maxAfterCutoffRecordIds: number
  /** Teto de pares candidatos exibidos por linha legada. Precisa ser <= o teto de reconhecimento. */
  readonly maxOverlapPairsPerLegacyRecord: number
  /**
   * Teto de linhas legadas com candidatos listadas por revisão. As que passam do teto contam
   * como não revisadas e rebaixam a cobertura da fonte legada para `partial_bounded`.
   */
  readonly maxOverlapLegacyReviews: number
  readonly maxUnitCostCents: number
  readonly maxBalanceCents: bigint
}

export const OPENING_LIMITS: OpeningLimits = {
  maxStockUnitsPerBatch: 5_000,
  maxUnitsPerSourceRow: 1_000,
  maxOverlapDecisionsPerBatch: 2_000,
  maxStraddlingDecisionsPerBatch: 120,
  maxBreakdownItemsPerBalance: 2_000,
  maxFieldTextLength: 2_000,
  maxItemTitleLength: 160,
  maxItemCategoryLength: 80,
  maxNotesLength: 2_000,
  maxAcknowledgedCandidatesPerPair: 50,
  maxSuggestionsPerUnit: 20,
  maxStraddlingRecordIds: 200,
  maxAfterCutoffRecordIds: 50,
  maxOverlapPairsPerLegacyRecord: 20,
  maxOverlapLegacyReviews: 500,
  maxUnitCostCents: 100_000_000_000,
  maxBalanceCents: 100_000_000_000_000n,
} as const

// ---------------------------------------------------------------------------
// Corte: data de referência, escopo, fonte e responsável
// ---------------------------------------------------------------------------

export type OpeningSourceKind = 'spreadsheet_conference' | 'csv_template' | 'manual_conference'

/**
 * Entrada do cliente. A data é informada pelo usuário e validada no servidor contra
 * `serverBusinessDate`. Escopo (empresa) vem de `companyId` e é checado contra o
 * vínculo ativo da sessão. O responsável NÃO é entrada: o servidor grava `actorUserId`.
 */
export interface OpeningCutoffInput {
  /** `YYYY-MM-DD`. Nunca presumida pelo sistema e nunca tirada do nome de arquivo. */
  readonly referenceDate: string
  readonly sourceKind: OpeningSourceKind
  /** Descrição livre da fonte conferida (sem dados de planilha). */
  readonly sourceDescription: string
}

/** Registro server-side do corte confirmado. */
export interface OpeningCutoffRecord {
  readonly companyId: string
  readonly referenceDate: string
  readonly sourceKind: OpeningSourceKind
  readonly sourceDescription: string
  readonly confirmedByUserId: string
  readonly confirmedAt: string
  readonly serverTimezone: string
}

// ---------------------------------------------------------------------------
// Estoque físico: identidade por unidade, custo/data desconhecidos e vínculo de sugestão
// ---------------------------------------------------------------------------

/**
 * Situações aceitas na abertura. `reserved` é tipada, mas bloqueada por
 * `MIG03-RESERVED-UNITS`. Saídas (`sold`, `traded`, `discarded`) e manutenção não
 * fazem parte da abertura.
 */
export type OpeningStockStatus = Extract<
  ItemOperationalStatus,
  'available' | 'reserved' | 'pending_inspection'
>

export const OPENING_STOCK_STATUSES: readonly OpeningStockStatus[] = [
  'available',
  'reserved',
  'pending_inspection',
] as const

/**
 * Custo unitário. `unknown` nunca vira 0. `confirmed_zero` exige confirmação por unidade.
 * `declared.cents` é sempre positivo.
 */
export type OpeningUnitCost =
  | { readonly kind: 'declared'; readonly cents: MoneyCents }
  | { readonly kind: 'confirmed_zero'; readonly confirmedByUser: true }
  | { readonly kind: 'unknown' }

/**
 * Valores originais preservados lado a lado com os revisados. Nenhum é interpretado.
 */
export interface OpeningStockOriginalSnapshot {
  readonly rawProductName: string | null
  readonly rawQuantity: string | null
  readonly rawUnitCost: string | null
  readonly rawEntryDate: string | null
}

/**
 * Identidade canônica de UMA unidade física vinda de linha de planilha: a origem de linha
 * MIG-02 (`companyId::contentSha256::s{sheet}::r{row}`) mais a posição da unidade na linha.
 * `fileName` e `mappingVersion` ficam na auditoria e nunca criam unidade nova.
 */
export interface OpeningSpreadsheetUnitOrigin {
  readonly kind: 'spreadsheet_row'
  readonly companyId: string
  readonly contentSha256: string
  readonly sheetIndex: number
  readonly rowNumber: number
  /** 1..quantidade declarada da linha. */
  readonly unitOrdinal: number
}

/**
 * Origem de conferência manual: sem arquivo, hash, aba ou linha. O contrato nunca inventa
 * fonte de planilha para ela. Só vale com `sourceKind = 'manual_conference'`.
 */
export interface OpeningManualUnitOrigin {
  readonly kind: 'manual_entry'
  readonly companyId: string
  /** Identificador estável da entrada manual. Deve ser igual a `rowId` da unidade. */
  readonly entryId: string
  readonly unitOrdinal: number
}

export type OpeningUnitOrigin = OpeningSpreadsheetUnitOrigin | OpeningManualUnitOrigin

export type OpeningSuggestionBasis = 'serial_number' | 'sku' | 'title_and_condition'

/**
 * Candidata a unidade já registrada (server-side). Sugerir nunca vincula.
 */
export interface OpeningStockSuggestion {
  readonly existingItemId: string
  readonly basis: OpeningSuggestionBasis
}

export type OpeningStockDisposition =
  | 'create_physical_unit'
  | 'link_existing_unit'
  | 'keep_in_review'
  | 'ignore'

export interface OpeningStockUnitInput {
  /** Identificador estável e único no lote: `${rowId}#${unitOrdinal}`. */
  readonly unitKey: string
  readonly rowId: string
  readonly origin: OpeningUnitOrigin
  /** Quantidade declarada da linha de origem. `null` = ausente (nunca 0 ou 1). */
  readonly declaredRowQuantity: number | null
  /** Proveniência de planilha. `null` somente na conferência manual. */
  readonly provenance: MigrationAuditProvenance | null
  readonly selected: boolean
  readonly disposition: OpeningStockDisposition
  readonly original: OpeningStockOriginalSnapshot
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly status: OpeningStockStatus
  readonly unitCost: OpeningUnitCost
  /** Data de entrada. `month_only`/`unknown` nunca viram dia nem idade. */
  readonly entryDate: LegacyBusinessDate
  readonly listedPriceCents: MoneyCents | null
  /** Série só quando informada na origem. Nunca inventada para quantidade > 1. */
  readonly serialNumber: string | null
  /** Candidatas apresentadas na revisão. A decisão precisa reconhecer todas. */
  readonly acknowledgedSuggestionItemIds: readonly string[]
  /** Obrigatório (e só aceito) em `link_existing_unit`. */
  readonly linkTargetItemId: string | null
  readonly notes: string | null
}

export type OpeningStockUnitReviewState =
  | 'ready_to_create'
  | 'ready_to_link'
  | 'validation_error'
  | 'pending_decision_blocked'
  | 'suggestion_unacknowledged'
  | 'candidate_coverage_incomplete'
  | 'already_existing_same_origin'
  | 'kept_in_review'
  | 'ignored'
  | 'excluded_from_selection'

/** Unidade física já registrada na empresa (server-only). */
export interface ExistingStockUnitSummary {
  readonly itemId: string
  readonly companyId: string
  readonly sku: string
  readonly title: string
  readonly condition: ItemCondition
  readonly operationalStatus: ItemOperationalStatus
  readonly serialNumber: string | null
  /** Versão otimista do item (`inventory_items.version`). Entra no hash de contexto. */
  readonly version: number
  /** Custo atual do item. `null` = desconhecido. O vínculo nunca o altera. */
  readonly allocatedCostCents: MoneyCents | null
  /** Data de entrada atual do item (`YYYY-MM-DD`). `null` = desconhecida. */
  readonly entryDate: string | null
  /** Origem de abertura que já criou ou vinculou esta unidade, quando existir. */
  readonly openingUnitOriginKey: string | null
}

// ---------------------------------------------------------------------------
// Cobertura da busca de candidatos (padrão `candidateCoverage` da MIG-02)
// ---------------------------------------------------------------------------

/**
 * `complete`: a consulta server-side cobriu o recorte inteiro. `partial_bounded`: houve
 * corte por teto (`totalCount` > exibidos). `not_reviewed`: a consulta não foi feita ou o
 * servidor não declarou cobertura. Só `complete` transforma ausência de candidato em
 * evidência. As outras duas nunca autorizam importação distinta.
 */
export type OpeningLookupCoverage = 'complete' | 'partial_bounded' | 'not_reviewed'

export interface OpeningLookupCoverageDeclaration {
  /** Consulta de unidades físicas existentes (série exata e título+condição). */
  readonly stock: OpeningLookupCoverage
  /** Consulta de vendas legadas confirmadas da empresa. */
  readonly legacy: OpeningLookupCoverage
  /** Consulta de vendas operacionais da empresa. */
  readonly operational: OpeningLookupCoverage
}

export const OPENING_LOOKUP_NOT_REVIEWED: OpeningLookupCoverageDeclaration = {
  stock: 'not_reviewed',
  legacy: 'not_reviewed',
  operational: 'not_reviewed',
} as const

/**
 * Fronteira de consulta server-side. O servidor não varre a base por linha: resolve cada
 * chave por índice, filtrada por `company_id`, e lê no máximo `cap + 1` resultados para
 * detectar truncamento. O contrato puro reproduz essa fronteira sobre as listas fornecidas.
 */
export const OPENING_LOOKUP_BOUNDARY = {
  stock: {
    keys: ['serial_number (exato, normalizado)', 'title+condition (normalizados)'],
    scope: 'company_id + estoque físico (available, reserved, pending_inspection, in_maintenance, returned_for_inspection)',
    capLimit: 'maxSuggestionsPerUnit',
  },
  overlap: {
    keys: ['company_id + ano-mês de competência'],
    scope: 'vendas legadas confirmadas (legacy_sale) × vendas operacionais da empresa',
    capLimit: 'maxOverlapPairsPerLegacyRecord',
  },
  readUpTo: 'cap + 1 por consulta',
} as const

/**
 * `exact`: o total vem de uma contagem própria (indexada). `lower_bound`: só se sabe que há
 * pelo menos esse número. Ler `cap + 1` linhas NUNCA é publicado como total exato.
 */
export type OpeningCountKind = 'exact' | 'lower_bound'

/** Posição de um registro legado em relação à data de referência (corte inclusivo). */
export type OpeningLegacyCutoffPosition = 'before_cutoff' | 'straddling_month' | 'after_cutoff'

export type OpeningLegacyOverlapStatus = 'has_candidates' | 'candidates_truncated'

/**
 * Uma entrada por linha legada COM candidatos. Linhas sem nenhum candidato não são
 * listadas: viram agregados em `OpeningHistoryDigest` (verificado ou não revisado).
 */
export interface OpeningLegacyOverlapReview {
  readonly legacyRecordId: string
  readonly coverage: OpeningLookupCoverage
  readonly totalCandidateCount: number
  readonly countKind: OpeningCountKind
  readonly shownCandidateCount: number
  readonly status: OpeningLegacyOverlapStatus
  readonly position: OpeningLegacyCutoffPosition
  readonly legacyTotalRevenueCents: MoneyCents | null
  readonly legacyTotalCostCents: MoneyCents | null
}

export interface OpeningUnitLookupResult {
  readonly unitKey: string
  readonly totalCount: number
  readonly countKind: OpeningCountKind
  readonly coverage: OpeningLookupCoverage
  readonly suggestions: readonly OpeningStockSuggestion[]
}

export interface OpeningHistoryBucket {
  readonly count: number
  readonly revenueKnownCount: number
  readonly revenueAggregateCents: AggregateMoneyCents
  readonly costKnownCount: number
  readonly costAggregateCents: AggregateMoneyCents
}

/**
 * Agregados exatos do histórico, calculados no servidor sem trazer os registros. Os buckets
 * cobrem só linhas legadas SEM candidatos. As com candidatos aparecem em `legacyReviews`.
 */
export interface OpeningHistoryDigest {
  /** Todas as vendas operacionais da empresa. */
  readonly operational: OpeningHistoryBucket
  /**
   * Vendas operacionais com ajuste pós-venda (NEG-04). Os agregados usam o valor cobrado na
   * entrega e não descontam esses ajustes. Ausente quando a fonte não informa.
   */
  readonly operationalSalesWithAdjustmentsCount?: number
  /** Vendas legadas antes do corte, sem candidatos, com busca completa. */
  readonly legacyVerifiedNoCandidate: OpeningHistoryBucket
  /**
   * Vendas legadas antes do corte sem busca verificável: cobertura, competência desconhecida
   * ou candidatos fora do recorte de `legacyReviews`.
   */
  readonly legacyNotReviewedCount: number
  readonly straddling: {
    readonly competenceYear: number | null
    readonly competenceMonth: number | null
    /** Todos os tipos de registro legado no mês atravessado, com ou sem candidatos. */
    readonly recordCount: number
    readonly recordIds: readonly string[]
    readonly recordIdsTruncated: boolean
    /** Vendas legadas do mês atravessado fora de `legacyReviews`. */
    readonly salesWithoutCandidatesCount: number
  }
  readonly afterCutoff: {
    readonly recordCount: number
    readonly recordIds: readonly string[]
    readonly recordIdsTruncated: boolean
    readonly salesWithoutCandidatesCount: number
  }
}

/**
 * Digest e impressões digitais dos registros lidos. A impressão digital é o SHA-256 das
 * impressões por linha em ordem de id: qualquer mudança em qualquer registro (valor, versão
 * de mapeamento, hash do arquivo) altera a versão da revisão sem trazer o histórico.
 */
export interface OpeningHistoryContext {
  readonly digest: OpeningHistoryDigest
  readonly legacyFingerprint: string
  readonly operationalFingerprint: string
}

// ---------------------------------------------------------------------------
// Saldos de abertura por natureza
// ---------------------------------------------------------------------------

export type OpeningBalanceNature = 'cash' | 'receivable' | 'payable'

export const OPENING_BALANCE_NATURES: readonly OpeningBalanceNature[] = [
  'cash',
  'receivable',
  'payable',
] as const

export type OpeningBalanceAmount =
  | { readonly kind: 'declared'; readonly cents: MoneyCents }
  | { readonly kind: 'confirmed_zero'; readonly confirmedByUser: true }
  | { readonly kind: 'unknown' }

/**
 * Detalhamento opcional de a receber/a pagar. O vencimento é `LegacyBusinessDate` e
 * nunca é deduzido. O item não carrega estado de pagamento: o saldo representa o que
 * ainda estava em aberto na data de referência.
 */
export interface OpeningObligationBreakdownItem {
  readonly itemKey: string
  readonly label: string
  readonly counterpartyLabel: string | null
  readonly amountCents: MoneyCents
  readonly dueDate: LegacyBusinessDate
}

export interface OpeningBalanceInput {
  readonly nature: OpeningBalanceNature
  readonly amount: OpeningBalanceAmount
  /** Fotografia conferida pelo usuário. Sem isso o saldo não confirma. */
  readonly conferredByUser: boolean
  readonly conferenceNote: string | null
  /** Só para `receivable` e `payable`. A soma precisa ser exatamente o total. */
  readonly breakdown: readonly OpeningObligationBreakdownItem[] | null
}

// ---------------------------------------------------------------------------
// Sobreposição de fontes (CA-43)
// ---------------------------------------------------------------------------

/** Resumo server-only de venda operacional detalhada (NEG). */
export interface OperationalSaleSummary {
  readonly saleId: string
  readonly companyId: string
  readonly businessDate: string
  readonly itemTitles: readonly string[]
  readonly totalRevenueCents: MoneyCents
  readonly totalCostCents: MoneyCents | null
}

export type OverlapSimilarityBasis = 'same_month_same_revenue' | 'same_month_similar_label'

/**
 * Par candidato. A heurística só sugere. Nunca decide nem vincula sozinha.
 */
export interface OpeningOverlapCandidatePair {
  readonly pairKey: string
  readonly legacyRecordId: string
  readonly operationalSaleId: string
  readonly basis: readonly OverlapSimilarityBasis[]
  readonly fieldComparisons: readonly MigrationConflictFieldComparison[]
  readonly valuesDiverge: boolean
}

export type OpeningOverlapDecisionKind =
  | 'link_same_fact'
  | 'distinct_occurrences'
  | 'keep_unreconciled'

export interface OpeningOverlapDecisionInput {
  readonly pairKey: string
  readonly decision: OpeningOverlapDecisionKind
  /** Chaves de pares exibidos para a mesma linha legada. Precisa cobrir todos. */
  readonly acknowledgedPairKeys: readonly string[]
  readonly note: string | null
}

export type OpeningOverlapPairState =
  | 'linked'
  | 'pending_value_decision'
  | 'distinct'
  | 'unreconciled'

// ---------------------------------------------------------------------------
// Mês legado atravessado pelo corte (CA-29)
// ---------------------------------------------------------------------------

export type OpeningStraddlingMonthStatus = 'pending_reconciliation' | 'explicitly_reconciled'

export type OpeningStraddlingMonthDecision =
  | { readonly kind: 'keep_pending' }
  | {
      readonly kind: 'explicit_reconciliation'
      readonly userConfirmed: true
      readonly reconciliationNote: string
    }

export interface OpeningStraddlingMonthDecisionInput {
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly decision: OpeningStraddlingMonthDecision
}

export interface OpeningStraddlingMonth {
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly status: OpeningStraddlingMonthStatus
  readonly legacyRecordIds: readonly string[]
  /** Sempre `false`: a data exata de cada lado nunca é deduzida. */
  readonly sideOfCutoffDeduced: false
  /** Contagem exata de registros legados do mês. `legacyRecordIds` pode ser um recorte. */
  readonly legacyRecordCount: number
  readonly legacyRecordIdsTruncated: boolean
  /** Sempre `false` enquanto `MIG03-STRADDLING-METHOD` estiver aberta. */
  readonly includedInConsolidatedView: false
}

// ---------------------------------------------------------------------------
// Entradas e saídas do serviço
// ---------------------------------------------------------------------------

export interface ReviewOpeningInput {
  readonly companyId: string
  readonly cutoff: OpeningCutoffInput
  readonly auditFiles: readonly MigrationAuditFileEntry[]
  readonly stockUnits: readonly OpeningStockUnitInput[]
  /** Unidades candidatas desmarcadas fora do payload, só para a trilha de auditoria. */
  readonly unselectedCandidateUnitsCount: number
  readonly balances: readonly OpeningBalanceInput[]
  readonly overlapDecisions: readonly OpeningOverlapDecisionInput[]
  readonly straddlingMonthDecisions: readonly OpeningStraddlingMonthDecisionInput[]
}

export interface ConfirmOpeningInput extends ReviewOpeningInput {
  readonly idempotencyKey: string
  readonly expectedReviewVersion: string
  readonly userConfirmedEffect: true
}

/**
 * Contexto estritamente server-side. Nenhum destes campos é aceito do cliente.
 */
export interface OpeningServerValidationContext {
  readonly actorUserId?: string | null
  /** Papel do vínculo ativo na empresa (hoje só `owner`). */
  readonly membershipRole?: 'owner' | null
  readonly serverBusinessDate?: string | null
  readonly serverTimezone?: string | null
  readonly existingStockUnits?: readonly ExistingStockUnitSummary[]
  readonly existingLegacyRecords?: readonly ExistingLegacyRecordSummary[]
  readonly operationalSales?: readonly OperationalSaleSummary[]
  /**
   * Resultados já calculados pelo servidor por consulta indexada. Quando presentes, têm
   * precedência sobre a detecção sobre as listas acima (que servem a fixtures puras).
   */
  readonly unitLookups?: readonly OpeningUnitLookupResult[]
  readonly overlapDetection?: {
    readonly pairs: readonly OpeningOverlapCandidatePair[]
    readonly legacyReviews: readonly OpeningLegacyOverlapReview[]
  }
  readonly historyContext?: OpeningHistoryContext
  /** Evidência do razão de caixa até `referenceDate` capturada no servidor na revisão (D-CAIXA-01). */
  readonly cashCutoffContext?: OpeningCashCutoffContext | null
  /**
   * Base mensal até o corte, só quando o pedido optou por ela. Ausente (chave inexistente) mantém o
   * `reviewContextHash` byte a byte igual ao anterior; presente, entra no hash por extensão.
   */
  readonly monthlyHistoryProof?: OpeningMonthlyHistoryProof
  /** Cobertura declarada pelo servidor para cada consulta. Ausente = `not_reviewed`. */
  readonly lookupCoverage?: OpeningLookupCoverageDeclaration
  /** Abertura já confirmada da empresa, quando existir. */
  readonly existingOpening?: ExistingOpeningSummary | null
  readonly limits?: OpeningLimits
}

export interface ExistingOpeningSummary {
  readonly openingId: string
  readonly companyId: string
  readonly referenceDate: string
}

export type OpeningValidationCode =
  // lote e corte
  | 'invalid_company_id'
  | 'forbidden_server_field'
  | 'invalid_reference_date'
  | 'reference_date_in_future'
  | 'invalid_source'
  | 'invalid_audit_files'
  | 'unit_source_mismatch'
  | 'unit_provenance_not_in_audit_files'
  | 'opening_already_confirmed'
  | 'too_many_units'
  | 'duplicate_unit_key'
  | 'duplicate_unit_origin_in_batch'
  | 'company_scope_mismatch'
  // unidade
  | 'invalid_unit_key'
  | 'invalid_unit_origin'
  | 'quantity_unknown'
  | 'quantity_invalid'
  | 'unit_ordinal_out_of_range'
  | 'title_missing'
  | 'category_missing'
  | 'condition_invalid'
  | 'status_not_allowed'
  | 'reserved_unit_pending_decision'
  | 'cost_invalid'
  | 'cost_zero_requires_confirmation'
  | 'cost_unknown'
  | 'entry_date_invalid'
  | 'entry_date_after_reference_date'
  | 'entry_date_month_only'
  | 'entry_date_unknown'
  | 'listed_price_invalid'
  | 'serial_duplicate_in_batch'
  | 'suggestion_not_acknowledged'
  | 'suggestion_coverage_incomplete'
  | 'serial_already_registered'
  | 'link_value_differs_from_existing'
  | 'already_existing_same_origin'
  | 'link_target_missing'
  | 'link_target_not_allowed'
  | 'link_target_not_in_company'
  | 'link_target_not_physical'
  | 'link_target_duplicated_in_batch'
  // saldo
  | 'balance_nature_missing'
  | 'balance_nature_duplicated'
  | 'balance_amount_invalid'
  | 'balance_zero_requires_confirmation'
  | 'balance_amount_unknown'
  | 'balance_not_conferred'
  | 'breakdown_not_allowed'
  | 'breakdown_item_invalid'
  | 'breakdown_total_mismatch'
  // sobreposição e mês atravessado
  | 'overlap_decision_unknown_pair'
  | 'overlap_decision_duplicated'
  | 'overlap_not_acknowledged'
  | 'overlap_coverage_incomplete'
  | 'overlap_link_not_one_to_one'
  | 'overlap_values_diverge'
  | 'straddling_decision_unknown_month'
  | 'straddling_decision_duplicated'
  | 'straddling_reconciliation_not_confirmed'
  | 'straddling_month_pending'
  | 'legacy_record_after_cutoff'

export interface OpeningFieldValidationError {
  /** `unitKey`, `nature`, `pairKey` ou `YYYY-MM`. `null` quando é do lote. */
  readonly subjectId: string | null
  readonly subjectKind: 'unit' | 'balance' | 'overlap' | 'straddling_month' | 'batch'
  readonly field: string
  readonly code: OpeningValidationCode
  readonly severity: 'error' | 'warning'
  readonly message: string
  readonly pendingDecisionId?: OpeningPendingDecisionId
}

// ---------------------------------------------------------------------------
// Pendências
// ---------------------------------------------------------------------------

export type OpeningPendingKind =
  | 'cutoff_real_values_unapproved'
  | 'unit_cost_unknown'
  | 'unit_entry_date_unknown'
  | 'unit_entry_date_month_only'
  | 'unit_kept_in_review'
  | 'reserved_unit_decision'
  | 'straddling_month'
  | 'legacy_record_after_cutoff'
  | 'overlap_unreconciled'
  | 'overlap_value_divergence'
  | 'overlap_coverage_incomplete'
  | 'balance_nature_missing'

/**
 * `open`: segue visível e não foi tratada. `blocked_by_decision`: depende de decisão
 * aberta (`decisionId`). `resolved`: tratada de forma explícita e rastreável.
 */
export type OpeningPendingStatus = 'open' | 'blocked_by_decision' | 'resolved'

export interface OpeningPendingItem {
  readonly pendingId: string
  readonly kind: OpeningPendingKind
  readonly status: OpeningPendingStatus
  /** Se impede a confirmação da abertura. */
  readonly blocksConfirmation: boolean
  readonly subjectId: string
  readonly decisionId: OpeningPendingDecisionId | null
  readonly message: string
}

// ---------------------------------------------------------------------------
// Efeitos declarados e visão consolidada
// ---------------------------------------------------------------------------

/**
 * Efeitos que a abertura NUNCA produz, por contrato.
 */
export interface OpeningNonEffectsDeclaration {
  readonly recreatesPriorSales: false
  readonly recreatesPriorReceipts: false
  readonly recreatesPriorExpenses: false
  readonly createsCashMovementsFromHistory: false
  readonly createsInstallmentsFromMonthlyRows: false
  readonly assumesReceivableCollected: false
  readonly assumesPayableSettled: false
  readonly createsReservationsOrDeposits: false
  readonly deducesExactDates: false
  readonly feedsTurnoverOrStockAge: false
  readonly countsStockValueTwice: false
  readonly altersLegacyHistory: false
  readonly altersOperationalProfit: false
}

export const OPENING_NON_EFFECTS: OpeningNonEffectsDeclaration = {
  recreatesPriorSales: false,
  recreatesPriorReceipts: false,
  recreatesPriorExpenses: false,
  createsCashMovementsFromHistory: false,
  createsInstallmentsFromMonthlyRows: false,
  assumesReceivableCollected: false,
  assumesPayableSettled: false,
  createsReservationsOrDeposits: false,
  deducesExactDates: false,
  feedsTurnoverOrStockAge: false,
  countsStockValueTwice: false,
  altersLegacyHistory: false,
  altersOperationalProfit: false,
} as const

export type OpeningCostCoverage = 'complete' | 'partial' | 'none'

/**
 * Eixo próprio dos vínculos. Descreve o estado ATUAL das unidades já contabilizadas e as
 * diferenças em relação à planilha. Nada daqui soma ao estoque novo (`stock`).
 */
export interface OpeningLinkedUnitDifference {
  readonly unitKey: string
  readonly itemId: string
  readonly field: 'cost' | 'condition' | 'status' | 'entryDate'
  readonly sheetDisplay: string
  readonly currentDisplay: string
}

export interface OpeningLinkedStockEffectSummary {
  readonly linkedUnits: number
  /** Sempre `false`: nenhum valor da planilha é aplicado à unidade vinculada. */
  readonly sheetValuesApplied: false
  /** Sempre `false`: unidade vinculada já está no estoque e não é estoque novo. */
  readonly countedAsNewStock: false
  readonly byCurrentStatus: Readonly<Record<string, number>>
  readonly currentCostKnownUnits: number
  readonly currentCostUnknownUnits: number
  readonly currentKnownCostAggregateCents: AggregateMoneyCents
  readonly currentCostCoverage: OpeningCostCoverage
  readonly currentEntryDateKnownUnits: number
  readonly currentEntryDateUnknownUnits: number
  readonly differences: readonly OpeningLinkedUnitDifference[]
}

/** Efeito do estoque NOVO. Só unidades criadas entram nestes contadores e somas. */
export interface OpeningStockEffectSummary {
  readonly selectedUnits: number
  readonly unitsToCreate: number
  readonly unitsToLink: number
  readonly unitsKeptInReview: number
  readonly unitsIgnored: number
  readonly unitsExcluded: number
  readonly unitsAlreadyExisting: number
  readonly unitsBlocked: number
  readonly unselectedCandidateUnits: number
  readonly byStatus: {
    readonly available: number
    readonly reserved: number
    readonly pending_inspection: number
  }
  readonly costKnownUnits: number
  readonly costConfirmedZeroUnits: number
  readonly costUnknownUnits: number
  /** Soma exata só dos custos declarados. Nunca inclui desconhecidos como zero. */
  readonly knownCostAggregateCents: AggregateMoneyCents
  readonly costCoverage: OpeningCostCoverage
  readonly entryDateExactUnits: number
  readonly entryDateMonthOnlyUnits: number
  readonly entryDateUnknownUnits: number
  /** Unidades que poderão entrar em idade/giro: só com data exata. */
  readonly ageEligibleUnits: number
}

export interface OpeningBalanceEffectSummary {
  readonly nature: OpeningBalanceNature
  readonly state: 'declared' | 'confirmed_zero' | 'unknown' | 'missing'
  readonly amountCents: AggregateMoneyCents | null
  readonly breakdownItemsCount: number
  readonly breakdownTotalCents: AggregateMoneyCents | null
  /** Diferença exata entre total e soma do detalhamento. `null` sem detalhamento. */
  readonly breakdownDifferenceCents: AggregateMoneyCents | null
}

export interface OpeningEffectSummary {
  readonly referenceDate: string | null
  readonly stock: OpeningStockEffectSummary
  readonly linkedStock: OpeningLinkedStockEffectSummary
  readonly balances: readonly OpeningBalanceEffectSummary[]
  readonly overlap: OpeningOverlapSummary
  readonly straddlingMonths: readonly OpeningStraddlingMonth[]
  readonly nonEffects: OpeningNonEffectsDeclaration
}

export interface OpeningOverlapPairEvaluation {
  readonly pair: OpeningOverlapCandidatePair
  readonly state: OpeningOverlapPairState
}

export interface OpeningOverlapSummary {
  readonly legacyReviews: readonly OpeningLegacyOverlapReview[]
  /** Vendas legadas sem candidatos: verificadas (busca completa) ou não revisadas. */
  readonly legacyWithoutCandidates: {
    readonly verifiedCount: number
    readonly notReviewedCount: number
  }
  readonly candidatePairs: readonly OpeningOverlapPairEvaluation[]
  readonly linkedPairs: number
  readonly pendingValueDecisionPairs: number
  readonly distinctPairs: number
  readonly unreconciledPairs: number
}

/**
 * Prévia da visão consolidada. O mesmo fato aparece uma vez. Históricos não conciliados,
 * vinculados com divergência e meses atravessados ficam FORA do consolidado e continuam
 * consultáveis na própria fonte.
 */
export interface OpeningConsolidatedPreview {
  readonly legacyOnlyReconciledCount: number
  readonly operationalOnlyCount: number
  readonly linkedCountedOnceCount: number
  readonly distinctOccurrencesCount: number
  readonly excludedUnreconciledLegacyCount: number
  readonly excludedPendingValueLegacyCount: number
  readonly excludedStraddlingMonthLegacyCount: number
  /** Legado sem consulta de sobreposição verificável: ausência de par não prova nada. */
  readonly excludedNotReviewedLegacyCount: number
  /** Cobertura efetiva da consulta de sobreposição. Só `complete` valida "sem candidatos". */
  readonly overlapReviewCoverage: OpeningLookupCoverage
  readonly consolidatedFactsCount: number
  readonly consolidatedRevenueAggregateCents: AggregateMoneyCents
  readonly consolidatedKnownCostAggregateCents: AggregateMoneyCents
  readonly revenueCoverage: OpeningCostCoverage
  readonly costCoverage: OpeningCostCoverage
}

export interface OpeningUnitEvaluation {
  readonly unitKey: string
  readonly state: OpeningStockUnitReviewState
  readonly canonicalUnitOriginKey: string | null
  readonly suggestions: readonly OpeningStockSuggestion[]
  readonly suggestionTotalCount: number
  readonly suggestionCountKind: OpeningCountKind
  readonly suggestionCoverage: OpeningLookupCoverage
  readonly errors: readonly OpeningFieldValidationError[]
}

export interface OpeningReviewEvaluation {
  readonly canConfirm: boolean
  readonly resolvedServerBusinessDate: string | null
  readonly lookupCoverage: OpeningLookupCoverageDeclaration
  readonly units: readonly OpeningUnitEvaluation[]
  readonly fieldErrors: readonly OpeningFieldValidationError[]
  readonly batchErrors: readonly OpeningFieldValidationError[]
  readonly effectSummary: OpeningEffectSummary
  readonly consolidatedPreview: OpeningConsolidatedPreview
  /** Agregados exatos do histórico usados na prévia. Nunca lista o histórico inteiro. */
  readonly historyDigest: OpeningHistoryDigest
  /**
   * Resumo do razão de caixa até `referenceDate` exibido para conferência na revisão e vinculado
   * ao `reviewContextHash` (D-CAIXA-01). `null` quando a data de referência é inválida ou em
   * fixtures sem contexto de caixa.
   */
  readonly cashCutoffContext: OpeningCashCutoffContext | null
  readonly pendingItems: readonly OpeningPendingItem[]
  readonly pendingPolicies: OpeningPendingPoliciesSummary
}

export interface ReviewOpeningResult extends OpeningReviewEvaluation {
  readonly contractVersion: typeof OPENING_CONTRACT_VERSION
  readonly contentHash: string
  readonly reviewContextHash: string
  /** `${contentHash}.${reviewContextHash}`, mesmo formato da MIG-02. */
  readonly reviewVersion: string
  /** Base mensal até o corte, só presente quando o servidor a devolveu (opt-in do transporte). */
  readonly monthlyHistoryProof?: OpeningMonthlyHistoryProof
}

/** Destino persistido de cada unidade selecionada. Sem item físico quando mantida em revisão ou ignorada. */
export type OpeningUnitOutcome = 'created' | 'linked' | 'kept_in_review' | 'ignored'

export interface PersistedOpeningUnitIds {
  readonly unitKey: string
  readonly canonicalUnitOriginKey: string
  readonly outcome: OpeningUnitOutcome
  /** `null` quando a unidade ficou em revisão ou foi ignorada. */
  readonly itemId: string | null
  /** SKU gerado só para unidade criada. */
  readonly sku: string | null
}

export interface PersistedOpeningBalanceIds {
  readonly balanceId: string
  readonly nature: OpeningBalanceNature
  readonly amountState: 'declared' | 'confirmed_zero'
  readonly amountCents: MoneyCents
  readonly breakdownItemCount: number
}

export interface PersistedOpeningOverlapIds {
  readonly decisionId: string
  readonly pairKey: string
  readonly decision: OpeningOverlapDecisionKind
  readonly state: OpeningOverlapPairState
}

export interface PersistedOpeningStraddlingMonthIds {
  readonly monthId: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly status: OpeningStraddlingMonthStatus
}

/** Contadores calculados pelo servidor na transação da abertura. Nunca vêm do cliente. */
export interface OpeningReceiptCounters {
  readonly selectedUnits: number
  readonly createdUnits: number
  readonly linkedUnits: number
  readonly keptInReviewUnits: number
  readonly ignoredUnits: number
  readonly reservedKeptOrIgnoredUnits: number
  readonly balances: number
  readonly balanceItems: number
  readonly overlapDecisions: number
  readonly overlapLinked: number
  readonly overlapPendingValue: number
  readonly overlapDistinct: number
  readonly overlapUnreconciled: number
  readonly straddlingMonths: number
  readonly unselectedCandidateUnits: number
}

/** Tudo que a abertura NÃO criou, contado pelo servidor (sempre zero nesta versão). */
export interface OpeningReceiptNonEffects {
  readonly cashEntries: number
  readonly financialObligations: number
  readonly financialSettlements: number
  readonly sales: number
  readonly legacyRecords: number
  readonly reservations: number
  readonly deposits: number
  readonly acquisitions: number
  readonly existingItemsChanged: number
}

/**
 * Recibo persistido da abertura. É gravado na mesma transação que a abertura e devolvido igual no
 * replay. Nunca é reconstruído a partir do estoque ou do histórico atuais.
 */
export interface ConfirmOpeningResult {
  readonly contractVersion: OpeningPersistedContractVersion
  readonly defaultsVersion: string
  readonly openingId: string
  readonly executionId: string
  readonly companyId: string
  /** `true` quando o servidor repetiu o recibo de uma execução anterior da mesma chave. */
  readonly replayed: boolean
  readonly reviewVersion: string
  readonly referenceDate: string
  readonly cutoffSemantics: 'end_of_day_inclusive'
  readonly serverTimezone: string
  readonly serverBusinessDate: string
  readonly confirmedAt: string
  /** Presente em aberturas v4 com evidência selada; ausente/nulo em recibos v3 legados. */
  readonly cashCutoffEvidence?: PersistedOpeningCashCutoffEvidence | null
  readonly counters: OpeningReceiptCounters
  readonly nonEffects: OpeningReceiptNonEffects
  readonly units: readonly PersistedOpeningUnitIds[]
  readonly balances: readonly PersistedOpeningBalanceIds[]
  readonly overlapDecisions: readonly PersistedOpeningOverlapIds[]
  readonly straddlingMonths: readonly PersistedOpeningStraddlingMonthIds[]
}

// ---------------------------------------------------------------------------
// Consulta de resultado e estado vigente
// ---------------------------------------------------------------------------

export type OpeningCommandCheckResult =
  | {
      readonly status: 'completed'
      readonly executionId: string
      readonly receipt: ConfirmOpeningResult
    }
  | {
      readonly status: 'in_progress' | 'abandoned' | 'not_found'
      readonly executionId: string | null
      readonly receipt: null
    }

export type OpeningCommandAbandonResult =
  | {
      readonly status: 'completed'
      readonly executionId: string
      readonly receipt: ConfirmOpeningResult
    }
  | {
      readonly status: 'abandoned' | 'not_found'
      readonly executionId: string | null
      readonly receipt: null
    }

/** Estado vigente da abertura, para consulta posterior e para a tela de pendências. */
export interface OpeningStateSnapshot {
  readonly contractVersion: OpeningPersistedContractVersion
  readonly opening: {
    readonly openingId: string
    readonly cutoff: OpeningCutoffRecord
  } | null
  /** Sempre `null` com abertura confirmada: o resumo vigente é a evidência persistida em `persisted`. */
  readonly effectSummary: OpeningEffectSummary | null
  /** Pendências deduzidas só da evidência persistida (destino das unidades, decisões e meses). */
  readonly pendingItems: readonly OpeningPendingItem[]
  readonly consolidated: OpeningConsolidatedPreview | null
  /** Evidência persistida da abertura confirmada, incluindo o recibo do comando. */
  readonly persisted: PersistedOpeningState | null
}

export interface PersistedOpeningBalanceDetail {
  readonly itemKey: string
  readonly label: string
  readonly counterpartyLabel: string | null
  readonly amountCents: MoneyCents
  readonly dueDatePrecision: 'exact_date' | 'month_only' | 'unknown'
  readonly dueBusinessDate: string | null
  readonly dueCompetenceYear: number | null
  readonly dueCompetenceMonth: number | null
}

export interface PersistedOpeningState {
  readonly contractVersion?: OpeningPersistedContractVersion
  readonly openingId: string
  readonly executionId: string
  readonly defaultsVersion: string
  readonly referenceDate: string
  readonly cutoffSemantics: 'end_of_day_inclusive'
  readonly serverTimezone: string
  readonly serverBusinessDate: string
  readonly sourceKind: OpeningSourceKind
  readonly sourceDescription: string
  readonly confirmedBy: string
  readonly confirmedAt: string
  readonly reviewVersion: string
  readonly unselectedCandidateUnitsCount: number
  /** Evidência selada de cobertura de caixa até o corte (`null` em aberturas v3 sem prova). */
  readonly cashCutoffEvidence?: PersistedOpeningCashCutoffEvidence | null
  readonly counters: OpeningReceiptCounters
  readonly nonEffects: OpeningReceiptNonEffects
  readonly historyDigest: OpeningHistoryDigest
  readonly lookupCoverage: OpeningLookupCoverageDeclaration
  readonly balances: readonly (PersistedOpeningBalanceIds & {
    readonly conferenceNote: string | null
    readonly breakdown: readonly PersistedOpeningBalanceDetail[]
  })[]
  readonly overlapDecisions: readonly (PersistedOpeningOverlapIds & {
    readonly legacyRecordId: string
    readonly operationalSaleId: string
    readonly valuesDiverge: boolean
    readonly note: string | null
  })[]
  readonly straddlingMonths: readonly (PersistedOpeningStraddlingMonthIds & {
    readonly userConfirmed: boolean
    readonly reconciliationNote: string | null
    readonly legacyRecordCount: number
  })[]
  /** Recibo gravado na confirmação. `replayed` é sempre `false` aqui. */
  readonly receipt: ConfirmOpeningResult
}

// ---------------------------------------------------------------------------
// Erros e serviço
// ---------------------------------------------------------------------------

export type OpeningErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'not_found'
  | 'validation'
  | 'review_version_mismatch'
  | 'concurrent_conflict_detected'
  | 'pending_decision_scope'
  | 'opening_already_confirmed'
  /** Gravação de estoque ou histórico em andamento na empresa. Nada foi gravado: repita com a MESMA chave. */
  | 'opening_busy'
  | 'idempotency_conflict'
  | 'command_abandoned'
  | 'network'
  | 'unknown'

/**
 * `network` e `unknown` são incertos: consultar `checkOpeningCommandResult` com a MESMA
 * chave, nunca gerar nova. Os demais são recusas determinísticas sem gravação.
 */
export function isUncertainOpeningOutcome(code: OpeningErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

export type OpeningServiceResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: OpeningErrorCode
      readonly message: string
      readonly fieldErrors?: readonly OpeningFieldValidationError[]
      readonly batchErrors?: readonly OpeningFieldValidationError[]
      readonly currentReviewVersion?: string
      readonly pendingDecisionId?: OpeningPendingDecisionId
    }

/**
 * Fronteira de autorização (todas as operações): sessão autenticada + vínculo ativo
 * `owner` em `public.company_memberships` da empresa informada. Este checkpoint não
 * implementa o serviço. O próximo incremento o implementa sobre RPCs aditivas.
 */
export interface MigrationOpeningService {
  reviewOpening(input: ReviewOpeningInput): Promise<OpeningServiceResult<ReviewOpeningResult>>
  confirmOpening(input: ConfirmOpeningInput): Promise<OpeningServiceResult<ConfirmOpeningResult>>
  checkOpeningCommandResult(
    companyId: string,
    commandType: OpeningCommandType,
    idempotencyKey: string,
  ): Promise<OpeningServiceResult<OpeningCommandCheckResult>>
  abandonOpeningCommand(
    companyId: string,
    commandType: OpeningCommandType,
    idempotencyKey: string,
  ): Promise<OpeningServiceResult<OpeningCommandAbandonResult>>
  getOpeningState(companyId: string): Promise<OpeningServiceResult<OpeningStateSnapshot>>
}

/**
 * Subconjunto somente leitura entregue neste incremento. Não há comando de gravação:
 * `confirmOpening`, `checkOpeningCommandResult` e `abandonOpeningCommand` continuam apenas
 * no contrato completo (`MigrationOpeningService`), sem implementação.
 */
export type MigrationOpeningReviewService = Pick<
  MigrationOpeningService,
  'reviewOpening' | 'getOpeningState'
>
