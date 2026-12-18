/**
 * Fixtures sintéticas da ALT-01: um `StockAlertsService` em memória que obedece ao contrato
 * (filtros, ordem, paginação, contagens da empresa inteira, versão otimista das políticas) e dados
 * inventados. Usadas só em testes e em pré-visualização; nunca em produção. Nenhum dado é real.
 */
import {
  AGING_BAND_LABELS,
  ALT01_CONTRACT_VERSION,
  DEFAULT_AGING_THRESHOLDS,
  MAX_ALERT_SNOOZE_DAYS,
  normalizeCategoryKey,
  type AgingBand,
  type AlertableAgingBand,
  type CategoryAgingPolicyRecord,
  type EvaluateStockAlertsOnOpenResult,
  type MonetaryCoverageAggregate,
  type ResolvedCategoryAgingPolicy,
  type StockAgingReport,
  type StockAlertListCounts,
  type StockAlertListItem,
  type StockAlertListQuery,
  type StockAlertResult,
  type StockAlertServiceErrorCode,
  type StockAlertsService,
  type StockCapitalBucketSummary,
} from '../../alerts'
import type { ItemOperationalStatus } from '../../domain/contracts'
import { addDaysToBusinessDate } from './alertsModel'

export const FIXTURE_COMPANY_ID = '00000000-0000-4000-8000-0000000000c1'
export const FIXTURE_USER_ID = '00000000-0000-4000-8000-0000000000u1'
export const FIXTURE_BUSINESS_DATE = '2026-12-12'
export const FIXTURE_TIMEZONE = 'America/Sao_Paulo'
export const FIXTURE_EVALUATED_AT = '2026-12-12T13:00:00.000Z'

const BAND_RANK: Record<AlertableAgingBand, number> = { attention: 1, stalled: 2, critical: 3 }

/* ---------- Construtores de dados ---------- */

export function coverage(input: {
  readonly itemCount: number
  readonly known: number
  readonly declaredZero?: number
  readonly totalCents: bigint | null
}): MonetaryCoverageAggregate {
  const { itemCount, known, totalCents } = input
  const declaredZero = input.declaredZero ?? 0
  const unknown = itemCount - known
  if (itemCount === 0) {
    return {
      itemCount: 0,
      knownItemCount: 0,
      unknownItemCount: 0,
      declaredZeroItemCount: 0,
      coverageStatus: 'empty',
      coverageBasisPoints: null,
      completeTotalCents: 0n,
      knownSubtotalCents: 0n,
    }
  }
  const basisPoints = Math.floor((known * 10000) / itemCount)
  if (known === 0) {
    return {
      itemCount,
      knownItemCount: 0,
      unknownItemCount: unknown,
      declaredZeroItemCount: 0,
      coverageStatus: 'unavailable',
      coverageBasisPoints: 0,
      completeTotalCents: null,
      knownSubtotalCents: null,
    }
  }
  return {
    itemCount,
    knownItemCount: known,
    unknownItemCount: unknown,
    declaredZeroItemCount: declaredZero,
    coverageStatus: unknown === 0 ? 'complete' : 'partial',
    coverageBasisPoints: basisPoints,
    completeTotalCents: unknown === 0 ? totalCents : null,
    knownSubtotalCents: totalCents,
  }
}

const NO_STATUS_COUNTS: Record<ItemOperationalStatus, number> = {
  pending_inspection: 0,
  available: 0,
  reserved: 0,
  in_maintenance: 0,
  in_testing: 0,
  sold: 0,
  returned_for_inspection: 0,
  traded: 0,
  discarded: 0,
  own_use: 0,
}

export function bucket(
  itemCount: number,
  cost: MonetaryCoverageAggregate,
  sale: MonetaryCoverageAggregate,
  countsByStatus: Partial<Record<ItemOperationalStatus, number>> = { available: itemCount },
): StockCapitalBucketSummary {
  return { itemCount, costCapital: cost, estimatedSaleValue: sale, countsByStatus: { ...NO_STATUS_COUNTS, ...countsByStatus } }
}

