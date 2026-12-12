/**
 * BI-04 · Contrato executável da prova mensal da conciliação anterior ao corte (CA-43).
 *
 * Checkpoint estritamente aditivo e puro (sem I/O, sem relógio, sem hash). Ainda NÃO é
 * consumido pelo leitor runtime, pelo App nem por migrations. Ele define o que a SQL precisa
 * persistir na confirmação da abertura e reler no mesmo recorte MVCC para que um mês
 * pré-corte possa ser declarado "provado" (`Bi04ReconciledEvidenceInput.snapshotFreshness`
 * e `byMonth`).
 *
 * Decisões do desenho (provadas em `bi04MonthlyReconciliationProof.test.ts`):
 *
 *   1. Reutilização do mecanismo da BI-01. A parte de atividade de cada fonte é o
 *      `activity_fingerprint` de `internal.compute_bi01_period_evidence` (SHA-256 sobre o
 *      JSONB ordenado por `id`, com ids, valores e datas das linhas). Este módulo apenas
 *      COMPARA hex persistido × vivo; não recalcula hash em TypeScript. Contagem e soma não
 *      bastam: uma correção que preserva ambas muda o fingerprint.
 *   2. A atividade da BI-01 NÃO basta para o pareamento. A MIG-03 classifica pares com
 *      `legacy_sales_records.normalized_product_name`, `sale_lines.title` e valores de
 *      `sales` (entrega, receita cobrada, custo, versão) que o payload da BI-01 não traz.
 *      Cada fonte carrega então três hashes: atividade (BI-01), entradas do pareamento e o
 *      combinado SQL dos dois. O combinado é o comparado; as partes só dizem o que mudou, e
 *      combinado que discorda das partes é inconsistência.
 *   3. O vínculo é outra prova. `linkDigest` é o SHA-256 dos pares `opening_overlap_decisions`
 *      dos registros legados do mês.
 *   4. Leitura que não completa não vale como zero: estouro numérico (SQLSTATE 22003) ou falha
 *      da leitura viva bloqueia o mês.
 *   5. A evidência mensal só vale se estiver amarrada à revisão: o `monthsDigest` entra no
 *      `reviewContextHash` (via `review_version`) e é conferido entre revisão e confirmação.
 *   6. Desconhecido não é zero. Ausência da evidência, da leitura viva, de qualquer parte
 *      do escopo ou da cobertura de revisão bloqueia o mês; nunca o libera.
 *   7. Mês atravessado pelo corte fica sempre excluído, com ou sem prova, sem deduzir lado.
 *   8. Abertura sem prova mensal selada (v3, ou v4 confirmada antes desta prova) fica
 *      `opening_without_monthly_proof`: nunca há backfill presumido.
 *
 * Fora de escopo, de propósito: base de receita/lucro (D-11/D-18/D-23), despesas gerais,
 * meses posteriores ao corte (prova de ausência de legado já existente) e valores em centavos.
 */

import type { OpeningLookupCoverageDeclaration, OpeningPersistedContractVersion } from '../migration/openingTypes'
import { compareCompetenceMonthKeys, parseCompetenceMonthKey } from './domain'
import type { CompetenceMonthKey } from './types'

export const BI04_MONTHLY_RECONCILIATION_PROOF_CONTRACT_VERSION =
  'bi04-monthly-reconciliation-proof.v2' as const

/** Mesma forma imposta pelos CHECKs de `monthly_period_closings` (SHA-256 em hex minúsculo). */
const SHA256_HEX = /^[0-9a-f]{64}$/

export type MonthlyReconciliationCutoffSemantics = 'end_of_day_inclusive'

/** Resultado por registro legado, uma vez só (a precedência com múltiplos pares é decisão SQL/produto). */
export interface MonthlyReconciliationLinkCounts {
  readonly linked: number
  readonly pendingValueDecision: number
  readonly distinct: number
  readonly unreconciled: number
  readonly verifiedNoCandidate: number
  readonly notReviewed: number
  /** Pares `linked` cuja competência da venda difere da do registro legado (atribuição indefinida). */
  readonly linkedCrossMonth: number
}

