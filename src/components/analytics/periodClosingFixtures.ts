/**
 * Fixtures sintéticas com estado para testes de conferência, fechamento mensal,
 * invalidação retroativa, histórico auditável e reconciliação idempotente (BI-01 / CA-37).
 *
 * Usa 100% dados sintéticos e delega os cálculos ao domínio puro (`src/analytics/domain.ts`).
 */
import {
  BI01_CLOSING_CONTRACT_VERSION,
  buildLegacyMonthlyAnalytics,
  buildOperationalMonthlyAnalytics,
  buildReconciledAnalyticsUnavailable,
  formatCompetenceMonthKey,
  isCompetencePastForBusinessDate,
  validateMonthlyAnalyticsQuery,
  type AnalyticsResult,
  type AnalyticsService,
  type CompetenceMonthKey,
  type ConcreteAnalyticsDataSource,
  type ConfirmPeriodClosingInput,
  type ConfirmPeriodClosingReceipt,
  type ExplicitPeriodClosingState,
  type LegacyAnalyticsDataset,
  type ListPeriodClosingsQuery,
  type MonthlyAnalyticsQuery,
  type MonthlyAnalyticsResponse,
  type OperationalAnalyticsDataset,
  type PeriodClosingCommandAbandonment,
  type PeriodClosingCommandReconciliation,
  type PeriodClosingHistoryEntry,
  type PeriodClosingInvalidationReason,
  type PeriodClosingReview,
  type PeriodClosingService,
  type ReviewPeriodClosingInput,
} from '../../analytics'
import { parseMoneyCents } from '../../domain/contracts'
import {
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  LEGACY_DATASET,
  OPERATIONAL_DATASET,
} from './analyticsFixtures'

export const FIXTURE_USER_ID = 'user-owner-synthetic-01'