export function defaultPolicy(category: string): ResolvedCategoryAgingPolicy {
  return {
    categoryNormalized: normalizeCategoryKey(category),
    matchedCategory: null,
    policySource: 'default',
    thresholds: DEFAULT_AGING_THRESHOLDS,
    alertOnReserved: false,
    alertOnInMaintenance: false,
  }
}

export function buildAlert(overrides: Partial<StockAlertListItem> & { readonly id: string }): StockAlertListItem {
  const band = overrides.band ?? 'stalled'
  return {
    companyId: FIXTURE_COMPANY_ID,
    itemId: `item-${overrides.id}`,
    itemSku: `SKU-${overrides.id.slice(-3)}`,
    itemTitle: `Peça sintética ${overrides.id.slice(-3)}`,
    itemCategory: 'GPU',
    cycleNumber: 1,
    band,
    deduplicationKey: `${FIXTURE_COMPANY_ID}:item-${overrides.id}:c1:${band}`,
    status: 'unread',
    triggeredAt: '2026-12-10T12:00:00.000Z',
    triggeredBusinessDate: '2026-12-10',
    triggeredAgeDays: band === 'critical' ? 47 : band === 'stalled' ? 32 : 17,
    skippedLowerBands: [],
    policySnapshot: {
      policySource: 'default',
      matchedCategory: null,
      thresholds: DEFAULT_AGING_THRESHOLDS,
      alertOnReserved: false,
      alertOnInMaintenance: false,
    },
    readAt: null,
    snoozedAt: null,
    snoozedUntilBusinessDate: null,
    snoozeCount: 0,
    resolvedAt: null,
    resolvedBusinessDate: null,
    resolutionReason: null,
    resolutionNote: null,
    version: 1,
    itemOperationalStatus: 'available',
    suspensionReason: null,
    isActionable: true,
    ...overrides,
  }
}