export interface MonthlyReconciliationSourceEvidence {
  /** `activity_fingerprint` de `internal.compute_bi01_period_evidence(company, source, ano, mês)`. */
  readonly activityFingerprint: string
  /**
   * Entradas do pareamento da MIG-03 que a BI-01 não hasheia: legado `normalized_product_name`
   * (e demais campos do digest de linha); operacional `sale_lines.title` normalizado e `sales`
   * (`delivery_date`, receita cobrada, custo, `version`, ajustes que a MIG-03 lê).
   */
  readonly pairingInputsFingerprint: string
  /** SHA-256 SQL do par (atividade, entradas do pareamento); é o valor comparado. */
  readonly combinedFingerprint: string
  /** `activity_fact_count` do mesmo retorno da BI-01. */
  readonly activityFactCount: number
}

export interface MonthlyReconciliationMonthEvidence {
  readonly competenceKey: CompetenceMonthKey
  readonly operational: MonthlyReconciliationSourceEvidence
  readonly legacy: MonthlyReconciliationSourceEvidence
  /** SHA-256 dos pares de decisão de sobreposição dos registros legados do mês. */
  readonly linkDigest: string
  readonly linkCounts: MonthlyReconciliationLinkCounts
}

/** Evidência selada na transação da confirmação (uma linha por mês da janela). */
export interface MonthlyReconciliationAttestedEvidence {
  readonly contractVersion: typeof BI04_MONTHLY_RECONCILIATION_PROOF_CONTRACT_VERSION
  readonly companyId: string
  readonly openingId: string
  readonly referenceDate: string
  readonly cutoffSemantics: MonthlyReconciliationCutoffSemantics
  /** `review_version` da abertura que a pessoa revisou. */
  readonly boundReviewVersion: string
  /**
   * SHA-256 SQL de `windowFromMonth`, `rowsBeforeWindow` e dos meses (ordenados). Entra no contexto
   * da revisão, logo no `reviewContextHash`, o que amarra a evidência ao que foi revisado.
   */
  readonly monthsDigest: string
  readonly reviewContextBinding: 'monthly_digest_in_review_context_hash'
  /** Primeiro mês atestado; meses anteriores só são aceitos se a janela estava vazia. */
  readonly windowFromMonth: CompetenceMonthKey
  /** Linhas operacionais/legadas com competência anterior à janela na confirmação (devem ser 0). */
  readonly rowsBeforeWindow: { readonly operational: number; readonly legacy: number }
  readonly months: readonly MonthlyReconciliationMonthEvidence[]
}

/** Mês relido ao vivo; `recordedAfterConfirmation` só explica a causa, nunca libera o mês. */
export interface MonthlyReconciliationLiveMonth extends MonthlyReconciliationMonthEvidence {
  readonly recordedAfterConfirmation: { readonly operational: number; readonly legacy: number }
}

export interface MonthlyReconciliationOpeningHeader {
  readonly openingId: string
  readonly companyId: string
  readonly referenceDate: string
  readonly cutoffSemantics: MonthlyReconciliationCutoffSemantics
  readonly contractVersion: OpeningPersistedContractVersion
  readonly reviewVersion: string
  readonly lookupCoverage: OpeningLookupCoverageDeclaration
}

/** Uma única leitura atômica (mesmo snapshot MVCC) de abertura, prova selada e estado vivo. */
export interface MonthlyReconciliationSingleSnapshotRead {
  readonly companyId: string
  readonly singleSnapshotGuaranteed: boolean
  readonly opening: MonthlyReconciliationOpeningHeader | null
  /** `null` em aberturas sem prova mensal selada. */
  readonly attested: MonthlyReconciliationAttestedEvidence | null
  /** Mesma função de digest sobre as linhas seladas lidas agora; `null` se não pôde ser lido. */
  readonly recomputedAttestedMonthsDigest: string | null
  readonly liveRowsBeforeWindow: { readonly operational: number; readonly legacy: number }
  readonly liveMonths: readonly MonthlyReconciliationLiveMonth[]
  /** Meses cuja leitura viva não terminou (ex.: soma `bigint` estourou, SQLSTATE 22003). */
  readonly unreadableMonths?: readonly {
    readonly competenceKey: CompetenceMonthKey
    readonly reason: 'numeric_overflow' | 'read_error'
  }[]
}

