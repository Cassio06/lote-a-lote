/**
 * BI-04 · Contrato executável de prova de cobertura do caixa de abertura até o corte.
 *
 * Checkpoint estritamente aditivo (ainda NÃO habilitado no App, no leitor runtime da BI-04
 * nem em migrations de produção). Define e valida a estratégia baseada na propriedade
 * estritamente append-only de `public.cash_entries`:
 *
 *   1. Evidência atestada na revisão (`OpeningCashCutoffEvidence`): contagem (e somas
 *      brutas de entradas/saídas como defesa em profundidade) dos lançamentos da empresa
 *      com `effective_date <= referenceDate`, vinculada à `reviewVersion` que a pessoa
 *      revisou e conferida novamente na confirmação (`verifyReviewToConfirmCashCutoffBinding`).
 *   2. Revalidação no mesmo recorte MVCC consistente que a soma pós-corte
 *      (`OpeningCashSingleSnapshotRead`): uma única leitura atômica traz fuso/dia de negócio
 *      da empresa, abertura, evidência atestada (se existir), contagem/somas atuais até o
 *      corte e soma líquida estritamente posterior ao corte até `positionDate`.
 *   3. Aberturas anteriores sem evidência persistida (`attestedEvidence === null`) permanecem
 *      sempre `partial` (`cash_cutoff_coverage_unproven`).
 *   4. Zero trava em gravadores de caixa e zero alteração de `recorded_at`.
 */

import type { AggregateMoneyCents } from '../domain/contracts'
import type { Bi04PositionUnavailableReason } from './bi04Types'
import { nextBi04IsoDay } from './bi04Domain'

export const BI04_OPENING_CASH_PROOF_CONTRACT_VERSION = 'bi04-opening-cash-proof.v1' as const

export type OpeningCashCutoffSemantics = 'end_of_day_inclusive'

/**
 * Resumo imutável do razão `public.cash_entries` até `referenceDate` (inclusive),
 * calculado para uma única empresa sob `cash_entries` append-only.
 */
export interface OpeningCashCutoffLedgerAggregate {
  readonly entryCount: number
  readonly inflowsCents: AggregateMoneyCents
  readonly outflowsCents: AggregateMoneyCents
}

/**
 * Evidência persistida na confirmação da abertura e vinculada à revisão atestada pelo usuário.
 * Nunca existe em aberturas confirmadas antes da adoção deste contrato (que seguem `partial`).
 */
export interface OpeningCashCutoffEvidence {
  readonly contractVersion: typeof BI04_OPENING_CASH_PROOF_CONTRACT_VERSION
  readonly companyId: string
  readonly openingId: string
  readonly referenceDate: string
  readonly cutoffSemantics: OpeningCashCutoffSemantics
  readonly serverTimezone: string
  /** `review_version` (`contentHash.reviewContextHash`) atestada pelo usuário na revisão. */
  readonly boundReviewVersion: string
  readonly cutoffEntryCount: number
  readonly cutoffInflowsCents: AggregateMoneyCents
  readonly cutoffOutflowsCents: AggregateMoneyCents
}

/**
 * Evidência capturada na revisão (`review_migration_opening`) antes da confirmação.
 */
export interface OpeningCashReviewCutoffSnapshot {
  readonly companyId: string
  readonly referenceDate: string
  readonly cutoffSemantics: OpeningCashCutoffSemantics
  readonly serverTimezone: string
  readonly ledger: OpeningCashCutoffLedgerAggregate
}

export type ReviewToConfirmBindingResult =
  | {
      readonly ok: true
      readonly verifiedCutoffEntryCount: number
    }
  | {
      readonly ok: false
      readonly code: 'concurrent_conflict' | 'scope_mismatch'
      readonly reason:
        | 'cutoff_cash_entries_changed_since_review'
        | 'company_mismatch'
        | 'reference_date_mismatch'
        | 'timezone_mismatch'
        | 'cutoff_semantics_mismatch'
      readonly expectedCount: number
      readonly currentCount: number
      readonly driftCount: number
    }