/** Conjunto fixo de avisos: faixas, categorias e estados variados. */
export function buildFixtureAlerts(): readonly StockAlertListItem[] {
  return [
    buildAlert({ id: 'a-001', band: 'critical', itemSku: 'GPU-0001', itemTitle: 'RTX 3070 Gigabyte (sintética)', itemCategory: 'GPU', triggeredAgeDays: 52, skippedLowerBands: ['attention', 'stalled'], triggeredAt: '2026-12-11T12:00:00.000Z' }),
    buildAlert({ id: 'a-002', band: 'critical', itemSku: 'SSD-0002', itemTitle: 'SSD NVMe 1 TB (sintético)', itemCategory: 'SSD', triggeredAgeDays: 48, triggeredAt: '2026-12-10T12:00:00.000Z' }),
    buildAlert({ id: 'a-003', band: 'stalled', itemSku: 'GPU-0003', itemTitle: 'RX 6600 XFX (sintética)', itemCategory: 'GPU', status: 'read', readAt: '2026-12-11T15:00:00.000Z', policySnapshot: { policySource: 'category', matchedCategory: 'GPU', thresholds: { attentionMinDays: 10, stalledMinDays: 20, criticalMinDays: 40 }, alertOnReserved: false, alertOnInMaintenance: false }, triggeredAgeDays: 22 }),
    buildAlert({ id: 'a-004', band: 'stalled', itemSku: 'RAM-0004', itemTitle: 'Memória DDR4 16 GB (sintética)', itemCategory: 'RAM', triggeredAgeDays: 33 }),
    buildAlert({ id: 'a-005', band: 'attention', itemSku: 'FNT-0005', itemTitle: 'Fonte 650 W 80 Plus (sintética)', itemCategory: 'Fonte', triggeredAgeDays: 18 }),
    buildAlert({ id: 'a-006', band: 'attention', itemSku: 'GPU-0006', itemTitle: 'GTX 1660 Super (sintética)', itemCategory: 'GPU', status: 'snoozed', snoozedAt: '2026-12-09T12:00:00.000Z', snoozedUntilBusinessDate: '2026-12-20', snoozeCount: 1, isActionable: false, triggeredAgeDays: 19 }),
    buildAlert({ id: 'a-007', band: 'stalled', itemSku: 'GPU-0007', itemTitle: 'RTX 4060 reservada (sintética)', itemCategory: 'GPU', itemOperationalStatus: 'reserved', suspensionReason: 'reserved', isActionable: false, triggeredAgeDays: 35 }),
    buildAlert({ id: 'a-008', band: 'attention', itemSku: 'SSD-0008', itemTitle: 'SSD SATA 480 GB em manutenção (sintético)', itemCategory: 'SSD', itemOperationalStatus: 'in_maintenance', suspensionReason: 'in_maintenance', isActionable: false, triggeredAgeDays: 20 }),
    buildAlert({ id: 'a-009', band: 'critical', itemSku: 'GPU-0009', itemTitle: 'GTX 1060 (sintética)', itemCategory: 'GPU', status: 'resolved', isActionable: false, resolvedAt: '2026-12-08T12:00:00.000Z', resolvedBusinessDate: '2026-12-08', resolutionReason: 'sold', itemOperationalStatus: 'sold', triggeredAgeDays: 50 }),
    buildAlert({ id: 'a-010', band: 'stalled', itemSku: 'RAM-0010', itemTitle: 'Memória DDR3 8 GB (sintética)', itemCategory: 'RAM', status: 'resolved', isActionable: false, resolvedAt: '2026-12-07T12:00:00.000Z', resolvedBusinessDate: '2026-12-07', resolutionReason: 'manual', resolutionNote: 'Peça enviada para conserto.', triggeredAgeDays: 34 }),
  ]
}

/** Muitos avisos para exercitar a paginação. */
export function buildManyAlerts(count: number): readonly StockAlertListItem[] {
  return Array.from({ length: count }, (_, index) => {
    const number = String(index + 1).padStart(3, '0')
    const band: AlertableAgingBand = index % 3 === 0 ? 'critical' : index % 3 === 1 ? 'stalled' : 'attention'
    return buildAlert({
      id: `m-${number}`,
      band,
      itemSku: `LOT-${number}`,
      itemTitle: `Lote sintético ${number}`,
      itemCategory: index % 2 === 0 ? 'GPU' : 'SSD',
      triggeredAt: new Date(Date.UTC(2026, 11, 1, 12, 0, 0) + index * 60_000).toISOString(),
    })
  })
}