export type MonthlyReconciliationBlockReason =
  | 'opening_unavailable'
  | 'single_snapshot_not_guaranteed'
  | 'opening_without_monthly_proof'
  | 'opening_contract_not_supported'
  | 'attested_scope_mismatch'
  | 'review_version_mismatch'
  | 'review_binding_missing'
  | 'attested_rows_digest_mismatch'
  | 'lookup_coverage_incomplete'
  | 'rows_before_attested_window'
  | 'attested_month_missing'
  | 'live_month_missing'
  | 'duplicate_month_evidence'
  | 'fingerprint_malformed'
  | 'operational_activity_changed'
  | 'legacy_activity_changed'
  | 'operational_pairing_inputs_changed'
  | 'legacy_pairing_inputs_changed'
  | 'fingerprint_inconsistent'
  | 'live_read_numeric_overflow'
  | 'live_read_failed'
  | 'link_digest_changed'
  | 'review_incomplete'
  | 'overlap_unresolved'
  | 'link_counts_inconsistent'
  | 'link_month_inconsistent'
  | 'straddling_month_excluded'

/** Como a fonte mudou desde a confirmação. Apenas diagnóstico; o bloqueio vem do fingerprint. */
export type MonthlyReconciliationDriftKind =
  | 'rows_added_after_confirmation'
  | 'rows_added_without_timestamp_evidence'
  | 'rows_removed'
  | 'same_count_content_changed'
  | 'pairing_inputs_changed_only'

export type MonthlyReconciliationZone = 'before_cutoff' | 'straddling_cutoff' | 'after_cutoff'

export type MonthlyReconciliationMonthStatus =
  | 'proven'
  | 'blocked'
  | 'excluded_straddling'
  | 'not_applicable_after_cutoff'

export interface MonthlyReconciliationMonthResult {
  readonly competenceKey: CompetenceMonthKey
  readonly zone: MonthlyReconciliationZone | null
  readonly status: MonthlyReconciliationMonthStatus
  /** `true` só para `proven`: autoriza o leitor a preencher o mês, sem escolher base de valor. */
  readonly provenForReconciledTotals: boolean
  /** Invariante MIG-03: o lado do corte nunca é deduzido. */
  readonly sideOfCutoffDeduced: false
  readonly blockingReasons: readonly MonthlyReconciliationBlockReason[]
  readonly drift: {
    readonly operational: MonthlyReconciliationDriftKind | null
    readonly legacy: MonthlyReconciliationDriftKind | null
  }
}

export interface MonthlyReconciliationEvaluation {
  readonly contractVersion: typeof BI04_MONTHLY_RECONCILIATION_PROOF_CONTRACT_VERSION
  readonly months: readonly MonthlyReconciliationMonthResult[]
  /** `verified_unchanged` só se houver mês pré-corte pedido e todos estiverem provados. */
  readonly snapshotFreshness: 'verified_unchanged' | 'stale_or_unverified'
}

// -----------------------------------------------------------------------------
// Utilitários puros
// -----------------------------------------------------------------------------

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function zoneOf(referenceDate: string, key: CompetenceMonthKey): MonthlyReconciliationZone | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(referenceDate)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > lastDayOfMonth(year, month)) return null
  const cutoffKey = `${match[1]}-${match[2]}` as CompetenceMonthKey
  const cmp = compareCompetenceMonthKeys(key, cutoffKey)
  if (cmp < 0) return 'before_cutoff'
  if (cmp > 0) return 'after_cutoff'
  // Corte no último dia fecha o mês; antes disso o mês é atravessado (lado nunca deduzido).
  return day < lastDayOfMonth(year, month) ? 'straddling_cutoff' : 'before_cutoff'
}

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

function compareSource(
  attested: MonthlyReconciliationSourceEvidence,
  live: MonthlyReconciliationSourceEvidence,
  recordedAfterConfirmation: number,
): {
  readonly drift: MonthlyReconciliationDriftKind | null
  readonly activityChanged: boolean
  readonly pairingChanged: boolean
  readonly inconsistent: boolean
} {
  const activityChanged = attested.activityFingerprint !== live.activityFingerprint
  const pairingChanged = attested.pairingInputsFingerprint !== live.pairingInputsFingerprint
  const combinedChanged = attested.combinedFingerprint !== live.combinedFingerprint
  const inconsistent = combinedChanged !== (activityChanged || pairingChanged)
  let drift: MonthlyReconciliationDriftKind | null = null
  if (activityChanged) {
    if (live.activityFactCount > attested.activityFactCount) {
      drift =
        recordedAfterConfirmation > 0
          ? 'rows_added_after_confirmation'
          : 'rows_added_without_timestamp_evidence'
    } else if (live.activityFactCount < attested.activityFactCount) {
      drift = 'rows_removed'
    } else {
      drift = 'same_count_content_changed'
    }
  } else if (pairingChanged) {
    drift = 'pairing_inputs_changed_only'
  }
  return { drift, activityChanged, pairingChanged, inconsistent }
}