export interface OpeningCashPostCutoffLedgerAggregate {
  readonly windowStartDate: string
  readonly windowEndDate: string
  readonly entryCount: number
  readonly inflowsCents: AggregateMoneyCents
  readonly outflowsCents: AggregateMoneyCents
  readonly netCents: AggregateMoneyCents
}

export interface OpeningCashSnapshotOpeningHeader {
  readonly openingId: string
  readonly companyId: string
  readonly referenceDate: string
  readonly cutoffSemantics: OpeningCashCutoffSemantics
  readonly serverTimezone: string
  readonly reviewVersion: string
  readonly openingCashBalanceCents: AggregateMoneyCents
  readonly openingCashAmountState: 'declared' | 'confirmed_zero'
}

/**
 * Retorno de uma única consulta consistente (mesmo snapshot MVCC no PostgreSQL),
 * impedindo leitura partida entre verificação do corte e soma pós-corte.
 */
export interface OpeningCashSingleSnapshotRead {
  readonly companyId: string
  readonly currentTimezone: string
  readonly serverBusinessDate: string
  readonly requestedPositionDate: string
  readonly singleSnapshotGuaranteed: boolean
  readonly opening: OpeningCashSnapshotOpeningHeader | null
  /** `null` para aberturas anteriores confirmadas sem evidência de cobertura. */
  readonly attestedEvidence: OpeningCashCutoffEvidence | null
  /** Contagem e somas atuais de `cash_entries` com `effective_date <= opening.referenceDate`. */
  readonly liveCutoffLedger: OpeningCashCutoffLedgerAggregate | null
  /**
   * Soma líquida de `cash_entries` com `referenceDate < effective_date <= requestedPositionDate`.
   * `null` quando `requestedPositionDate === opening.referenceDate` (dia do corte) ou sem abertura.
   */
  readonly postCutoffLedger: OpeningCashPostCutoffLedgerAggregate | null
  /** Soma histórica registrada da empresa (fallback quando não há abertura confirmada). */
  readonly registeredCompanyNetCents: AggregateMoneyCents | null
}

export type OpeningCashProofEvaluation =
  | {
      readonly status: 'available'
      readonly value: AggregateMoneyCents
      readonly isConfirmedZero: boolean
      readonly openingCashCents: AggregateMoneyCents
      readonly postCutoffNetCents: AggregateMoneyCents
      readonly verifiedCutoffEntryCount: number
    }
  | {
      readonly status: 'partial'
      readonly knownValue: AggregateMoneyCents
      readonly reason: Bi04PositionUnavailableReason
      readonly openingCashCents: AggregateMoneyCents | null
      readonly postCutoffNetCents: AggregateMoneyCents | null
      readonly driftCount: number | null
    }
  | {
      readonly status: 'unavailable'
      readonly value: null
      readonly reason: Bi04PositionUnavailableReason
    }

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function assertValidLedgerAggregate(agg: OpeningCashCutoffLedgerAggregate, label: string): void {
  if (!Number.isInteger(agg.entryCount) || agg.entryCount < 0) {
    throw new Error(`${label}: entryCount inválido (${String(agg.entryCount)}).`)
  }
  if (agg.inflowsCents < 0n || agg.outflowsCents < 0n) {
    throw new Error(`${label}: inflowsCents e outflowsCents devem ser não negativos.`)
  }
  if (agg.entryCount === 0 && (agg.inflowsCents !== 0n || agg.outflowsCents !== 0n)) {
    throw new Error(`${label}: contagem zero não pode carregar somas diferentes de zero.`)
  }
}

function assertValidIsoDate(value: string, label: string): void {
  if (!ISO_DATE_RE.test(value)) {
    throw new Error(`${label}: data ISO inválida (${value}).`)
  }
}