export function buildFixtureReport(): StockAgingReport {
  const costPartial = coverage({ itemCount: 8, known: 5, declaredZero: 1, totalCents: 480000n })
  const salePartial = coverage({ itemCount: 8, known: 6, totalCents: 910000n })
  const costComplete = coverage({ itemCount: 3, known: 3, totalCents: 150000n })
  const saleComplete = coverage({ itemCount: 3, known: 3, totalCents: 260000n })
  const unavailable = coverage({ itemCount: 2, known: 0, totalCents: null })
  return {
    contractVersion: ALT01_CONTRACT_VERSION,
    companyId: FIXTURE_COMPANY_ID,
    timezone: FIXTURE_TIMEZONE,
    businessDate: FIXTURE_BUSINESS_DATE,
    evaluatedAt: FIXTURE_EVALUATED_AT,
    allPhysical: bucket(20, coverage({ itemCount: 20, known: 17, declaredZero: 2, totalCents: 2250000n }), coverage({ itemCount: 20, known: 18, totalCents: 3900000n }), { available: 16, reserved: 2, in_maintenance: 2 }),
    attentionOrOlder: bucket(11, coverage({ itemCount: 11, known: 8, declaredZero: 1, totalCents: 770000n }), coverage({ itemCount: 11, known: 9, totalCents: 1400000n })),
    stalledOrCritical: bucket(8, costPartial, salePartial, { available: 6, reserved: 1, in_maintenance: 1 }),
    criticalOnly: bucket(3, costComplete, saleComplete),
    suspendedByStatus: bucket(2, coverage({ itemCount: 2, known: 2, declaredZero: 2, totalCents: 0n }), coverage({ itemCount: 2, known: 2, totalCents: 120000n }), { reserved: 1, in_maintenance: 1 }),
    unavailableAge: {
      ...bucket(2, unavailable, coverage({ itemCount: 2, known: 1, totalCents: 40000n })),
      countsByReason: { no_entry_date: 1, invalid_entry_date: 1, future_entry_date: 0, exit_not_recorded: 0, invalid_exit_date: 0, future_exit_date: 0 },
    },
    byBand: (['healthy', 'attention', 'stalled', 'critical'] as AgingBand[]).map((band, index) => ({
      band,
      label: AGING_BAND_LABELS[band],
      ...bucket(index + 3, index === 3 ? costComplete : costPartial, index === 3 ? saleComplete : salePartial),
    })),
    byCategory: [
      {
        category: 'GPU',
        policy: { ...defaultPolicy('GPU'), policySource: 'category', matchedCategory: 'GPU', thresholds: { attentionMinDays: 10, stalledMinDays: 20, criticalMinDays: 40 } },
        ...bucket(6, costPartial, salePartial),
        countsByBand: { healthy: 1, attention: 1, stalled: 2, critical: 2 },
        ageUnavailableCount: 1,
        suspendedActionableCount: 1,
      },
      {
        category: 'SSD',
        policy: defaultPolicy('SSD'),
        ...bucket(3, costComplete, saleComplete),
        countsByBand: { healthy: 1, attention: 1, stalled: 0, critical: 1 },
        ageUnavailableCount: 0,
        suspendedActionableCount: 1,
      },
      ...['Fonte', 'RAM', 'Placa-mãe', 'Monitor', 'Gabinete'].map((category) => ({
        category,
        policy: defaultPolicy(category),
        ...bucket(1, costComplete, saleComplete),
        countsByBand: { healthy: 1, attention: 0, stalled: 0, critical: 0 },
        ageUnavailableCount: 0,
        suspendedActionableCount: 0,
      })),
    ],
  }
}

export function buildPolicy(overrides: Partial<CategoryAgingPolicyRecord> & { readonly category: string }): CategoryAgingPolicyRecord {
  return {
    id: `policy-${normalizeCategoryKey(overrides.category)}`,
    companyId: FIXTURE_COMPANY_ID,
    thresholds: { attentionMinDays: 10, stalledMinDays: 20, criticalMinDays: 40 },
    alertOnReserved: false,
    alertOnInMaintenance: false,
    version: 1,
    updatedAt: '2026-12-01T12:00:00.000Z',
    updatedByUserId: FIXTURE_USER_ID,
    ...overrides,
  }
}

/* ---------- Serviço em memória ---------- */

export type FixtureMethod = keyof StockAlertsService

export interface FixtureCall {
  readonly method: FixtureMethod
  readonly args: readonly unknown[]
}

export interface FixtureStockAlertsOptions {
  readonly alerts?: readonly StockAlertListItem[]
  readonly policies?: readonly CategoryAgingPolicyRecord[]
  readonly report?: StockAgingReport
  readonly businessDate?: string
}