function indexUnique<T extends { readonly competenceKey: CompetenceMonthKey }>(
  rows: readonly T[],
): { readonly byKey: Map<CompetenceMonthKey, T>; readonly duplicates: Set<CompetenceMonthKey> } {
  const byKey = new Map<CompetenceMonthKey, T>()
  const duplicates = new Set<CompetenceMonthKey>()
  for (const row of rows) {
    if (byKey.has(row.competenceKey)) duplicates.add(row.competenceKey)
    else byKey.set(row.competenceKey, row)
  }
  return { byKey, duplicates }
}

/** Bloqueios que valem para todos os meses pré-corte (escopo, versão, cobertura e janela). */
function evaluateGlobalGate(
  read: MonthlyReconciliationSingleSnapshotRead,
): readonly MonthlyReconciliationBlockReason[] {
  const reasons: MonthlyReconciliationBlockReason[] = []
  const { opening, attested } = read

  if (!read.singleSnapshotGuaranteed) reasons.push('single_snapshot_not_guaranteed')
  if (!opening) {
    reasons.push('opening_unavailable')
    return reasons
  }
  if (opening.companyId !== read.companyId) reasons.push('attested_scope_mismatch')
  if (!attested) {
    // Nunca presumir backfill: sem prova selada (v3 ou v4 anterior à prova), o mês não é conhecido.
    reasons.push('opening_without_monthly_proof')
    return reasons
  }
  if (
    opening.contractVersion !== 'mig-03-contract.v4' ||
    attested.contractVersion !== BI04_MONTHLY_RECONCILIATION_PROOF_CONTRACT_VERSION
  ) {
    reasons.push('opening_contract_not_supported')
  }
  if (
    attested.companyId !== read.companyId ||
    attested.openingId !== opening.openingId ||
    attested.referenceDate !== opening.referenceDate ||
    attested.cutoffSemantics !== opening.cutoffSemantics
  ) {
    reasons.push('attested_scope_mismatch')
  }
  if (attested.boundReviewVersion !== opening.reviewVersion) reasons.push('review_version_mismatch')
  if (attested.reviewContextBinding !== 'monthly_digest_in_review_context_hash') {
    reasons.push('review_binding_missing')
  }
  if (
    !SHA256_HEX.test(attested.monthsDigest) ||
    read.recomputedAttestedMonthsDigest === null ||
    read.recomputedAttestedMonthsDigest !== attested.monthsDigest
  ) {
    // As linhas seladas não correspondem ao digest que a revisão amarrou: não são as revisadas.
    reasons.push('attested_rows_digest_mismatch')
  }
  if (
    opening.lookupCoverage.legacy !== 'complete' ||
    opening.lookupCoverage.operational !== 'complete'
  ) {
    reasons.push('lookup_coverage_incomplete')
  }
  if (
    !isCount(attested.rowsBeforeWindow.operational) ||
    !isCount(attested.rowsBeforeWindow.legacy) ||
    !isCount(read.liveRowsBeforeWindow.operational) ||
    !isCount(read.liveRowsBeforeWindow.legacy) ||
    attested.rowsBeforeWindow.operational !== 0 ||
    attested.rowsBeforeWindow.legacy !== 0 ||
    read.liveRowsBeforeWindow.operational !== 0 ||
    read.liveRowsBeforeWindow.legacy !== 0
  ) {
    reasons.push('rows_before_attested_window')
  }
  return reasons
}