function deterministicSha256(seed: string): string {
  // Hash determinístico de 64 caracteres hexadecimais apenas para fixtures sintéticas em jsdom.
  let h1 = 0x811c9dc5
  let h2 = 0x1000193
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (ch + i), 0x27d4eb2d) >>> 0
  }
  const block = `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
  return block.repeat(4)
}

interface StoredClosingRow {
  readonly closingId: string
  readonly source: ConcreteAnalyticsDataSource
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly competenceKey: CompetenceMonthKey
  readonly closingSequence: number
  readonly closedAt: string
  readonly closedBy: string
  readonly zeroActivityVerified: boolean
  readonly emptyActivitySetVerified: boolean
  readonly generalExpensesCoverageAttested: boolean
  readonly generalExpensesPolicyVersion:
    | 'operational_v1_attested_once_per_competence'
    | 'operational_v1_unattested_reference_only'
    | 'legacy_disabled_pending_mig03_d11_d18'
  readonly companyTimezone: string
  readonly businessDateAtClosing: string
  readonly activityFingerprint: string
  readonly generalExpensesFingerprint: string
  readonly evidenceFingerprint: string
  readonly activityFactCount: number
  readonly incompleteCostFactCount: number
  readonly realizedProfitCents: bigint | null
  readonly generalExpensesCount: number
  readonly generalExpensesTotalCents: bigint
  readonly resultAfterGeneralExpensesCents: bigint | null
  readonly note: string | null
}

type StoredIdempotencyRecord =
  | { readonly status: 'completed'; readonly executionId: string; readonly receipt: ConfirmPeriodClosingReceipt }
  | { readonly status: 'in_progress'; readonly executionId: string }
  | { readonly status: 'abandoned'; readonly executionId: string }

export type FixturePeriodClosingService = AnalyticsService &
  PeriodClosingService & {
  readonly queryCalls: MonthlyAnalyticsQuery[]
  readonly reviewCalls: ReviewPeriodClosingInput[]
  readonly confirmCalls: ConfirmPeriodClosingInput[]
  readonly checkCalls: string[]
  readonly abandonCalls: string[]
  readonly listCalls: (ListPeriodClosingsQuery | undefined)[]
  /** Simula uma alteração retroativa de despesa geral em um mês operacional (invalida fechamento anterior). */
  addOperationalGeneralExpense(
    competenceYear: number,
    competenceMonth: number,
    amountReais: number,
    description: string,
  ): void
  /** Simula uma nova venda operacional retroativa em um mês (invalida fechamento anterior). */
  bumpOperationalActivityVersion(competenceKey: CompetenceMonthKey): void
  /** Injeta estado manual no ledger de idempotência (ex.: para testes de F5/reconciliação). */
  seedIdempotencyState(idempotencyKey: string, state: StoredIdempotencyRecord): void
  /** Interceptadores opcionais para simular erro, conflito, atraso ou sessão expirada. */
  setNextConfirmHandler(
    handler:
      | ((input: ConfirmPeriodClosingInput) => Promise<AnalyticsResult<ConfirmPeriodClosingReceipt>>)
      | null,
  ): void
  setNextReviewHandler(
    handler:
      | ((
          companyId: string,
          input: ReviewPeriodClosingInput,
        ) => Promise<AnalyticsResult<PeriodClosingReview>>)
      | null,
  ): void
  setNextCheckHandler(
    handler:
      | ((
          companyId: string,
          idempotencyKey: string,
        ) => Promise<AnalyticsResult<PeriodClosingCommandReconciliation>>)
      | null,
  ): void
  setNextAbandonHandler(
    handler:
      | ((
          companyId: string,
          idempotencyKey: string,
        ) => Promise<AnalyticsResult<PeriodClosingCommandAbandonment>>)
      | null,
  ): void
  setNextListHandler(
    handler:
      | ((
          companyId: string,
          query?: ListPeriodClosingsQuery,
        ) => Promise<AnalyticsResult<readonly PeriodClosingHistoryEntry[]>>)
      | null,
  ): void
}

export function createFixturePeriodClosingService(options?: {
  readonly seedRetroactiveInvalidationOnMarch?: boolean
}): FixturePeriodClosingService {
  const queryCalls: MonthlyAnalyticsQuery[] = []
  const reviewCalls: ReviewPeriodClosingInput[] = []
  const confirmCalls: ConfirmPeriodClosingInput[] = []
  const checkCalls: string[] = []
  const abandonCalls: string[] = []
  const listCalls: (ListPeriodClosingsQuery | undefined)[] = []

  const operationalExpenses = [
    ...(OPERATIONAL_DATASET.generalExpensesReference ?? []),
    {
      obligationId: 'ob-energia-jun',
      competenceDate: '2026-06-15',
      competenceYear: 2026,
      competenceMonth: 6,
      amountCents: parseMoneyCents(28000),
      description: 'Energia e internet da oficina',
    },
    {
      obligationId: 'ob-aluguel-mai',
      competenceDate: '2026-05-05',
      competenceYear: 2026,
      competenceMonth: 5,
      amountCents: parseMoneyCents(60000),
      description: 'Aluguel da sala',
    },
  ]

  const activityVersionBump = new Map<string, number>()
  const storedClosings: StoredClosingRow[] = []
  const idempotencyLedger = new Map<string, StoredIdempotencyRecord>()
  let nextConfirmHandler:
    | ((input: ConfirmPeriodClosingInput) => Promise<AnalyticsResult<ConfirmPeriodClosingReceipt>>)
    | null = null
  let nextReviewHandler:
    | ((
        companyId: string,
        input: ReviewPeriodClosingInput,
      ) => Promise<AnalyticsResult<PeriodClosingReview>>)
    | null = null
  let nextCheckHandler:
    | ((
        companyId: string,
        idempotencyKey: string,
      ) => Promise<AnalyticsResult<PeriodClosingCommandReconciliation>>)
    | null = null
  let nextAbandonHandler:
    | ((
        companyId: string,
        idempotencyKey: string,
      ) => Promise<AnalyticsResult<PeriodClosingCommandAbandonment>>)
    | null = null
  let nextListHandler:
    | ((
        companyId: string,
        query?: ListPeriodClosingsQuery,
      ) => Promise<AnalyticsResult<readonly PeriodClosingHistoryEntry[]>>)
    | null = null

  function computeLiveEvidence(source: ConcreteAnalyticsDataSource, year: number, month: number) {
    const key = formatCompetenceMonthKey(year, month)
    const bump = activityVersionBump.get(`${source}:${key}`) ?? 0

    if (source === 'operational') {
      const units = OPERATIONAL_DATASET.saleUnits.filter(
        (u) => u.competenceYear === year && u.competenceMonth === month,
      )
      const disposals = (OPERATIONAL_DATASET.disposals ?? []).filter(
        (d) => d.competenceYear === year && d.competenceMonth === month,
      )
      const expenses = operationalExpenses.filter(
        (e) => e.competenceYear === year && e.competenceMonth === month,
      )
      const activityFactCount = units.length + disposals.length
      const incompleteCostFactCount =
        units.filter((u) => u.costState === 'unknown').length +
        disposals.filter((d) => d.costState === 'unknown').length

      let knownProfit = 0n
      for (const u of units) {
        if (u.profitCents !== null) knownProfit += BigInt(u.profitCents)
      }
      for (const d of disposals) {
        if (d.managerialLossCents !== null) knownProfit -= BigInt(d.managerialLossCents)
      }
      const generalExpensesTotalCents = expenses.reduce(
        (sum, exp) => sum + BigInt(exp.amountCents),
        0n,
      )
      const emptyActivitySetVerified = activityFactCount === 0
      const realizedProfitCents =
        incompleteCostFactCount > 0 ? null : emptyActivitySetVerified ? 0n : knownProfit
      const projectedResultAfterGeneralExpensesCents =
        realizedProfitCents !== null ? realizedProfitCents - generalExpensesTotalCents : null

      const activityFingerprint = deterministicSha256(
        `op-act:${key}:${units.map((u) => u.saleLineId).join(',')}:${disposals.map((d) => d.eventId).join(',')}:v${bump}`,
      )
      const generalExpensesFingerprint = deterministicSha256(
        `op-exp:${key}:${expenses.map((e) => `${e.obligationId}:${e.amountCents}`).join(',')}`,
      )
      const evidenceFingerprint = deterministicSha256(
        `op-ev:${key}:${activityFingerprint}:${generalExpensesFingerprint}`,
      )

      return {
        source,
        competenceYear: year,
        competenceMonth: month,
        activityFingerprint,
        generalExpensesFingerprint,
        evidenceFingerprint,
        activityFactCount,
        emptyActivitySetVerified,
        incompleteCostFactCount,
        knownManagerialResultCents: knownProfit,
        realizedProfitCents,
        generalExpensesCount: expenses.length,
        generalExpensesTotalCents,
        projectedResultAfterGeneralExpensesCents,
        snapshotSummary: { units: units.length, disposals: disposals.length },
      }
    }

    const sales = LEGACY_DATASET.sales.filter(
      (s) => s.competence.competenceYear === year && s.competence.competenceMonth === month,
    )
    const expenses = (LEGACY_DATASET.expenses ?? []).filter(
      (e) => e.competence.competenceYear === year && e.competence.competenceMonth === month,
    )
    const activityFactCount = sales.length
    const incompleteCostFactCount = sales.filter(
      (s) => s.unitCostCents === null || (s.unitCostCents === 0 && !s.unitCostZeroConfirmed),
    ).length
    let knownProfit = 0n
    for (const s of sales) {
      if (s.totalRevenueCents !== null && s.totalCostCents !== null) {
        knownProfit += BigInt(s.totalRevenueCents - s.totalCostCents)
      }
    }
    const generalExpensesTotalCents = expenses.reduce(
      (sum, exp) => sum + BigInt(exp.resolvedAmountCents),
      0n,
    )
    const emptyActivitySetVerified = activityFactCount === 0
    const realizedProfitCents =
      incompleteCostFactCount > 0 ? null : emptyActivitySetVerified ? 0n : knownProfit

    const activityFingerprint = deterministicSha256(
      `leg-act:${key}:${sales.map((s) => s.legacyRecordId).join(',')}:v${bump}`,
    )
    const generalExpensesFingerprint = deterministicSha256(
      `leg-exp:${key}:${expenses.map((e) => `${e.legacyExpenseId}:${e.resolvedAmountCents}`).join(',')}`,
    )
    const evidenceFingerprint = deterministicSha256(
      `leg-ev:${key}:${activityFingerprint}:${generalExpensesFingerprint}`,
    )

    return {
      source,
      competenceYear: year,
      competenceMonth: month,
      activityFingerprint,
      generalExpensesFingerprint,
      evidenceFingerprint,
      activityFactCount,
      emptyActivitySetVerified,
      incompleteCostFactCount,
      knownManagerialResultCents: knownProfit,
      realizedProfitCents,
      generalExpensesCount: expenses.length,
      generalExpensesTotalCents,
      projectedResultAfterGeneralExpensesCents: null,
      snapshotSummary: { sales: sales.length, expenses: expenses.length },
    }
  }

  function evaluateStoredClosing(row: StoredClosingRow, isLatest: boolean) {
    const live = computeLiveEvidence(row.source, row.competenceYear, row.competenceMonth)
    const invalidationReasons: PeriodClosingInvalidationReason[] = []
    if (live.activityFingerprint !== row.activityFingerprint) {
      invalidationReasons.push('activity_changed')
    }
    if (live.generalExpensesFingerprint !== row.generalExpensesFingerprint) {
      invalidationReasons.push('general_expenses_changed')
    }
    const validationStatus =
      !isLatest
        ? ('superseded' as const)
        : invalidationReasons.length > 0
          ? ('invalidated_by_retroactive_change' as const)
          : ('valid' as const)
    return { live, invalidationReasons, validationStatus }
  }

  function buildPeriodClosingsForSource(
    source: ConcreteAnalyticsDataSource,
  ): readonly ExplicitPeriodClosingState[] {
    const baseClosings = (
      source === 'operational' ? OPERATIONAL_DATASET.periodClosings : LEGACY_DATASET.periodClosings
    ) ?? []

    const byKey = new Map<CompetenceMonthKey, ExplicitPeriodClosingState>()
    for (const base of baseClosings) {
      const key = formatCompetenceMonthKey(base.competenceYear, base.competenceMonth)
      byKey.set(key, base)
    }

    const grouped = new Map<CompetenceMonthKey, StoredClosingRow[]>()
    for (const row of storedClosings) {
      if (row.source !== source) continue
      const list = grouped.get(row.competenceKey) ?? []
      list.push(row)
      grouped.set(row.competenceKey, list)
    }

    for (const [key, list] of grouped.entries()) {
      const sorted = [...list].sort((a, b) => a.closingSequence - b.closingSequence)
      const latest = sorted[sorted.length - 1]!
      const { live, invalidationReasons, validationStatus } = evaluateStoredClosing(latest, true)
      const valid = validationStatus === 'valid'
      byKey.set(key, {
        competenceYear: latest.competenceYear,
        competenceMonth: latest.competenceMonth,
        source,
        closingStatus: valid ? 'closed' : 'unconfirmed',
        declaredCoverage: valid ? 'complete' : 'missing',
        closedAt: valid ? latest.closedAt : null,
        zeroActivityVerified: valid ? latest.zeroActivityVerified : false,
        note: latest.note,
        closingId: latest.closingId,
        closingSequence: latest.closingSequence,
        closingHistoryCount: sorted.length,
        closedBy: latest.closedBy,
        validationStatus: valid ? 'valid' : 'invalidated_by_retroactive_change',
        invalidationReasons,
        lastClosedAt: latest.closedAt,
        recordedZeroActivityVerified: latest.zeroActivityVerified,
        emptyActivitySetVerified: latest.emptyActivitySetVerified,
        generalExpensesCoverageAttested: valid ? latest.generalExpensesCoverageAttested : false,
        recordedGeneralExpensesCoverageAttested: latest.generalExpensesCoverageAttested,
        generalExpensesPolicyVersion: latest.generalExpensesPolicyVersion,
        activityFingerprint: latest.activityFingerprint,
        currentActivityFingerprint: live.activityFingerprint,
        generalExpensesFingerprint: latest.generalExpensesFingerprint,
        currentGeneralExpensesFingerprint: live.generalExpensesFingerprint,
        evidenceFingerprint: latest.evidenceFingerprint,
        currentEvidenceFingerprint: live.evidenceFingerprint,
        companyTimezone: latest.companyTimezone,
        businessDateAtClosing: latest.businessDateAtClosing,
        recordedRealizedProfitCents: latest.realizedProfitCents,
        recordedGeneralExpensesTotalCents: latest.generalExpensesTotalCents,
        recordedResultAfterGeneralExpensesCents: latest.resultAfterGeneralExpensesCents,
      })
    }

    return Array.from(byKey.values())
  }

  function seedClosing(
    source: ConcreteAnalyticsDataSource,
    year: number,
    month: number,
    opts: {
      readonly zeroActivityVerified?: boolean
      readonly generalExpensesCoverageAttested?: boolean
      readonly closedAt?: string
      readonly note?: string | null
    } = {},
  ) {
    const key = formatCompetenceMonthKey(year, month)
    const live = computeLiveEvidence(source, year, month)
    const existingForPeriod = storedClosings.filter(
      (entry) => entry.source === source && entry.competenceKey === key,
    )
    const seq = existingForPeriod.length + 1
    const attested = source === 'operational' && Boolean(opts.generalExpensesCoverageAttested)
    const resultAfter =
      attested && live.realizedProfitCents !== null
        ? live.realizedProfitCents - live.generalExpensesTotalCents
        : null
    const row: StoredClosingRow = {
      closingId: `closing-${source}-${key}-seq-${seq}`,
      source,
      competenceYear: year,
      competenceMonth: month,
      competenceKey: key,
      closingSequence: seq,
      closedAt: opts.closedAt ?? '2026-07-02T14:30:00.000Z',
      closedBy: FIXTURE_USER_ID,
      zeroActivityVerified: Boolean(opts.zeroActivityVerified),
      emptyActivitySetVerified: live.emptyActivitySetVerified,
      generalExpensesCoverageAttested: attested,
      generalExpensesPolicyVersion:
        source === 'legacy'
          ? 'legacy_disabled_pending_mig03_d11_d18'
          : attested
            ? 'operational_v1_attested_once_per_competence'
            : 'operational_v1_unattested_reference_only',
      companyTimezone: 'America/Sao_Paulo',
      businessDateAtClosing: FIXTURE_BUSINESS_DATE,
      activityFingerprint: live.activityFingerprint,
      generalExpensesFingerprint: live.generalExpensesFingerprint,
      evidenceFingerprint: live.evidenceFingerprint,
      activityFactCount: live.activityFactCount,
      incompleteCostFactCount: live.incompleteCostFactCount,
      realizedProfitCents: live.realizedProfitCents,
      generalExpensesCount: live.generalExpensesCount,
      generalExpensesTotalCents: live.generalExpensesTotalCents,
      resultAfterGeneralExpensesCents: resultAfter,
      note: opts.note ?? null,
    }
    storedClosings.push(row)
    return row
  }

  // Semeia fechamentos iniciais para março (com despesas atestadas) e abril (sem atestação de despesas).
  seedClosing('operational', 2026, 3, {
    generalExpensesCoverageAttested: true,
    closedAt: '2026-04-02T15:00:00.000Z',
    note: 'Fechamento inicial de março',
  })
  seedClosing('operational', 2026, 4, {
    generalExpensesCoverageAttested: false,
    closedAt: '2026-05-03T12:00:00.000Z',
  })

  if (options?.seedRetroactiveInvalidationOnMarch) {
    operationalExpenses.push({
      obligationId: 'ob-retro-mar-2',
      competenceDate: '2026-03-28',
      competenceYear: 2026,
      competenceMonth: 3,
      amountCents: parseMoneyCents(15000),
      description: 'Manutenção retroativa de bancada',
    })
  }

  function currentOperationalDataset(): OperationalAnalyticsDataset {
    return {
      ...OPERATIONAL_DATASET,
      generalExpensesReference: operationalExpenses,
      periodClosings: buildPeriodClosingsForSource('operational'),
    }
  }

  function currentLegacyDataset(): LegacyAnalyticsDataset {
    return {
      ...LEGACY_DATASET,
      periodClosings: buildPeriodClosingsForSource('legacy'),
    }
  }

  function buildReceipt(row: StoredClosingRow, replayed: boolean): ConfirmPeriodClosingReceipt {
    return {
      replayed,
      executionId: `exec-${row.closingId}`,
      closingId: row.closingId,
      companyId: FIXTURE_COMPANY_ID,
      source: row.source,
      competenceYear: row.competenceYear,
      competenceMonth: row.competenceMonth,
      competenceKey: row.competenceKey,
      closingSequence: row.closingSequence,
      closedAt: row.closedAt,
      closedBy: row.closedBy,
      zeroActivityVerified: row.zeroActivityVerified,
      emptyActivitySetVerified: row.emptyActivitySetVerified,
      generalExpensesCoverageAttested: row.generalExpensesCoverageAttested,
      generalExpensesPolicyVersion: row.generalExpensesPolicyVersion,
      companyTimezone: row.companyTimezone,
      businessDateAtClosing: row.businessDateAtClosing,
      activityFingerprint: row.activityFingerprint,
      generalExpensesFingerprint: row.generalExpensesFingerprint,
      evidenceFingerprint: row.evidenceFingerprint,
      activityFactCount: row.activityFactCount,
      incompleteCostFactCount: row.incompleteCostFactCount,
      realizedProfitCents: row.realizedProfitCents,
      generalExpensesCount: row.generalExpensesCount,
      generalExpensesTotalCents: row.generalExpensesTotalCents,
      resultAfterGeneralExpensesCents: row.resultAfterGeneralExpensesCents,
      snapshotSummary: {},
      note: row.note,
    }
  }

  return {
    queryCalls,
    reviewCalls,
    confirmCalls,
    checkCalls,
    abandonCalls,
    listCalls,

    addOperationalGeneralExpense(year, month, amountReais, description) {
      operationalExpenses.push({
        obligationId: `ob-dyn-${year}-${month}-${operationalExpenses.length + 1}`,
        competenceDate: `${year}-${String(month).padStart(2, '0')}-20`,
        competenceYear: year,
        competenceMonth: month,
        amountCents: parseMoneyCents(Math.round(amountReais * 100)),
        description,
      })
    },

    bumpOperationalActivityVersion(competenceKey) {
      const k = `operational:${competenceKey}`
      activityVersionBump.set(k, (activityVersionBump.get(k) ?? 0) + 1)
    },

    seedIdempotencyState(idempotencyKey, state) {
      idempotencyLedger.set(idempotencyKey, state)
    },

    setNextConfirmHandler(handler) {
      nextConfirmHandler = handler
    },

    setNextReviewHandler(handler) {
      nextReviewHandler = handler
    },

    setNextCheckHandler(handler) {
      nextCheckHandler = handler
    },

    setNextAbandonHandler(handler) {
      nextAbandonHandler = handler
    },

    setNextListHandler(handler) {
      nextListHandler = handler
    },

    async queryMonthlyMetrics(
      companyId,
      query,
    ): Promise<AnalyticsResult<MonthlyAnalyticsResponse>> {
      queryCalls.push(query)
      if (companyId !== FIXTURE_COMPANY_ID) {
        return { ok: false, code: 'forbidden', message: 'Empresa fora do escopo.' }
      }
      const validation = validateMonthlyAnalyticsQuery(query)
      if (!validation.ok) {
        return {
          ok: false,
          code:
            validation.code === 'unsupported_filter_for_source'
              ? 'unsupported_filter_for_source'
              : 'validation',
          message: validation.error,
        }
      }
      if (query.source === 'operational') {
        return {
          ok: true,
          data: buildOperationalMonthlyAnalytics(currentOperationalDataset(), query),
        }
      }
      if (query.source === 'legacy') {
        return {
          ok: true,
          data: buildLegacyMonthlyAnalytics(currentLegacyDataset(), query),
        }
      }
      return {
        ok: true,
        data: buildReconciledAnalyticsUnavailable({
          companyId,
          businessDate: FIXTURE_BUSINESS_DATE,
          timezone: 'America/Sao_Paulo',
          query,
          operationalSaleUnits: OPERATIONAL_DATASET.saleUnits,
          legacySales: LEGACY_DATASET.sales,
        }),
      }
    },

    async reviewPeriodClosing(
      companyId,
      input,
    ): Promise<AnalyticsResult<PeriodClosingReview>> {
      reviewCalls.push(input)
      if (nextReviewHandler) {
        const handler = nextReviewHandler
        nextReviewHandler = null
        return handler(companyId, input)
      }
      if (companyId !== FIXTURE_COMPANY_ID) {
        return { ok: false, code: 'forbidden', message: 'Sem permissão ativa nesta empresa.' }
      }
      const competenceKey = formatCompetenceMonthKey(input.competenceYear, input.competenceMonth)
      const isPastMonth = isCompetencePastForBusinessDate(
        input.competenceYear,
        input.competenceMonth,
        FIXTURE_BUSINESS_DATE,
      )
      const evidence = computeLiveEvidence(input.source, input.competenceYear, input.competenceMonth)
      const periodClosings = buildPeriodClosingsForSource(input.source)
      const latestClosing =
        periodClosings.find(
          (c) =>
            c.competenceYear === input.competenceYear &&
            c.competenceMonth === input.competenceMonth &&
            c.closingId,
        ) ?? null
      const historyCount = storedClosings.filter(
        (c) => c.source === input.source && c.competenceKey === competenceKey,
      ).length

      const blockingReasons: ('current_or_future_month_not_closable' | 'already_closed_with_current_evidence')[] = []
      if (!isPastMonth) {
        blockingReasons.push('current_or_future_month_not_closable')
      }
      const alreadyClosedSameEvidenceAndExpenses =
        latestClosing !== null &&
        latestClosing.validationStatus === 'valid' &&
        latestClosing.evidenceFingerprint === evidence.evidenceFingerprint &&
        (input.source === 'legacy' || latestClosing.generalExpensesCoverageAttested === true)
      if (alreadyClosedSameEvidenceAndExpenses) {
        blockingReasons.push('already_closed_with_current_evidence')
      }

      return {
        ok: true,
        data: {
          contractVersion: BI01_CLOSING_CONTRACT_VERSION,
          companyId,
          source: input.source,
          competenceYear: input.competenceYear,
          competenceMonth: input.competenceMonth,
          competenceKey,
          timezone: 'America/Sao_Paulo',
          businessDate: FIXTURE_BUSINESS_DATE,
          currentCompetenceKey: '2026-07',
          isPastMonth,
          canClose: blockingReasons.length === 0,
          blockingReasons,
          requiresZeroActivityAttestation: evidence.emptyActivitySetVerified,
          emptyActivitySetVerified: evidence.emptyActivitySetVerified,
          hasIncompleteCost: evidence.incompleteCostFactCount > 0,
          canAttestGeneralExpensesCoverage: input.source === 'operational',
          wouldBeRecordEligibleAfterClose: evidence.incompleteCostFactCount === 0,
          wouldComputeResultAfterGeneralExpensesIfAttested:
            input.source === 'operational' && evidence.incompleteCostFactCount === 0,
          evidence,
          latestClosing,
          closingHistoryCount: historyCount,
          checklist: { items: [], fingerprint: 'c'.repeat(64), blocked: false },
        },
      }
    },

    async confirmPeriodClosing(
      input,
    ): Promise<AnalyticsResult<ConfirmPeriodClosingReceipt>> {
      confirmCalls.push(input)
      if (nextConfirmHandler) {
        const handler = nextConfirmHandler
        nextConfirmHandler = null
        return handler(input)
      }
      if (input.companyId !== FIXTURE_COMPANY_ID) {
        return { ok: false, code: 'forbidden', message: 'Sem permissão ativa nesta empresa.' }
      }
      const existingCommand = idempotencyLedger.get(input.idempotencyKey)
      if (existingCommand) {
        if (existingCommand.status === 'completed') {
          return {
            ok: true,
            data: { ...existingCommand.receipt, replayed: true },
          }
        }
        if (existingCommand.status === 'abandoned') {
          return {
            ok: false,
            code: 'abandoned',
            message: 'A chave de idempotência foi abandonada no servidor.',
          }
        }
        return {
          ok: false,
          code: 'conflict',
          message: 'idempotency_conflict: comando já está em andamento com esta chave.',
        }
      }

      if (
        !isCompetencePastForBusinessDate(
          input.competenceYear,
          input.competenceMonth,
          FIXTURE_BUSINESS_DATE,
        )
      ) {
        return {
          ok: false,
          code: 'validation',
          message: 'current_or_future_month_cannot_be_closed',
        }
      }

      if (input.source === 'legacy' && input.generalExpensesCoverageAttested) {
        return {
          ok: false,
          code: 'validation',
          message: 'legacy_expense_deduction_not_allowed',
        }
      }

      const live = computeLiveEvidence(input.source, input.competenceYear, input.competenceMonth)
      if (input.expectedEvidenceFingerprint.toLowerCase() !== live.evidenceFingerprint) {
        return {
          ok: false,
          code: 'conflict',
          message: 'closing_evidence_stale: evidência do mês de referência mudou após a conferência.',
        }
      }

      if (live.emptyActivitySetVerified && !input.zeroActivityVerified) {
        return {
          ok: false,
          code: 'validation',
          message: 'zero_activity_attestation_required',
        }
      }

      const row = seedClosing(input.source, input.competenceYear, input.competenceMonth, {
        zeroActivityVerified: input.zeroActivityVerified,
        generalExpensesCoverageAttested: input.generalExpensesCoverageAttested,
        closedAt: '2026-07-12T15:00:00.000Z',
        note: input.note ?? null,
      })
      const receipt = buildReceipt(row, false)
      idempotencyLedger.set(input.idempotencyKey, {
        status: 'completed',
        executionId: receipt.executionId,
        receipt,
      })
      return { ok: true, data: receipt }
    },

    async listPeriodClosings(
      companyId,
      query,
    ): Promise<AnalyticsResult<readonly PeriodClosingHistoryEntry[]>> {
      listCalls.push(query)
      if (nextListHandler) {
        const handler = nextListHandler
        nextListHandler = null
        return handler(companyId, query)
      }
      if (companyId !== FIXTURE_COMPANY_ID) {
        return { ok: false, code: 'forbidden', message: 'Empresa fora do escopo.' }
      }
      const filtered = storedClosings.filter((row) => {
        if (query?.source && row.source !== query.source) return false
        if (query?.startMonth && row.competenceKey < query.startMonth) return false
        if (query?.endMonth && row.competenceKey > query.endMonth) return false
        return true
      })

      const latestSeqByPeriod = new Map<string, number>()
      for (const row of storedClosings) {
        const key = `${row.source}:${row.competenceKey}`
        latestSeqByPeriod.set(key, Math.max(latestSeqByPeriod.get(key) ?? 0, row.closingSequence))
      }

      const entries: PeriodClosingHistoryEntry[] = filtered.map((row) => {
        const isLatest = latestSeqByPeriod.get(`${row.source}:${row.competenceKey}`) === row.closingSequence
        const { live, invalidationReasons, validationStatus } = evaluateStoredClosing(row, isLatest)
        return {
          closingId: row.closingId,
          companyId: FIXTURE_COMPANY_ID,
          source: row.source,
          competenceYear: row.competenceYear,
          competenceMonth: row.competenceMonth,
          competenceKey: row.competenceKey,
          closingSequence: row.closingSequence,
          isLatestForPeriod: isLatest,
          validationStatus,
          invalidationReasons,
          zeroActivityVerified: row.zeroActivityVerified,
          emptyActivitySetVerified: row.emptyActivitySetVerified,
          generalExpensesCoverageAttested: row.generalExpensesCoverageAttested,
          generalExpensesPolicyVersion: row.generalExpensesPolicyVersion,
          companyTimezone: row.companyTimezone,
          businessDateAtClosing: row.businessDateAtClosing,
          activityFingerprint: row.activityFingerprint,
          generalExpensesFingerprint: row.generalExpensesFingerprint,
          evidenceFingerprint: row.evidenceFingerprint,
          currentEvidenceFingerprint: live.evidenceFingerprint,
          activityFactCount: row.activityFactCount,
          incompleteCostFactCount: row.incompleteCostFactCount,
          realizedProfitCents: row.realizedProfitCents,
          generalExpensesCount: row.generalExpensesCount,
          generalExpensesTotalCents: row.generalExpensesTotalCents,
          resultAfterGeneralExpensesCents: row.resultAfterGeneralExpensesCents,
          snapshotSummary: {},
          note: row.note,
          closedBy: row.closedBy,
          closedAt: row.closedAt,
        }
      })

      return { ok: true, data: entries }
    },

    async checkPeriodClosingCommand(
      companyId,
      idempotencyKey,
    ): Promise<AnalyticsResult<PeriodClosingCommandReconciliation>> {
      checkCalls.push(idempotencyKey)
      if (nextCheckHandler) {
        const handler = nextCheckHandler
        nextCheckHandler = null
        return handler(companyId, idempotencyKey)
      }
      if (companyId !== FIXTURE_COMPANY_ID) {
        return { ok: false, code: 'forbidden', message: 'Empresa fora do escopo.' }
      }
      const found = idempotencyLedger.get(idempotencyKey)
      if (!found) {
        return { ok: true, data: { status: 'not_found' } }
      }
      if (found.status === 'in_progress') {
        return { ok: true, data: { status: 'in_progress' } }
      }
      if (found.status === 'abandoned') {
        return { ok: true, data: { status: 'abandoned', executionId: found.executionId } }
      }
      return {
        ok: true,
        data: {
          status: 'completed',
          executionId: found.executionId,
          receipt: { ...found.receipt, replayed: true },
        },
      }
    },

    async abandonPeriodClosingCommand(
      companyId,
      idempotencyKey,
    ): Promise<AnalyticsResult<PeriodClosingCommandAbandonment>> {
      abandonCalls.push(idempotencyKey)
      if (nextAbandonHandler) {
        const handler = nextAbandonHandler
        nextAbandonHandler = null
        return handler(companyId, idempotencyKey)
      }
      if (companyId !== FIXTURE_COMPANY_ID) {
        return { ok: false, code: 'forbidden', message: 'Empresa fora do escopo.' }
      }
      const found = idempotencyLedger.get(idempotencyKey)
      if (found?.status === 'completed') {
        return {
          ok: true,
          data: {
            outcome: 'completed',
            executionId: found.executionId,
            receipt: { ...found.receipt, replayed: true },
          },
        }
      }
      const executionId = found?.executionId ?? `exec-abandoned-${idempotencyKey.slice(0, 8)}`
      idempotencyLedger.set(idempotencyKey, { status: 'abandoned', executionId })
      return {
        ok: true,
        data: { outcome: 'abandoned', executionId },
      }
    },
  }
}