/**
 * Verifica, na transação de `confirm_migration_opening`, se o conjunto de lançamentos
 * de caixa até o corte (`effective_date <= referenceDate`) permanece idêntico ao que o
 * usuário revisou e atestou. Qualquer inserção entre revisão e confirmação recusa com
 * `concurrent_conflict` (`P0412`), impedindo selar silenciosamente um fato não revisado.
 */
export function verifyReviewToConfirmCashCutoffBinding(
  attestedAtReview: OpeningCashReviewCutoffSnapshot,
  liveAtConfirm: OpeningCashReviewCutoffSnapshot,
): ReviewToConfirmBindingResult {
  assertValidIsoDate(attestedAtReview.referenceDate, 'attestedAtReview.referenceDate')
  assertValidIsoDate(liveAtConfirm.referenceDate, 'liveAtConfirm.referenceDate')
  assertValidLedgerAggregate(attestedAtReview.ledger, 'attestedAtReview.ledger')
  assertValidLedgerAggregate(liveAtConfirm.ledger, 'liveAtConfirm.ledger')

  if (attestedAtReview.companyId !== liveAtConfirm.companyId) {
    return {
      ok: false,
      code: 'scope_mismatch',
      reason: 'company_mismatch',
      expectedCount: attestedAtReview.ledger.entryCount,
      currentCount: liveAtConfirm.ledger.entryCount,
      driftCount: liveAtConfirm.ledger.entryCount - attestedAtReview.ledger.entryCount,
    }
  }
  if (attestedAtReview.referenceDate !== liveAtConfirm.referenceDate) {
    return {
      ok: false,
      code: 'scope_mismatch',
      reason: 'reference_date_mismatch',
      expectedCount: attestedAtReview.ledger.entryCount,
      currentCount: liveAtConfirm.ledger.entryCount,
      driftCount: liveAtConfirm.ledger.entryCount - attestedAtReview.ledger.entryCount,
    }
  }
  if (attestedAtReview.serverTimezone !== liveAtConfirm.serverTimezone) {
    return {
      ok: false,
      code: 'scope_mismatch',
      reason: 'timezone_mismatch',
      expectedCount: attestedAtReview.ledger.entryCount,
      currentCount: liveAtConfirm.ledger.entryCount,
      driftCount: liveAtConfirm.ledger.entryCount - attestedAtReview.ledger.entryCount,
    }
  }
  if (attestedAtReview.cutoffSemantics !== liveAtConfirm.cutoffSemantics) {
    return {
      ok: false,
      code: 'scope_mismatch',
      reason: 'cutoff_semantics_mismatch',
      expectedCount: attestedAtReview.ledger.entryCount,
      currentCount: liveAtConfirm.ledger.entryCount,
      driftCount: liveAtConfirm.ledger.entryCount - attestedAtReview.ledger.entryCount,
    }
  }

  const sameCount = attestedAtReview.ledger.entryCount === liveAtConfirm.ledger.entryCount
  const sameInflows = attestedAtReview.ledger.inflowsCents === liveAtConfirm.ledger.inflowsCents
  const sameOutflows = attestedAtReview.ledger.outflowsCents === liveAtConfirm.ledger.outflowsCents

  if (!sameCount || !sameInflows || !sameOutflows) {
    return {
      ok: false,
      code: 'concurrent_conflict',
      reason: 'cutoff_cash_entries_changed_since_review',
      expectedCount: attestedAtReview.ledger.entryCount,
      currentCount: liveAtConfirm.ledger.entryCount,
      driftCount: liveAtConfirm.ledger.entryCount - attestedAtReview.ledger.entryCount,
    }
  }

  return {
    ok: true,
    verifiedCutoffEntryCount: liveAtConfirm.ledger.entryCount,
  }
}

