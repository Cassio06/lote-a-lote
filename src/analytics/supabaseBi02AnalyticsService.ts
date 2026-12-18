import type { SupabaseClient } from '@supabase/supabase-js'
import {
  bi02CoverageSignature,
  deriveBi02CoverageEvidence,
  type Bi02CoverageMonthInput,
} from './bi02Coverage'
import {
  Bi02QueryValidationError,
  buildBi02Rankings,
  parseBi02IsoDay,
  validateBi02Query,
} from './bi02Domain'
import {
  buildBi02LegacyDataset,
  buildBi02OperationalDataset,
  type RawBi02CohortEvidence,
  type RawBi02CohortRow,
  type RawBi02MovementRow,
  type RawBi02Page,
  type RawBi02SaleFactRow,
} from './bi02Payloads'
import type {
  Bi02AnalyticsService,
  Bi02RankingQuery,
  Bi02RankingsResponse,
  Bi02RetrievalSection,
  Bi02RetrievalSummary,
} from './bi02Types'
import {
  mapSupabaseAnalyticsError,
  normalizePeriodClosingStatePayload,
  type RawLegacySaleRow,
  type RawOperationalAdjustmentRow,
  type SupabaseErrorLike,
} from './supabaseAnalyticsService'
import type {
  AnalyticsResult,
  ConcreteAnalyticsDataSource,
  ExplicitPeriodClosingState,
} from './types'

/** Linhas por página pedidas ao servidor (o servidor aceita de 1 a 1000). */
export const BI02_DEFAULT_PAGE_SIZE = 500
/** Páginas lidas por coleção antes de declarar a leitura truncada. */
export const BI02_DEFAULT_MAX_PAGES_PER_SECTION = 40
/** Janela máxima por consulta, igual ao limite do servidor. */
export const BI02_MAX_WINDOW_DAYS = 1830

export interface SupabaseBi02ServiceOptions {
  readonly pageSize?: number
  readonly maxPagesPerSection?: number
}

type Bi02Section = Bi02RetrievalSection['section']

interface SectionResult<Row> {
  readonly rows: readonly Row[]
  readonly timezone: string
  readonly evidence: RawBi02CohortEvidence | undefined
  readonly retrieval: Bi02RetrievalSection
}

interface RawBi02CoverageMonth {
  readonly competence_key: string
  readonly interval_start: string
  readonly interval_end: string
  readonly fully_inside_window: boolean
  readonly closing: Parameters<typeof normalizePeriodClosingStatePayload>[0] | null
  readonly legacy_month_only_record_count: number | string
}

interface RawBi02CoveragePayload {
  readonly company_id: string
  readonly source: ConcreteAnalyticsDataSource
  readonly timezone: string
  readonly months: readonly RawBi02CoverageMonth[]
}

class Bi02RpcError extends Error {
  readonly raw: SupabaseErrorLike
  constructor(raw: SupabaseErrorLike) {
    super(raw.message ?? 'Erro de leitura da BI-02.')
    this.raw = raw
  }
}

class Bi02PayloadError extends Error {}

function clampInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isSafeInteger(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

async function readSection<Row>(params: {
  readonly client: SupabaseClient
  readonly companyId: string
  readonly section: Bi02Section
  readonly startDate: string
  readonly endDate: string
  readonly pageSize: number
  readonly maxPages: number
  readonly signal?: AbortSignal
}): Promise<SectionResult<Row>> {
  const rows: Row[] = []
  let after: string | null = null
  let pages = 0
  let truncated = false
  let timezone: string
  let evidence: RawBi02CohortEvidence | undefined
  for (;;) {
    const { signal } = params
    signal?.throwIfAborted()
    const request = params.client.rpc('query_bi02_fact_page', {
      p_company_id: params.companyId,
      p_section: params.section,
      p_start_date: params.startDate,
      p_end_date: params.endDate,
      p_after: after,
      p_limit: params.pageSize,
    })
    const { data, error } = await (signal ? request.abortSignal(signal) : request)
    signal?.throwIfAborted()
    if (error) throw new Bi02RpcError(error)
    const page = data as RawBi02Page<Row> | null
    if (
      !page ||
      typeof page !== 'object' ||
      page.company_id !== params.companyId ||
      page.section !== params.section ||
      !Array.isArray(page.rows)
    ) {
      // O servidor devolveu outra empresa, outra coleção ou um formato desconhecido: nada é aceito.
      throw new Bi02PayloadError(
        `Página da BI-02 (${params.section}) inválida ou de outra empresa; a leitura foi descartada.`,
      )
    }
    pages += 1
    rows.push(...page.rows)
    timezone = page.timezone
    evidence = page.evidence ?? evidence
    if (!page.has_more) break
    if (page.next_after === null || page.next_after === after || pages >= params.maxPages) {
      // Há mais linhas que não foram lidas: a coleção fica marcada como truncada.
      truncated = true
      break
    }
    after = page.next_after
  }
  return {
    rows,
    timezone,
    evidence,
    retrieval: {
      section: params.section,
      pages,
      rows: rows.length,
      pageSize: params.pageSize,
      truncated,
    },
  }
}

async function readCoverage(params: {
  readonly client: SupabaseClient
  readonly companyId: string
  readonly source: ConcreteAnalyticsDataSource
  readonly startDate: string
  readonly endDate: string
  readonly signal?: AbortSignal
}): Promise<readonly Bi02CoverageMonthInput[]> {
  const { signal } = params
  signal?.throwIfAborted()
  const request = params.client.rpc('query_bi02_period_coverage', {
    p_company_id: params.companyId,
    p_source: params.source,
    p_start_date: params.startDate,
    p_end_date: params.endDate,
  })
  const { data, error } = await (signal ? request.abortSignal(signal) : request)
  signal?.throwIfAborted()
  if (error) throw new Bi02RpcError(error)
  const payload = data as RawBi02CoveragePayload | null
  if (
    !payload ||
    typeof payload !== 'object' ||
    payload.company_id !== params.companyId ||
    payload.source !== params.source ||
    !Array.isArray(payload.months)
  ) {
    throw new Bi02PayloadError(
      'Cobertura da BI-02 inválida ou de outra empresa; a leitura foi descartada.',
    )
  }
  return payload.months.map((month): Bi02CoverageMonthInput => {
    const closing: ExplicitPeriodClosingState | null =
      month.closing === null ? null : normalizePeriodClosingStatePayload(month.closing)
    return {
      competenceKey: month.competence_key,
      intervalStart: month.interval_start,
      intervalEnd: month.interval_end,
      fullyInsideWindow: Boolean(month.fully_inside_window),
      closing,
      legacyMonthOnlyRecordCount: Number(month.legacy_month_only_record_count ?? 0),
    }
  })
}

function summarizeRetrieval(
  sections: readonly Bi02RetrievalSection[],
  pageSize: number,
  maxPages: number,
): Bi02RetrievalSummary {
  return {
    pageSize,
    maxPagesPerSection: maxPages,
    maxRowsPerSection: pageSize * maxPages,
    sections,
    truncated: sections.some((section) => section.truncated),
  }
}

function assertWindowWithinLimit(startDate: string, endDate: string): void {
  const days = parseBi02IsoDay(endDate, 'Fim do recorte') - parseBi02IsoDay(startDate, 'Início do recorte') + 1
  if (days > BI02_MAX_WINDOW_DAYS) {
    throw new Bi02QueryValidationError(
      'invalid_date_window',
      `O recorte da BI-02 não pode exceder ${String(BI02_MAX_WINDOW_DAYS)} dias; reduza o período.`,
    )
  }
}

/**
 * Adaptador Supabase de `Bi02AnalyticsService`.
 *
 * Lê fatos por páginas explícitas (`query_bi02_fact_page`, sem consulta por item) e a cobertura por
 * fonte e competência (`query_bi02_period_coverage`, que reutiliza a autoridade de fechamento da BI-01
 * revalidada contra a atividade atual). Todo cálculo, ranking e exclusão continuam em `buildBi02Rankings`.
 * Uma coleção truncada nunca parece completa: a cobertura é rebaixada e `retrieval.truncated` fica
 * verdadeiro.
 */
export function createSupabaseBi02AnalyticsService(
  client: SupabaseClient,
  options: SupabaseBi02ServiceOptions = {},
): Bi02AnalyticsService {
  const pageSize = clampInteger(options.pageSize, BI02_DEFAULT_PAGE_SIZE, 1, 1000)
  const maxPages = clampInteger(options.maxPagesPerSection, BI02_DEFAULT_MAX_PAGES_PER_SECTION, 1, 1000)

  return {
    async queryRankings(
      companyId: string,
      query: Bi02RankingQuery,
      signal?: AbortSignal,
    ): Promise<AnalyticsResult<Bi02RankingsResponse>> {
      const normalizedCompanyId = companyId.trim()
      if (!normalizedCompanyId) {
        return {
          ok: false,
          code: 'validation',
          message: 'Selecione uma empresa válida para consultar os rankings.',
        }
      }

      try {
        signal?.throwIfAborted()
        validateBi02Query(query)
        if (query.source === 'reconciled' && query.groupBy !== 'product') {
          return {
            ok: true,
            data: buildBi02Rankings({ companyId: normalizedCompanyId, query }),
          }
        }
        assertWindowWithinLimit(query.startDate, query.endDate)
        const window = { startDate: query.startDate, endDate: query.endDate }
        const base = { client, companyId: normalizedCompanyId, ...window, pageSize, maxPages, signal }

        async function readLegacy() {
          const source = 'legacy' as const
          const coverageQuery = { ...base, source }
          // A cobertura inicial termina antes da primeira requisição de fatos: o par de
          // assinaturas só prova estabilidade se a primeira leitura precede toda página.
          const coverageBefore = await readCoverage(coverageQuery)
          const sales = await readSection<RawLegacySaleRow>({ ...base, section: 'legacy_sales' })
          const coverageAfter = await readCoverage(coverageQuery)
          const retrieval = summarizeRetrieval([sales.retrieval], pageSize, maxPages)
          const coverage = deriveBi02CoverageEvidence({
            source,
            months: coverageAfter,
            truncated: retrieval.truncated,
            changedDuringRead:
              bi02CoverageSignature(coverageBefore) !== bi02CoverageSignature(coverageAfter),
          })
          const legacy = buildBi02LegacyDataset({
            companyId: normalizedCompanyId,
            timezone: sales.timezone,
            saleRows: sales.rows,
            coverage,
          })
          return { legacy, sections: retrieval.sections }
        }

        async function readOperational() {
          const source = 'operational' as const
          const coverageQuery = { ...base, source }
          // A cobertura inicial termina antes da primeira requisição de fatos; só depois as
          // seções são coletadas em paralelo.
          const coverageBefore = await readCoverage(coverageQuery)
          const [sales, adjustments, movements, cohort] = await Promise.all([
            readSection<RawBi02SaleFactRow>({ ...base, section: 'sale_facts' }),
            readSection<RawOperationalAdjustmentRow>({ ...base, section: 'adjustments' }),
            readSection<RawBi02MovementRow>({ ...base, section: 'movements' }),
            readSection<RawBi02CohortRow>({ ...base, section: 'cohort' }),
          ])
          const coverageAfter = await readCoverage(coverageQuery)
          const retrieval = summarizeRetrieval(
            [sales.retrieval, adjustments.retrieval, movements.retrieval, cohort.retrieval],
            pageSize,
            maxPages,
          )
          const coverage = deriveBi02CoverageEvidence({
            source,
            months: coverageAfter,
            truncated: retrieval.truncated,
            changedDuringRead:
              bi02CoverageSignature(coverageBefore) !== bi02CoverageSignature(coverageAfter),
          })
          const operational = buildBi02OperationalDataset({
            companyId: normalizedCompanyId,
            timezone: sales.timezone,
            startDate: query.startDate,
            saleRows: sales.rows,
            adjustmentRows: adjustments.rows,
            movementRows: movements.rows,
            cohortRows: cohort.rows,
            cohortEvidence: cohort.evidence,
            cohortTruncated: cohort.retrieval.truncated,
            coverage,
          })
          return { operational, sections: retrieval.sections }
        }

        const [operation, history] = await Promise.all([
          query.source === 'legacy' ? undefined : readOperational(),
          query.source === 'operational' ? undefined : readLegacy(),
        ])
        const response = buildBi02Rankings({
          companyId: normalizedCompanyId, query,
          operational: operation?.operational, legacy: history?.legacy,
        })
        const retrieval = summarizeRetrieval(
          [...(operation?.sections ?? []), ...(history?.sections ?? [])], pageSize, maxPages,
        )
        return { ok: true, data: response.available ? { ...response, retrieval } : response }
      } catch (error) {
        if (signal?.aborted) {
          return { ok: false, code: 'network', message: 'Consulta de rankings cancelada.' }
        }
        if (error instanceof Bi02QueryValidationError) {
          return {
            ok: false,
            code: error.code === 'unsupported_filter_for_source' ? 'unsupported_filter_for_source' : 'validation',
            message: error.message,
          }
        }
        if (error instanceof Bi02RpcError) {
          return mapSupabaseAnalyticsError(error.raw)
        }
        return mapSupabaseAnalyticsError({ message: error instanceof Error ? error.message : String(error), local: true })
      }
    },
  }
}