function evaluateMonthEvidence(
  attested: MonthlyReconciliationMonthEvidence,
  live: MonthlyReconciliationLiveMonth,
): {
  readonly reasons: readonly MonthlyReconciliationBlockReason[]
  readonly drift: MonthlyReconciliationMonthResult['drift']
} {
  const reasons: MonthlyReconciliationBlockReason[] = []
  const fingerprints = [
    attested.operational.activityFingerprint,
    attested.operational.pairingInputsFingerprint,
    attested.operational.combinedFingerprint,
    attested.legacy.activityFingerprint,
    attested.legacy.pairingInputsFingerprint,
    attested.legacy.combinedFingerprint,
    attested.linkDigest,
    live.operational.activityFingerprint,
    live.operational.pairingInputsFingerprint,
    live.operational.combinedFingerprint,
    live.legacy.activityFingerprint,
    live.legacy.pairingInputsFingerprint,
    live.legacy.combinedFingerprint,
    live.linkDigest,
  ]
  const counts = [
    attested.operational.activityFactCount,
    attested.legacy.activityFactCount,
    live.operational.activityFactCount,
    live.legacy.activityFactCount,
    live.recordedAfterConfirmation.operational,
    live.recordedAfterConfirmation.legacy,
    ...Object.values(attested.linkCounts),
  ]
  if (!fingerprints.every((f) => SHA256_HEX.test(f)) || !counts.every(isCount)) {
    return { reasons: ['fingerprint_malformed'], drift: { operational: null, legacy: null } }
  }

  const operational = compareSource(
    attested.operational,
    live.operational,
    live.recordedAfterConfirmation.operational,
  )
  const legacy = compareSource(attested.legacy, live.legacy, live.recordedAfterConfirmation.legacy)
  const drift = { operational: operational.drift, legacy: legacy.drift }
  if (operational.activityChanged) reasons.push('operational_activity_changed')
  if (operational.pairingChanged) reasons.push('operational_pairing_inputs_changed')
  if (legacy.activityChanged) reasons.push('legacy_activity_changed')
  if (legacy.pairingChanged) reasons.push('legacy_pairing_inputs_changed')
  if (operational.inconsistent || legacy.inconsistent) reasons.push('fingerprint_inconsistent')
  if (attested.linkDigest !== live.linkDigest) reasons.push('link_digest_changed')

  // Revisão incompleta e conciliação pendente: sempre sobre o que foi atestado e revisado.
  const c = attested.linkCounts
  if (c.notReviewed > 0) reasons.push('review_incomplete')
  if (c.unreconciled > 0 || c.pendingValueDecision > 0) reasons.push('overlap_unresolved')
  const classified =
    c.linked + c.pendingValueDecision + c.distinct + c.unreconciled + c.verifiedNoCandidate + c.notReviewed
  if (classified !== attested.legacy.activityFactCount) reasons.push('link_counts_inconsistent')
  if (c.linkedCrossMonth > c.linked) reasons.push('link_counts_inconsistent')
  if (c.linkedCrossMonth > 0) reasons.push('link_month_inconsistent')

  return { reasons: [...new Set(reasons)], drift }
}

// -----------------------------------------------------------------------------
// Avaliação
// -----------------------------------------------------------------------------