/**
 * Revalida a cobertura do saldo de caixa de abertura sobre um único snapshot MVCC
 * consistente, antes de promover a posição de caixa para `available`.
 *
 * Invariantes aplicados (fail-closed):
 * - Outra empresa em qualquer subobjeto -> erro (`scope_mismatch`).
 * - Leitura fora de snapshot único (`singleSnapshotGuaranteed !== true`) -> nunca `available`.
 * - Data passada -> `unavailable` (`position_history_not_supported`).
 * - Data futura -> `unavailable` (`scope_mismatch`).
 * - Sem abertura confirmada -> `partial` (`opening_cash_balance_unconfirmed`) ou `unavailable`.
 * - Abertura anterior sem evidência persistida (`attestedEvidence === null`) -> sempre `partial`
 *   (`cash_cutoff_coverage_unproven`).
 * - Fuso alterado ou metadado da evidência divergente -> `partial` (`cash_cutoff_reconciliation_unproven`).
 * - Qualquer novo lançamento `effective_date <= referenceDate` (inclusive iniciado antes da
 *   abertura com `recorded_at < confirmed_at` e comitado depois, ou retroativo posterior) ->
 *   detectado por `liveCutoffLedger.entryCount !== attestedEvidence.cutoffEntryCount` (ou somas
 *   brutas divergentes) e degradado para `partial` (`cash_entry_recorded_after_opening`).
 */