export interface FixtureStockAlertsService extends StockAlertsService {
  readonly calls: FixtureCall[]
  callsOf(method: FixtureMethod): readonly FixtureCall[]
  /** Faz a próxima chamada do método devolver o resultado dado. */
  failNext(method: FixtureMethod, code: StockAlertServiceErrorCode, message?: string, extra?: { readonly currentVersion?: number }): void
  /** Segura a próxima chamada do método até `release()`. */
  holdNext(method: FixtureMethod): { readonly release: () => void }
  /** Simula outra pessoa alterando uma política (a versão sobe). */
  bumpPolicyElsewhere(category: string, patch: Partial<CategoryAgingPolicyRecord>): void
  readonly state: { alerts: StockAlertListItem[]; policies: CategoryAgingPolicyRecord[] }
}

function isActionableItem(item: StockAlertListItem): boolean {
  return (item.status === 'unread' || item.status === 'read') && item.suspensionReason === null
}

export function computeCounts(alerts: readonly StockAlertListItem[]): StockAlertListCounts {
  const byBand: Record<AlertableAgingBand, number> = { attention: 0, stalled: 0, critical: 0 }
  let actionable = 0
  let unread = 0
  for (const item of alerts) {
    if (isActionableItem(item)) {
      actionable += 1
      byBand[item.band] += 1
    }
    if (item.status === 'unread') unread += 1
  }
  return {
    actionableCount: actionable,
    unreadCount: unread,
    snoozedCount: alerts.filter((item) => item.status === 'snoozed').length,
    suspendedCount: alerts.filter((item) => item.status !== 'resolved' && item.suspensionReason !== null).length,
    resolvedCount: alerts.filter((item) => item.status === 'resolved').length,
    totalCount: alerts.length,
    actionableByBand: byBand,
  }
}

function matchesStatus(item: StockAlertListItem, status: StockAlertListQuery['status']): boolean {
  switch (status) {
    case 'actionable':
      return isActionableItem(item)
    case 'suspended':
      return item.status !== 'resolved' && item.suspensionReason !== null
    case 'all':
      return true
    default:
      return item.status === status
  }
}