export function evaluateMonthlyReconciliationProof(params: {
  readonly requestedMonths: readonly CompetenceMonthKey[]
  readonly read: MonthlyReconciliationSingleSnapshotRead
}): MonthlyReconciliationEvaluation {
  const { read } = params
  const requested = [...new Set(params.requestedMonths)]
  for (const key of requested) parseCompetenceMonthKey(key)

  const globalReasons = evaluateGlobalGate(read)
  const attestedIndex = indexUnique(read.attested?.months ?? [])
  const liveIndex = indexUnique(read.liveMonths)
  const unreadable = new Map(
    (read.unreadableMonths ?? []).map((u) => [u.competenceKey, u.reason] as const),
  )

  const results = requested.map((key): MonthlyReconciliationMonthResult => {
    const noDrift = { operational: null, legacy: null } as const
    const zone = read.opening ? zoneOf(read.opening.referenceDate, key) : null

    // Mês atravessado: nunca entra, com ou sem prova, e nenhum lado é deduzido.
    if (zone === 'straddling_cutoff') {
      return {
        competenceKey: key,
        zone,
        status: 'excluded_straddling',
        provenForReconciledTotals: false,
        sideOfCutoffDeduced: false,
        blockingReasons: ['straddling_month_excluded'],
        drift: noDrift,
      }
    }
    if (zone === 'after_cutoff') {
      return {
        competenceKey: key,
        zone,
        status: 'not_applicable_after_cutoff',
        provenForReconciledTotals: false,
        sideOfCutoffDeduced: false,
        blockingReasons: [],
        drift: noDrift,
      }
    }

    const reasons: MonthlyReconciliationBlockReason[] = [...globalReasons]
    let drift: MonthlyReconciliationMonthResult['drift'] = noDrift
    if (zone === null && read.opening) reasons.push('attested_scope_mismatch')

    const unreadableReason = unreadable.get(key)
    if (unreadableReason) {
      // Leitura que não terminou nunca vira zero nem prova.
      reasons.push(unreadableReason === 'numeric_overflow' ? 'live_read_numeric_overflow' : 'live_read_failed')
    } else if (reasons.length === 0 && read.attested) {
      if (attestedIndex.duplicates.has(key) || liveIndex.duplicates.has(key)) {
        reasons.push('duplicate_month_evidence')
      } else {
        const attestedMonth = attestedIndex.byKey.get(key)
        const liveMonth = liveIndex.byKey.get(key)
        if (compareCompetenceMonthKeys(key, read.attested.windowFromMonth) < 0) {
          // Antes da janela só vale se a janela estava e continua vazia (já garantido acima)
          // e a leitura viva do mês confirma que não há atividade.
          if (!liveMonth) reasons.push('live_month_missing')
          else if (liveMonth.operational.activityFactCount !== 0 || liveMonth.legacy.activityFactCount !== 0) {
            reasons.push('rows_before_attested_window')
          }
        } else if (!attestedMonth) {
          reasons.push('attested_month_missing')
        } else if (!liveMonth) {
          reasons.push('live_month_missing')
        } else {
          const evaluation = evaluateMonthEvidence(attestedMonth, liveMonth)
          reasons.push(...evaluation.reasons)
          drift = evaluation.drift
        }
      }
    }

    const blocked = reasons.length > 0
    return {
      competenceKey: key,
      zone,
      status: blocked ? 'blocked' : 'proven',
      provenForReconciledTotals: !blocked,
      sideOfCutoffDeduced: false,
      blockingReasons: [...new Set(reasons)],
      drift,
    }
  })

  const preCutoff = results.filter((r) => r.zone === 'before_cutoff' || r.zone === null)
  const allProven = preCutoff.length > 0 && preCutoff.every((r) => r.status === 'proven')
  return {
    contractVersion: BI04_MONTHLY_RECONCILIATION_PROOF_CONTRACT_VERSION,
    months: results,
    snapshotFreshness: allProven ? 'verified_unchanged' : 'stale_or_unverified',
  }
}

// -----------------------------------------------------------------------------
// Amarração revisão → confirmação
// -----------------------------------------------------------------------------

export type MonthlyReviewBindingResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason:
        | 'monthly_digest_missing'
        | 'review_version_changed'
        | 'monthly_digest_changed_since_review'
    }

/**
 * Espelha `verifyReviewToConfirmCashCutoffBinding`: na confirmação, a `review_version` e o
 * `monthsDigest` recomputados precisam ser iguais aos revisados. Como o digest entra no
 * `reviewContextHash`, qualquer mudança entre revisão e confirmação já muda a `review_version`
 * (P0412 hoje); a segunda conferência é defesa em profundidade contra um digest fora do hash.
 * Revisão sem digest nunca gera evidência mensal.
 */
export function verifyMonthlyReviewToConfirmBinding(params: {
  readonly reviewed: { readonly reviewVersion: string; readonly monthsDigest: string | null }
  readonly confirming: { readonly reviewVersion: string; readonly monthsDigest: string | null }
}): MonthlyReviewBindingResult {
  const { reviewed, confirming } = params
  if (
    reviewed.monthsDigest === null ||
    confirming.monthsDigest === null ||
    !SHA256_HEX.test(reviewed.monthsDigest) ||
    !SHA256_HEX.test(confirming.monthsDigest)
  ) {
    return { ok: false, reason: 'monthly_digest_missing' }
  }
  if (reviewed.reviewVersion !== confirming.reviewVersion) {
    return { ok: false, reason: 'review_version_changed' }
  }
  if (reviewed.monthsDigest !== confirming.monthsDigest) {
    return { ok: false, reason: 'monthly_digest_changed_since_review' }
  }
  return { ok: true }
}
