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
 *   1. Reutilização do mecanismo da BI-01. A impressão digital de atividade de cada fonte
 *      é `activity_fingerprint` de `internal.compute_bi01_period_evidence` (SHA-256 sobre o
 *      JSONB ordenado por `id`, com ids, valores e datas das linhas). Este módulo apenas
 *      COMPARA os hex persistido × vivo; não recalcula hash em TypeScript, o que seria uma
 *      segunda implementação do mesmo payload sem ganho. Contagem e soma não bastam: uma
 *      correção que preserva ambas muda o fingerprint.
 *   2. A BI-01 não cobre o vínculo da MIG-03. `linkDigest` é a única prova nova: SHA-256 dos
 *      pares `opening_overlap_decisions` dos registros legados do mês (SQL a definir).
 *   3. Desconhecido não é zero. Ausência da evidência, da leitura viva, de qualquer parte
 *      do escopo ou da cobertura de revisão bloqueia o mês; nunca o libera.
 *   4. Mês atravessado pelo corte fica sempre excluído, com ou sem prova, sem deduzir lado.
 *   5. Abertura sem prova mensal selada (v3, ou v4 confirmada antes desta prova) fica
 *      `opening_without_monthly_proof`: nunca há backfill presumido.
 *
 * Fora de escopo, de propósito: base de receita/lucro (D-11/D-18/D-23), despesas gerais,
 * meses posteriores ao corte (prova de ausência de legado já existente) e valores em centavos.
 */

import type { OpeningLookupCoverageDeclaration, OpeningPersistedContractVersion } from '../migration/openingTypes'
import { compareCompetenceMonthKeys, parseCompetenceMonthKey } from './domain'
import type { CompetenceMonthKey } from './types'

export const BI04_MONTHLY_RECONCILIATION_PROOF_CONTRACT_VERSION =
  'bi04-monthly-reconciliation-proof.v1' as const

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
  /** `activity_fact_count` do mesmo retorno. */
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
  readonly liveRowsBeforeWindow: { readonly operational: number; readonly legacy: number }
  readonly liveMonths: readonly MonthlyReconciliationLiveMonth[]
}

export type MonthlyReconciliationBlockReason =
  | 'opening_unavailable'
  | 'single_snapshot_not_guaranteed'
  | 'opening_without_monthly_proof'
  | 'opening_contract_not_supported'
  | 'attested_scope_mismatch'
  | 'review_version_mismatch'
  | 'lookup_coverage_incomplete'
  | 'rows_before_attested_window'
  | 'attested_month_missing'
  | 'live_month_missing'
  | 'duplicate_month_evidence'
  | 'fingerprint_malformed'
  | 'operational_activity_changed'
  | 'legacy_activity_changed'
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

function classifyDrift(
  attested: MonthlyReconciliationSourceEvidence,
  live: MonthlyReconciliationSourceEvidence,
  recordedAfterConfirmation: number,
): MonthlyReconciliationDriftKind | null {
  if (attested.activityFingerprint === live.activityFingerprint) return null
  if (live.activityFactCount > attested.activityFactCount) {
    return recordedAfterConfirmation > 0
      ? 'rows_added_after_confirmation'
      : 'rows_added_without_timestamp_evidence'
  }
  if (live.activityFactCount < attested.activityFactCount) return 'rows_removed'
  return 'same_count_content_changed'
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
    attested.legacy.activityFingerprint,
    attested.linkDigest,
    live.operational.activityFingerprint,
    live.legacy.activityFingerprint,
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

  const drift = {
    operational: classifyDrift(
      attested.operational,
      live.operational,
      live.recordedAfterConfirmation.operational,
    ),
    legacy: classifyDrift(attested.legacy, live.legacy, live.recordedAfterConfirmation.legacy),
  }
  if (drift.operational) reasons.push('operational_activity_changed')
  if (drift.legacy) reasons.push('legacy_activity_changed')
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

    if (reasons.length === 0 && read.attested) {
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