export function createFixtureStockAlertsService(options: FixtureStockAlertsOptions = {}): FixtureStockAlertsService {
  const businessDate = options.businessDate ?? FIXTURE_BUSINESS_DATE
  const state = {
    alerts: [...(options.alerts ?? buildFixtureAlerts())],
    policies: [...(options.policies ?? [buildPolicy({ category: 'GPU' })])],
  }
  const baseReport = options.report ?? buildFixtureReport()
  const calls: FixtureCall[] = []
  const failures = new Map<FixtureMethod, { code: StockAlertServiceErrorCode; message: string; currentVersion?: number }>()
  const holds = new Map<FixtureMethod, Promise<void>>()
  let evaluationCount = 0

  async function enter(method: FixtureMethod, args: readonly unknown[]): Promise<Extract<StockAlertResult<never>, { ok: false }> | null> {
    calls.push({ method, args })
    const hold = holds.get(method)
    if (hold) {
      holds.delete(method)
      await hold
    }
    const failure = failures.get(method)
    if (failure) {
      failures.delete(method)
      return {
        ok: false,
        code: failure.code,
        message: failure.message,
        ...(failure.currentVersion !== undefined ? { currentVersion: failure.currentVersion } : {}),
      }
    }
    return null
  }

  function evaluation(trigger: EvaluateStockAlertsOnOpenResult['trigger'], created = 0): EvaluateStockAlertsOnOpenResult {
    evaluationCount += 1
    const counts = computeCounts(state.alerts)
    return {
      companyId: FIXTURE_COMPANY_ID,
      timezone: FIXTURE_TIMEZONE,
      businessDate,
      evaluatedAt: new Date(Date.parse(FIXTURE_EVALUATED_AT) + evaluationCount * 60_000).toISOString(),
      trigger,
      evaluationCount,
      createdCount: created,
      resolvedCount: 0,
      reopenedCount: 0,
      actionableCount: counts.actionableCount,
      unreadCount: counts.unreadCount,
      suspendedCount: counts.suspendedCount,
    }
  }

  function replaceAlert(id: string, patch: Partial<StockAlertListItem>): StockAlertListItem | null {
    const index = state.alerts.findIndex((item) => item.id === id)
    if (index < 0) return null
    const next = { ...state.alerts[index]!, ...patch, version: state.alerts[index]!.version + 1 }
    state.alerts[index] = next
    return next
  }

  const service: FixtureStockAlertsService = {
    calls,
    state,
    callsOf: (method) => calls.filter((call) => call.method === method),
    failNext(method, code, message = `Falha sintética em ${method}.`, extra) {
      failures.set(method, { code, message, ...(extra?.currentVersion !== undefined ? { currentVersion: extra.currentVersion } : {}) })
    },
    holdNext(method) {
      let release!: () => void
      holds.set(method, new Promise<void>((resolve) => { release = resolve }))
      return { release }
    },
    bumpPolicyElsewhere(category, patch) {
      const index = state.policies.findIndex((policy) => normalizeCategoryKey(policy.category) === normalizeCategoryKey(category))
      if (index < 0) return
      const current = state.policies[index]!
      state.policies[index] = { ...current, ...patch, version: current.version + 1, updatedAt: '2026-12-12T12:30:00.000Z' }
    },

    async evaluateOnAppOpen(input) {
      const failure = await enter('evaluateOnAppOpen', [input])
      if (failure) return failure
      return { ok: true, data: evaluation(input.trigger) }
    },

    async listAlerts(companyId, query) {
      const failure = await enter('listAlerts', [companyId, query])
      if (failure) return failure
      const categoryKey = query.category ? normalizeCategoryKey(query.category) : null
      const limit = query.limit ?? 25
      const filtered = state.alerts
        .filter((item) => matchesStatus(item, query.status))
        .filter((item) => query.band === 'all' || item.band === query.band)
        .filter((item) => categoryKey === null || normalizeCategoryKey(item.itemCategory) === categoryKey)
        .sort((a, b) => BAND_RANK[b.band] - BAND_RANK[a.band] || b.triggeredAt.localeCompare(a.triggeredAt) || a.id.localeCompare(b.id))
      const pageCount = Math.max(1, Math.ceil(filtered.length / limit))
      const start = (query.page - 1) * limit
      return {
        ok: true,
        data: {
          items: filtered.slice(start, start + limit),
          total: filtered.length,
          counts: computeCounts(state.alerts),
          businessDate,
          timezone: FIXTURE_TIMEZONE,
          page: query.page,
          limit,
          pageCount,
        },
      }
    },

    async getAgingReport(companyId, query) {
      const failure = await enter('getAgingReport', [companyId, query])
      if (failure) return failure
      const key = query?.category ? normalizeCategoryKey(query.category) : null
      if (key === null) return { ok: true, data: baseReport }
      return {
        ok: true,
        data: { ...baseReport, byCategory: baseReport.byCategory.filter((row) => normalizeCategoryKey(row.category) === key) },
      }
    },

    async listCategoryPolicies(companyId) {
      const failure = await enter('listCategoryPolicies', [companyId])
      if (failure) return failure
      return { ok: true, data: [...state.policies] }
    },

    async upsertCategoryPolicy(input) {
      const failure = await enter('upsertCategoryPolicy', [input])
      if (failure) return failure
      const key = normalizeCategoryKey(input.category)
      const index = state.policies.findIndex((policy) => normalizeCategoryKey(policy.category) === key)
      const current = index >= 0 ? state.policies[index]! : null
      if ((current?.version ?? null) !== (input.expectedVersion ?? null)) {
        return {
          ok: false,
          code: 'version_conflict',
          message: 'A política foi alterada em outra operação. Recarregue antes de salvar.',
          ...(current ? { currentVersion: current.version } : {}),
        }
      }
      const record: CategoryAgingPolicyRecord = {
        id: current?.id ?? `policy-${key}`,
        companyId: FIXTURE_COMPANY_ID,
        category: input.category.trim(),
        thresholds: input.thresholds,
        alertOnReserved: input.alertOnReserved,
        alertOnInMaintenance: input.alertOnInMaintenance,
        version: (current?.version ?? 0) + 1,
        updatedAt: '2026-12-12T13:30:00.000Z',
        updatedByUserId: FIXTURE_USER_ID,
      }
      if (index >= 0) state.policies[index] = record
      else state.policies.push(record)
      return { ok: true, data: { policy: record, evaluation: evaluation('policy_change', 1) } }
    },

    async deleteCategoryPolicy(input) {
      const failure = await enter('deleteCategoryPolicy', [input])
      if (failure) return failure
      const key = normalizeCategoryKey(input.category)
      const index = state.policies.findIndex((policy) => normalizeCategoryKey(policy.category) === key)
      if (index < 0) return { ok: false, code: 'not_found', message: 'Aviso ou política não encontrada nesta empresa.' }
      const current = state.policies[index]!
      if (current.version !== input.expectedVersion) {
        return { ok: false, code: 'version_conflict', message: 'A política foi alterada em outra operação. Recarregue antes de salvar.', currentVersion: current.version }
      }
      state.policies.splice(index, 1)
      return { ok: true, data: { deletedCategory: current.category, evaluation: evaluation('policy_change') } }
    },

    async markAlertRead(input) {
      const failure = await enter('markAlertRead', [input])
      if (failure) return failure
      const current = state.alerts.find((item) => item.id === input.alertId)
      if (!current) return { ok: false, code: 'not_found', message: 'Aviso ou política não encontrada nesta empresa.' }
      if (current.status === 'resolved') return { ok: false, code: 'already_resolved', message: 'Este aviso já foi resolvido e seu histórico não pode ser alterado.' }
      const next = replaceAlert(current.id, { status: current.status === 'unread' ? 'read' : current.status, readAt: '2026-12-12T13:05:00.000Z' })!
      return { ok: true, data: next }
    },

    async snoozeAlert(input) {
      const failure = await enter('snoozeAlert', [input])
      if (failure) return failure
      const current = state.alerts.find((item) => item.id === input.alertId)
      if (!current) return { ok: false, code: 'not_found', message: 'Aviso ou política não encontrada nesta empresa.' }
      if (current.status === 'resolved') return { ok: false, code: 'already_resolved', message: 'Este aviso já foi resolvido e seu histórico não pode ser alterado.' }
      const until = input.snoozedUntilBusinessDate
      if (until <= businessDate || until > addDaysToBusinessDate(businessDate, MAX_ALERT_SNOOZE_DAYS)) {
        return { ok: false, code: 'validation', message: 'Dados inválidos para a operação de alertas.' }
      }
      const next = replaceAlert(current.id, {
        status: 'snoozed',
        snoozedAt: '2026-12-12T13:06:00.000Z',
        snoozedUntilBusinessDate: until,
        snoozeCount: current.snoozeCount + 1,
        isActionable: false,
      })!
      return { ok: true, data: next }
    },

    async resolveAlert(input) {
      const failure = await enter('resolveAlert', [input])
      if (failure) return failure
      const current = state.alerts.find((item) => item.id === input.alertId)
      if (!current) return { ok: false, code: 'not_found', message: 'Aviso ou política não encontrada nesta empresa.' }
      if (current.status === 'resolved') return { ok: false, code: 'already_resolved', message: 'Este aviso já foi resolvido e seu histórico não pode ser alterado.' }
      const next = replaceAlert(current.id, {
        status: 'resolved',
        resolvedAt: '2026-12-12T13:07:00.000Z',
        resolvedBusinessDate: businessDate,
        resolutionReason: 'manual',
        resolutionNote: input.note ?? null,
        isActionable: false,
        suspensionReason: null,
      })!
      return { ok: true, data: next }
    },
  }
  return service
}