export function evaluateOpeningCashPositionProof(
  snapshot: OpeningCashSingleSnapshotRead,
): OpeningCashProofEvaluation {
  assertValidIsoDate(snapshot.serverBusinessDate, 'serverBusinessDate')
  assertValidIsoDate(snapshot.requestedPositionDate, 'requestedPositionDate')

  if (snapshot.opening && snapshot.opening.companyId !== snapshot.companyId) {
    throw new Error('scope_mismatch: abertura pertence a outra empresa.')
  }
  if (snapshot.attestedEvidence && snapshot.attestedEvidence.companyId !== snapshot.companyId) {
    throw new Error('scope_mismatch: evidência de caixa pertence a outra empresa.')
  }

  if (snapshot.requestedPositionDate < snapshot.serverBusinessDate) {
    return { status: 'unavailable', value: null, reason: 'position_history_not_supported' }
  }
  if (snapshot.requestedPositionDate > snapshot.serverBusinessDate) {
    return { status: 'unavailable', value: null, reason: 'scope_mismatch' }
  }

  const { opening } = snapshot
  if (!opening) {
    if (snapshot.registeredCompanyNetCents !== null) {
      return {
        status: 'partial',
        knownValue: snapshot.registeredCompanyNetCents,
        reason: 'opening_cash_balance_unconfirmed',
        openingCashCents: null,
        postCutoffNetCents: null,
        driftCount: null,
      }
    }
    return { status: 'unavailable', value: null, reason: 'source_unavailable' }
  }

  assertValidIsoDate(opening.referenceDate, 'opening.referenceDate')

  if (opening.referenceDate > snapshot.requestedPositionDate) {
    return { status: 'unavailable', value: null, reason: 'cash_position_before_opening' }
  }

  const isCutoffDay = snapshot.requestedPositionDate === opening.referenceDate
  const expectedPostWindowStart = isCutoffDay ? null : nextBi04IsoDay(opening.referenceDate)
  const postCutoffWindowValid = isCutoffDay
    ? snapshot.postCutoffLedger === null ||
      (snapshot.postCutoffLedger.entryCount === 0 && snapshot.postCutoffLedger.netCents === 0n)
    : snapshot.postCutoffLedger !== null &&
      snapshot.postCutoffLedger.windowStartDate === expectedPostWindowStart &&
      snapshot.postCutoffLedger.windowEndDate === snapshot.requestedPositionDate &&
      snapshot.postCutoffLedger.netCents ===
        snapshot.postCutoffLedger.inflowsCents - snapshot.postCutoffLedger.outflowsCents

  const postCutoffNetCents: AggregateMoneyCents | null = isCutoffDay
    ? 0n
    : postCutoffWindowValid && snapshot.postCutoffLedger
      ? snapshot.postCutoffLedger.netCents
      : null

  const subtotalKnownValue = opening.openingCashBalanceCents + (postCutoffNetCents ?? 0n)

  // Fuso da empresa mudou após a abertura ou janela pós-corte inconsistente.
  if (
    snapshot.currentTimezone !== opening.serverTimezone ||
    opening.cutoffSemantics !== 'end_of_day_inclusive' ||
    postCutoffNetCents === null
  ) {
    return {
      status: 'partial',
      knownValue: subtotalKnownValue,
      reason: 'cash_cutoff_reconciliation_unproven',
      openingCashCents: opening.openingCashBalanceCents,
      postCutoffNetCents,
      driftCount: null,
    }
  }

  // Sem garantia de snapshot MVCC único entre contagem do corte e soma pós-corte: nunca `available`.
  if (!snapshot.singleSnapshotGuaranteed) {
    return {
      status: 'partial',
      knownValue: subtotalKnownValue,
      reason: 'cash_cutoff_reconciliation_unproven',
      openingCashCents: opening.openingCashBalanceCents,
      postCutoffNetCents,
      driftCount: null,
    }
  }

  // Aberturas anteriores confirmadas sem evidência persistida seguem parciais para sempre.
  const evidence = snapshot.attestedEvidence
  if (!evidence) {
    return {
      status: 'partial',
      knownValue: subtotalKnownValue,
      reason: 'cash_cutoff_coverage_unproven',
      openingCashCents: opening.openingCashBalanceCents,
      postCutoffNetCents,
      driftCount: null,
    }
  }

  // Evidência precisa casar integralmente com a abertura e a revisão atestada.
  if (
    evidence.openingId !== opening.openingId ||
    evidence.referenceDate !== opening.referenceDate ||
    evidence.cutoffSemantics !== opening.cutoffSemantics ||
    evidence.serverTimezone !== opening.serverTimezone ||
    evidence.boundReviewVersion !== opening.reviewVersion ||
    !snapshot.liveCutoffLedger
  ) {
    return {
      status: 'partial',
      knownValue: subtotalKnownValue,
      reason: 'cash_cutoff_reconciliation_unproven',
      openingCashCents: opening.openingCashBalanceCents,
      postCutoffNetCents,
      driftCount: null,
    }
  }

  assertValidLedgerAggregate(snapshot.liveCutoffLedger, 'liveCutoffLedger')
  assertValidLedgerAggregate(
    {
      entryCount: evidence.cutoffEntryCount,
      inflowsCents: evidence.cutoffInflowsCents,
      outflowsCents: evidence.cutoffOutflowsCents,
    },
    'attestedEvidence',
  )

  const driftCount = snapshot.liveCutoffLedger.entryCount - evidence.cutoffEntryCount
  const sameCount = driftCount === 0
  const sameInflows = snapshot.liveCutoffLedger.inflowsCents === evidence.cutoffInflowsCents
  const sameOutflows = snapshot.liveCutoffLedger.outflowsCents === evidence.cutoffOutflowsCents

  if (!sameCount || !sameInflows || !sameOutflows) {
    return {
      status: 'partial',
      knownValue: subtotalKnownValue,
      reason: 'cash_entry_recorded_after_opening',
      openingCashCents: opening.openingCashBalanceCents,
      postCutoffNetCents,
      driftCount,
    }
  }

  const finalBalance = opening.openingCashBalanceCents + postCutoffNetCents
  // D-CAIXA-02: `isConfirmedZero: true` apenas quando a abertura é explicitamente zero confirmado
  // e o líquido pós-corte também é zero (com cobertura provada). Saldo não zero anulado por
  // movimento compensatório continua `available` com `value: 0n`, porém `isConfirmedZero: false`.
  const isConfirmedZero =
    opening.openingCashAmountState === 'confirmed_zero' &&
    opening.openingCashBalanceCents === 0n &&
    postCutoffNetCents === 0n
  return {
    status: 'available',
    value: finalBalance,
    isConfirmedZero,
    openingCashCents: opening.openingCashBalanceCents,
    postCutoffNetCents,
    verifiedCutoffEntryCount: evidence.cutoffEntryCount,
  }
}
