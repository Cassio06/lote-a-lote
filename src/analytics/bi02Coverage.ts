import type {
  Bi02CoverageEvidence,
  Bi02CoverageInterval,
  Bi02CoverageIntervalBasis,
} from './bi02Types'
import type {
  ConcreteAnalyticsDataSource,
  DeclaredPeriodCoverage,
  ExplicitPeriodClosingState,
} from './types'

/**
 * Cobertura por fonte e intervalo para a BI-02 (RF-11 §3.11.4 · CA-42).
 *
 * A autoridade é o fechamento mensal explícito da BI-01, com a evidência revalidada contra a
 * atividade atual no servidor. Este módulo só rebaixa: nunca promove um intervalo a `complete`
 * por ausência de dados, por data corrente ou por leitura truncada.
 */

/** Competência tocada pelo recorte, já normalizada a partir da resposta do servidor. */
export interface Bi02CoverageMonthInput {
  readonly competenceKey: string
  /** Parte da competência dentro do recorte (dias inclusivos). */
  readonly intervalStart: string
  readonly intervalEnd: string
  /** `true` quando a competência inteira cabe dentro do recorte. */
  readonly fullyInsideWindow: boolean
  /** Último fechamento da competência com `validationStatus` revalidado, ou `null` sem histórico. */
  readonly closing: ExplicitPeriodClosingState | null
  /** Registros legados apenas mensais da competência (sem granularidade diária). */
  readonly legacyMonthOnlyRecordCount: number
}

export interface DeriveBi02CoverageParams {
  readonly source: ConcreteAnalyticsDataSource
  readonly months: readonly Bi02CoverageMonthInput[]
  /** Alguma coleção de fatos atingiu o limite de páginas e ficou incompleta. */
  readonly truncated: boolean
  /** O fechamento mudou entre o início e o fim da leitura. */
  readonly changedDuringRead: boolean
}

function classifyClosing(closing: ExplicitPeriodClosingState | null): {
  readonly declared: DeclaredPeriodCoverage
  readonly basis: Bi02CoverageIntervalBasis
} {
  if (closing === null) {
    return { declared: 'missing', basis: 'no_closing' }
  }
  if (closing.validationStatus === 'invalidated_by_retroactive_change') {
    return { declared: 'missing', basis: 'closing_invalidated_by_retroactive_change' }
  }
  if (
    closing.closingStatus === 'closed' &&
    closing.declaredCoverage === 'complete' &&
    closing.validationStatus === 'valid'
  ) {
    return { declared: 'complete', basis: 'closing_valid' }
  }
  return { declared: 'missing', basis: 'no_closing' }
}

export function deriveBi02CoverageIntervals(
  params: DeriveBi02CoverageParams,
): readonly Bi02CoverageInterval[] {
  return params.months.map((month): Bi02CoverageInterval => {
    let { declared, basis } = classifyClosing(month.closing)
    if (
      declared === 'complete' &&
      params.source === 'legacy' &&
      !month.fullyInsideWindow &&
      month.legacyMonthOnlyRecordCount > 0
    ) {
      declared = 'partial'
      basis = 'legacy_month_only_without_daily_granularity'
    }
    if (declared === 'complete' && params.changedDuringRead) {
      declared = 'partial'
      basis = 'changed_during_read'
    }
    if (declared === 'complete' && params.truncated) {
      declared = 'partial'
      basis = 'result_truncated'
    }
    return {
      source: params.source,
      competenceKey: month.competenceKey,
      startDate: month.intervalStart,
      endDate: month.intervalEnd,
      declared,
      basis,
      closingId: month.closing?.closingId ?? null,
      closingSequence: month.closing?.closingSequence ?? null,
    }
  })
}

/** Resume os intervalos: `complete` só quando todos o são; sem nenhum completo, `missing`. */
export function deriveBi02CoverageEvidence(params: DeriveBi02CoverageParams): Bi02CoverageEvidence {
  const intervals = deriveBi02CoverageIntervals(params)
  const complete = intervals.filter((interval) => interval.declared === 'complete').length
  const anyCovered = intervals.some((interval) => interval.declared !== 'missing')
  let declared: DeclaredPeriodCoverage
  if (intervals.length > 0 && complete === intervals.length) declared = 'complete'
  else if (anyCovered) declared = 'partial'
  else declared = 'missing'
  const notes: string[] = []
  if (params.truncated) notes.push('Leitura truncada pelo limite de páginas.')
  if (params.changedDuringRead) notes.push('O fechamento mudou durante a leitura.')
  return {
    declared,
    source: params.source,
    intervals,
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
  }
}

/**
 * Assinatura estável do que importa na revalidação de um intervalo. Duas leituras com assinaturas
 * diferentes indicam alteração retroativa durante a consulta.
 */
export function bi02CoverageSignature(months: readonly Bi02CoverageMonthInput[]): string {
  return JSON.stringify(
    months.map((month) => [
      month.competenceKey,
      month.closing?.closingId ?? null,
      month.closing?.closingSequence ?? null,
      month.closing?.validationStatus ?? null,
      month.closing?.currentEvidenceFingerprint ?? null,
      month.legacyMonthOnlyRecordCount,
    ]),
  )
}
