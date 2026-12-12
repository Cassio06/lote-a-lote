import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { evaluateStockAgingAlerts } from '../../alerts'
import {
  buildBi04ExportDocument,
  serializeBi04ExportToCsv,
  serializeBi04ExportToJson,
  type Bi04DashboardInputs,
  type Bi04DashboardQuery,
  type Bi04DashboardReport,
  type Bi04ExportDocument,
  type Bi04ExportRow,
} from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { parseMoneyCents } from '../../domain/contracts'
import { formatPercent } from '../analytics/analyticsModel'
import {
  createFixtureDashboardReport,
  createFixtureDashboardService,
  failedSource,
  financeOverview,
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_USER_ID,
  MONTHLY_HISTORY_SCOPE,
  monthlySalesValues,
  openingState,
  reservationTotals,
  salesTotals,
} from './dashboardFixtures'
import type { DashboardFile } from './dashboardModel'
import { createDefaultDashboardQuery } from './dashboardModel'
import { DashboardSection } from './DashboardSection'

const DEFAULT_QUERY = createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE)

const report = (over: Partial<Bi04DashboardInputs> = {}, query: Bi04DashboardQuery = DEFAULT_QUERY) =>
  createFixtureDashboardReport(query, over)

function row(doc: Bi04ExportDocument, metricKey: string, dimensionKey?: string): Bi04ExportRow {
  const found = doc.rows.filter(
    (candidate) => candidate.metricKey === metricKey && (dimensionKey === undefined || candidate.dimensionKey === dimensionKey),
  )
  expect(found, `${metricKey} ${dimensionKey ?? ''}`).toHaveLength(1)
  return found[0]!
}

const raw = (doc: Bi04ExportDocument, metricKey: string, dimensionKey?: string) => row(doc, metricKey, dimensionKey).rawValue
const text = (value: bigint | number | null) => (value === null ? null : String(value))
const spaces = (value: string) => value.replace(/\u00A0/g, ' ')

/** Linha do CSV (separador `;`) em campos, desfazendo as aspas do RFC 4180. */
function parseCsv(content: string): string[][] {
  const lines: string[][] = [[]]
  let field = ''
  let quoted = false
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]!
    if (quoted) {
      if (char !== '"') field += char
      else if (content[index + 1] === '"') {
        field += '"'
        index += 1
      } else quoted = false
    } else if (char === '"') quoted = true
    else if (char === ';') {
      lines.at(-1)!.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && content[index + 1] === '\n') index += 1
      lines.at(-1)!.push(field)
      field = ''
      lines.push([])
    } else field += char
  }
  if (field !== '') lines.at(-1)!.push(field)
  return lines
}

describe('Exportação do Painel · equivalência com o relatório exibido', () => {
  it('não repete chaves, não altera o relatório e mantém as contagens da exportação', () => {
    for (const source of ['operational', 'legacy', 'reconciled'] as const) {
      const shown = report({}, { ...DEFAULT_QUERY, source })
      const before = structuredClone(shown)
      const doc = buildBi04ExportDocument(shown)
      const keys = doc.rows.map((entry) => `${entry.section}|${entry.metricKey}|${entry.dimensionKey}`)

      expect(new Set(keys).size).toBe(keys.length)
      expect(shown).toEqual(before)
      expect(doc.metadata.rowCount).toBe(doc.rows.length)
      expect(Object.values(doc.metadata.countsByValueState).reduce((sum, count) => sum + count, 0)).toBe(doc.rows.length)
      // Seções de ranking continuam só com posições de ranking.
      for (const entry of doc.rows.filter((candidate) => candidate.section.startsWith('ranking_'))) {
        expect(entry.metricKey).toMatch(/^bi0[23]_ranking_/)
      }
    }
  })

  it('confere resultado, caixa, compromissos, estoque, lotes e posição com o mesmo relatório', () => {
    const shown = report()
    const doc = buildBi04ExportDocument(shown)
    const { periodSummary, series } = shown.result

    for (const point of series) {
      const key = point.competenceKey
      const netRevenue = point.netRevenue
      const known = netRevenue.status === 'available' ? netRevenue.value : netRevenue.status === 'partial' ? netRevenue.knownValue : null
      expect(raw(doc, 'month_net_revenue', key)).toBe(text(known))
      expect(row(doc, 'month_net_revenue', key).temporalScope).toBe(key)
      expect(row(doc, 'month_recognized_cost', key).source).toBe(point.source)
      expect(raw(doc, 'month_sold_units', key)).toBe(point.coverageStatus === 'no_data' ? null : String(point.soldUnitCount))
      expect(raw(doc, 'month_closing_status', key)).toBe(point.closingStatus)
    }
    expect(raw(doc, 'period_complete_months')).toBe(String(periodSummary!.closedCompleteMonthCount))
    expect(raw(doc, 'period_partial_months')).toBe(String(periodSummary!.partialOrUnverifiedMonthCount))
    expect(
      doc.rows.filter((entry) => entry.metricKey === 'period_record_profit').map((entry) => entry.dimensionKey),
    ).toEqual(shown.result.recordSummary!.tiedMonths.map((month) => month.competenceKey))

    const flow = shown.finance.cashWindowFlow
    const window = `${flow.window.startDate}..${flow.window.endDate}`
    expect(raw(doc, 'cash_window_inflows', window)).toBe(text(flow.inflowsCents))
    expect(raw(doc, 'cash_window_outflows', window)).toBe(text(flow.outflowsCents))
    expect(raw(doc, 'cash_window_entry_count', window)).toBe(text(flow.entryCount))
    expect(row(doc, 'cash_window_inflows').temporalScope).toBe(window)

    const commitments = shown.finance.commitments
    for (const [metricKey, value] of [
      ['payables_open_count', commitments.payablesOpenCount],
      ['payables_overdue', commitments.payablesOverdueCents],
      ['payables_overdue_count', commitments.payablesOverdueCount],
      ['receivables_open_count', commitments.receivablesOpenCount],
      ['receivables_overdue_count', commitments.receivablesOverdueCount],
      ['sale_charges_pending_count', commitments.saleChargesPendingCount],
      ['open_reservation_count', commitments.openReservationCount],
      ['expired_pending_reservation_count', commitments.expiredPendingReservationCount],
      ['reservation_agreed_remaining_forecast', commitments.reservationAgreedRemainingForecastCents],
    ] as const) {
      expect(raw(doc, metricKey), metricKey).toBe(text(value))
      expect(row(doc, metricKey).temporalScope).toBe(commitments.positionDate)
    }
    expect(row(doc, 'reservation_agreed_remaining_forecast').label).toContain('não é recebível nem caixa')

    const stock = shown.stockAndAlerts
    expect(raw(doc, 'stock_physical_units')).toBe(text(stock.physicalUnitCount))
    expect(raw(doc, 'stock_available_units')).toBe(text(stock.availableUnitCount))
    expect(raw(doc, 'stock_bucket_units', 'critical_only')).toBe(text(stock.stalledCapital!.criticalOnly.itemCount))
    expect(raw(doc, 'stock_bucket_cost_capital', 'suspended')).toBe(
      text(stock.stalledCapital!.suspendedByStatus.costCapital.completeTotalCents),
    )
    expect(raw(doc, 'alerts_actionable')).toBe(text(stock.alerts!.actionableCount))
    expect(raw(doc, 'alerts_actionable_critical')).toBe(text(stock.alerts!.actionableByBand.critical))
    expect(raw(doc, 'alerts_suspended')).toBe(text(stock.alerts!.suspendedCount))

    const { bi02, bi03 } = shown.rankings
    expect(raw(doc, 'bi02_turnover_highlight_median_days')).toBe(
      String((bi02.turnoverHighlight!.medianDays as { value: number }).value),
    )
    expect(raw(doc, 'bi03_closed_lots')).toBe(String(bi03.closedCount))
    expect(raw(doc, 'bi03_in_progress_lots')).toBe(String(bi03.inProgressCount))
    for (const lot of bi03.inProgressHighlights) {
      expect(raw(doc, 'bi03_lot_principal_paid', lot.acquisitionId)).toBe(String(lot.principalPaidCents))
      const recovery = lot.recoveryOverPrincipalPaidPercent
      if (recovery.status === 'available') {
        expect(raw(doc, 'bi03_lot_recovery_over_paid_percent', lot.acquisitionId)).toBe(recovery.value.toFixed(2))
      }
      expect(row(doc, 'bi03_lot_progress_over_contracted_percent', lot.acquisitionId).temporalScope).toBe(bi03.businessDate)
    }

    const position = shown.businessPosition
    const stockAtCost = position.components.stockAtCost
    expect(raw(doc, 'position_stock_at_cost')).toBe(stockAtCost.status === 'available' ? String(stockAtCost.value) : null)
    expect(raw(doc, 'position_known_assets_subtotal')).toBe(text(position.knownGrossAssetsSubtotalCents))
    expect(raw(doc, 'position_known_liabilities_subtotal')).toBe(text(position.knownLiabilitiesSubtotalCents))
    expect(row(doc, 'position_cash').valueState).toBe('partial')
    expect(row(doc, 'position_known_assets_subtotal').valueState).toBe('partial')
  })

  it('exporta pela tela sem nova consulta, com os mesmos valores que ela mostra', async () => {
    const service = createFixtureDashboardService()
    const onDownload = vi.fn<(file: DashboardFile) => void>()
    render(
      <DashboardSection
        userId={FIXTURE_USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        companyName="Loja Sintética"
        timezone="America/Sao_Paulo"
        service={service}
        initialView={{ scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query: DEFAULT_QUERY }}
        onDownload={onDownload}
        onNavigate={vi.fn()}
        onSessionExpired={vi.fn()}
      />,
    )
    await screen.findByRole('heading', { name: 'Para hoje' })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Exportar JSON' }))

    expect(service.calls).toHaveLength(1)
    const exported = JSON.parse(onDownload.mock.calls[0]![0].content) as Bi04ExportDocument
    const expected = buildBi04ExportDocument(createFixtureDashboardReport(service.calls[0]!.query))
    expect(exported.rows).toEqual(expected.rows)

    const card = (name: string) => screen.getByRole('heading', { name }).closest('section') as HTMLElement
    const shows = (name: string, metricKey: string, dimensionKey?: string) => {
      const value = spaces(row(exported, metricKey, dimensionKey).formattedValue)
      expect(spaces(card(name).textContent!), `${metricKey} em ${name}`).toContain(value)
    }
    for (const metricKey of ['cash_window_inflows', 'cash_window_outflows', 'sale_charges_open', 'reservation_agreed_remaining_forecast']) {
      shows('Caixa e compromissos', metricKey)
    }
    shows('Estoque e capital parado', 'stock_bucket_cost_capital', 'suspended')
    shows('Posição empresarial', 'position_known_liabilities_subtotal')
    // A tela arredonda percentuais; o arquivo leva duas casas do mesmo número.
    const lot = expected.rows.find((entry) => entry.metricKey === 'bi03_lot_recovery_over_paid_percent')!
    const lots = within(card('Desempenho das aquisições'))
    expect(lots.getAllByText(formatPercent(Number(lot.rawValue))).length).toBeGreaterThan(0)
  })
})

describe('Exportação do Painel · zero, parcial e indisponível', () => {
  it('distingue zero confirmado em caixa, contas, reservas e alertas', () => {
    const base = financeOverview()
    const doc = buildBi04ExportDocument(
      report({
        finance: {
          status: 'loaded',
          data: financeOverview({
            cashFiltered: {
              ...base.cashFiltered,
              entryCount: 0,
              totalInflowsCents: 0n,
              totalOutflowsCents: 0n,
              netRegisteredMovementsCents: 0n,
            },
          }),
        },
        salesTotals: { status: 'loaded', data: salesTotals({ pendingChargeCount: 0, chargeRemainingTotalCents: 0n }) },
        reservationTotals: {
          status: 'loaded',
          data: reservationTotals({ openCount: 0, expiredPendingCount: 0, openRemainingTotalCents: 0n, openNetReceivedTotalCents: 0n }),
        },
      }),
    )

    for (const metricKey of [
      'cash_window_inflows',
      'cash_window_outflows',
      'cash_window_entry_count',
      'sale_charges_pending_count',
      'open_reservation_count',
      'reservation_agreed_remaining_forecast',
      'alerts_snoozed',
    ]) {
      expect(row(doc, metricKey), metricKey).toMatchObject({ valueState: 'confirmed_zero', rawValue: '0' })
    }
  })

  it('não transforma fonte sem resposta em zero', () => {
    const doc = buildBi04ExportDocument(
      report({
        finance: failedSource(),
        salesTotals: failedSource(),
        reservationTotals: failedSource(),
        inventoryTotals: failedSource(),
        alertsReport: failedSource(),
        alertsCounts: failedSource(),
        bi03: failedSource(),
      }),
    )
    const metricKeys = [
      'cash_window_inflows',
      'cash_window_outflows',
      'cash_window_entry_count',
      'payables_overdue',
      'receivables_open_count',
      'sale_charges_open',
      'open_reservation_count',
      'reservation_agreed_remaining_forecast',
      'stock_physical_units',
      'alerts_actionable',
      'bi03_closed_lots',
    ]
    for (const metricKey of metricKeys) {
      expect(row(doc, metricKey), metricKey).toMatchObject({ valueState: 'unavailable', rawValue: null })
      expect(row(doc, metricKey).reasonCode, metricKey).not.toBeNull()
    }
  })

  it('marca como parcial o que a tela mostra como parcial', () => {
    const shown = report()
    const incomplete: Bi04DashboardReport = {
      ...shown,
      rankings: {
        ...shown.rankings,
        bi03: { ...shown.rankings.bi03, isComparable: false, datasetCompleteness: 'partial' },
      },
    }
    const doc = buildBi04ExportDocument(incomplete)

    expect(row(doc, 'month_net_revenue', '2026-07')).toMatchObject({ valueState: 'partial', reasonCode: 'partial_period_coverage' })
    expect(row(doc, 'month_margin_percent', '2026-07').valueState).toBe('unavailable')
    expect(row(doc, 'bi03_closed_lots')).toMatchObject({ valueState: 'partial', reasonCode: 'dataset_completeness_unproven' })
    const lot = incomplete.rankings.bi03.inProgressHighlights[0]!
    expect(row(doc, 'bi03_lot_principal_paid', lot.acquisitionId)).toMatchObject({
      valueState: 'partial',
      coverageStatus: 'partial',
      rawValue: String(lot.principalPaidCents),
    })
  })

  it('leva a faixa de capital parado com custo incompleto como subtotal parcial', () => {
    const candidate = (id: string, cost: number | null) => ({
      companyId: FIXTURE_COMPANY_ID,
      itemId: id,
      sku: id.toUpperCase(),
      title: id,
      category: 'GPU',
      condition: 'used' as const,
      operationalStatus: 'available' as const,
      cycleNumber: 1,
      cycleEntryDate: '2026-01-10',
      currencyCode: 'BRL' as const,
      costState: cost === null ? ('pending' as const) : ('declared' as const),
      totalCostCents: cost === null ? null : parseMoneyCents(cost),
      listedPriceCents: parseMoneyCents(100_000),
    })
    const { report: alerts } = evaluateStockAgingAlerts({
      companyId: FIXTURE_COMPANY_ID,
      timezone: 'America/Sao_Paulo',
      now: new Date('2026-07-12T15:00:00Z'),
      businessDateOverride: FIXTURE_BUSINESS_DATE,
      candidates: [candidate('com-custo', 50_000), candidate('sem-custo', null)],
      existingAlerts: [],
    })
    const doc = buildBi04ExportDocument(report({ alertsReport: { status: 'loaded', data: alerts } }))

    expect(row(doc, 'stock_bucket_cost_capital', 'critical_only')).toMatchObject({
      valueState: 'partial',
      rawValue: '50000',
      sampleEligible: 1,
      sampleExcluded: 1,
    })
    expect(raw(doc, 'stock_bucket_units', 'critical_only')).toBe('2')
  })

  it('no histórico legado não inventa caixa, encargos nem lotes', () => {
    const doc = buildBi04ExportDocument(report({}, { ...DEFAULT_QUERY, source: 'legacy' }))

    expect(row(doc, 'cash_window_inflows')).toMatchObject({
      valueState: 'unavailable',
      reasonLabel: 'Histórico legado não gera movimentações de caixa',
    })
    expect(row(doc, 'sale_charges_open')).toMatchObject({ valueState: 'unavailable', reasonCode: 'not_applicable_for_source' })
    expect(row(doc, 'bi03_in_progress_lots').valueState).toBe('unavailable')
    expect(doc.rows.some((entry) => entry.metricKey.startsWith('bi03_lot_'))).toBe(false)
  })
})

describe('Exportação do Painel · consolidado, fotografias e texto seguro', () => {
  it('leva a apuração pré-corte por mês ao JSON e ao CSV sem mudar os totais', () => {
    const query = { ...DEFAULT_QUERY, source: 'reconciled' as const, startMonth: '2026-01', endMonth: '2026-03' } as const
    const opening = { openingState: { status: 'loaded' as const, data: openingState() } }
    const before = buildBi04ExportDocument(report(opening, query))
    const doc = buildBi04ExportDocument(report({
      ...opening,
      monthlySalesValues: monthlySalesValues({
        ...MONTHLY_HISTORY_SCOPE,
        status: 'ready',
        months: [
          {
            competenceKey: '2026-01',
            status: 'candidate',
            netRevenueCents: '9007199254740993',
            recognizedCostCents: '9007199254744993',
            salesProfitCents: '-4000',
          },
          { competenceKey: '2026-02', status: 'no_data' },
          { competenceKey: '2026-03', status: 'blocked', reason: 'linked_values_pending' },
        ],
      }),
    }, query))
    const prefix = 'reconciled_monthly_sales_'
    const exported = doc.rows.filter((entry) => entry.metricKey.startsWith(prefix))

    expect(doc.rows.filter((entry) => !entry.metricKey.startsWith(prefix))).toEqual(before.rows)
    expect(exported.filter((entry) => entry.valueKind === 'money_cents').map((entry) => [entry.dimensionKey, entry.rawValue]))
      .toEqual([['2026-01', '9007199254740993'], ['2026-01', '9007199254744993'], ['2026-01', '-4000']])
    expect(row(doc, `${prefix}month_status`, '2026-02')).toMatchObject({
      valueState: 'unavailable', rawValue: null, reasonCode: 'no_data', formattedValue: 'Sem vendas no mês',
    })
    expect(row(doc, `${prefix}month_status`, '2026-03')).toMatchObject({
      valueState: 'unavailable', rawValue: null, reasonCode: 'linked_values_pending',
      reasonLabel: 'Vínculo entre as fontes sem equivalência comprovada',
    })
    expect(row(doc, `${prefix}scope`).formattedValue).toContain('Não inclui despesas, patrimônio nem caixa')
    const json = JSON.parse(serializeBi04ExportToJson(doc)) as Bi04ExportDocument
    expect(json.rows.filter((entry) => entry.metricKey.startsWith(prefix))).toEqual(exported)
    const lines = parseCsv(serializeBi04ExportToCsv(doc).content)
    const header = lines.find((line) => line.includes('metric_key'))!
    for (const entry of exported.filter((item) => item.valueKind === 'money_cents')) {
      const csvRow = lines.find((line) => line[header.indexOf('metric_key')] === entry.metricKey)!
      expect(csvRow[header.indexOf('raw_value')]).toBe(entry.rawValue)
    }
  })

  it('inclui o escopo e o motivo, sem dinheiro, quando a prova mensal não está verificada', () => {
    const shown = report({
      openingState: { status: 'loaded', data: openingState() },
      monthlySalesValues: monthlySalesValues({ companyId: FIXTURE_COMPANY_ID, status: 'proof_unverified' }),
    }, { ...DEFAULT_QUERY, source: 'reconciled' })
    const exported = buildBi04ExportDocument(shown).rows.filter((entry) => entry.metricKey.startsWith('reconciled_monthly_sales_'))
    expect(exported).toEqual([
      expect.objectContaining({
        metricKey: 'reconciled_monthly_sales_window_status', valueState: 'unavailable',
        rawValue: null, reasonCode: 'proof_unverified',
        formattedValue: 'A prova da base mensal não está verificada',
      }),
      expect.objectContaining({ metricKey: 'reconciled_monthly_sales_scope', rawValue: 'pre_cutoff_sales_only' }),
    ])
    for (const source of ['operational', 'legacy'] as const) {
      expect(buildBi04ExportDocument({ ...shown, source }).rows.some(
        (entry) => entry.metricKey.startsWith('reconciled_monthly_sales_'),
      )).toBe(false)
    }
  })

  it('distingue a falha de leitura de um lucro apurado exatamente em zero', () => {
    const opening = { openingState: { status: 'loaded' as const, data: openingState() } }
    const query = { ...DEFAULT_QUERY, source: 'reconciled' as const }
    const available = report({
      ...opening,
      monthlySalesValues: monthlySalesValues({
        ...MONTHLY_HISTORY_SCOPE,
        status: 'ready',
        months: [{ competenceKey: '2026-01', status: 'candidate', netRevenueCents: '500', recognizedCostCents: '500', salesProfitCents: '0' }],
      }),
    }, query)
    expect(row(buildBi04ExportDocument(available), 'reconciled_monthly_sales_profit', '2026-01')).toMatchObject({
      rawValue: '0', valueState: 'available', formattedValue: formatBrlCents(0n),
    })

    const unavailable = report({
      ...opening,
      monthlySalesValues: { fromMonth: '2026-01', toMonth: '2026-03', evidence: failedSource() },
    }, query)
    const doc = buildBi04ExportDocument(unavailable)
    expect(row(doc, 'reconciled_monthly_sales_window_status')).toMatchObject({
      rawValue: null, valueState: 'unavailable', reasonCode: 'read_failed', reasonLabel: 'Falha ao consultar a fonte',
    })
    expect(doc.rows.some((entry) => entry.metricKey === 'reconciled_monthly_sales_profit')).toBe(false)
  })

  it('leva o consolidado exibido, com as lacunas, apenas quando ele é a fonte', () => {
    const shown = report({ openingState: { status: 'loaded', data: openingState() } }, { ...DEFAULT_QUERY, source: 'reconciled' })
    const doc = buildBi04ExportDocument(shown)
    const { reconciled } = shown

    expect(raw(doc, 'reconciled_calculable_months')).toBe(String(reconciled.calculableMonthCount))
    expect(raw(doc, 'reconciled_excluded_months')).toBe(String(reconciled.excludedMonthCount))
    expect(raw(doc, 'reconciled_intersection_status')).toBe(reconciled.intersectionStatus)
    expect(doc.rows.filter((entry) => entry.metricKey === 'reconciled_blocking_gap').map((entry) => entry.formattedValue)).toEqual(
      reconciled.blockingGaps.map((gap) => gap.message),
    )
    const totals = reconciled.periodTotals
    const revenue = totals?.netRevenue
    expect(raw(doc, 'reconciled_period_net_revenue')).toBe(
      revenue?.status === 'available' ? String(revenue.value) : revenue?.status === 'partial' ? String(revenue.knownValue) : null,
    )

    const operational = buildBi04ExportDocument(report({ openingState: { status: 'loaded', data: openingState() } }))
    expect(operational.rows.some((entry) => entry.section === 'reconciled_status')).toBe(false)
    expect(raw(operational, 'opening_receivable_snapshot')).toBe('0')
    expect(row(operational, 'opening_receivable_snapshot')).toMatchObject({
      valueState: 'confirmed_zero',
      temporalScope: '2026-04-15',
    })
  })

  const snapshots = (basis: string): Partial<Bi04DashboardInputs> => ({
    historicalEquitySnapshots: {
      status: 'loaded',
      data: [
        {
          snapshotId: 'foto-1',
          snapshotDate: '2025-12-31',
          basis,
          scope: 'mixed_business_and_personal',
          isProjection: false,
          items: [
            { categoryLabel: 'Estoque', kind: 'business', amountCents: parseMoneyCents(900_000) },
            { categoryLabel: 'Carro particular', kind: 'personal', amountCents: parseMoneyCents(4_000_000) },
          ],
        },
      ],
    },
  })

  it('mantém a fotografia na própria data e nunca leva bens pessoais', () => {
    const shown = report(snapshots('Conferência'))
    const doc = buildBi04ExportDocument(shown)
    const snapshot = row(doc, 'historical_snapshot_business_subtotal', 'foto-1')

    expect(snapshot).toMatchObject({ temporalScope: '2025-12-31', rawValue: '900000' })
    expect(snapshot.label).toContain('separada da posição atual')
    expect(snapshot.formattedValue).toBe(formatBrlCents(900_000n))
    expect(serializeBi04ExportToJson(doc)).not.toMatch(/Carro particular|4000000/)
  })

  it('escapa o texto livre no CSV sem mexer nos centavos e preserva o JSON', () => {
    const shown = report(snapshots('Planilha; "final"\nrevisada'))
    const [first, ...others] = shown.rankings.bi03.inProgressHighlights
    const hostile: Bi04DashboardReport = {
      ...shown,
      rankings: {
        ...shown.rankings,
        bi03: {
          ...shown.rankings.bi03,
          inProgressHighlights: [{ ...first!, title: '=HYPERLINK("x";"y")' }, ...others],
        },
      },
    }
    const doc = buildBi04ExportDocument(hostile)
    const lines = parseCsv(serializeBi04ExportToCsv(doc).content)
    const header = lines.find((line) => line.includes('metric_key') || line.includes('metricKey'))!
    const column = (name: string, alternative: string) => Math.max(header.indexOf(name), header.indexOf(alternative))
    const metricAt = column('metric_key', 'metricKey')
    const labelAt = column('label', 'label')
    const rawAt = column('raw_value', 'rawValue')
    const dimensionAt = column('dimension_key', 'dimensionKey')
    const find = (metricKey: string, dimensionKey: string) =>
      lines.find((line) => line[metricAt] === metricKey && line[dimensionAt] === dimensionKey)!

    const lot = find('bi03_lot_principal_paid', first!.acquisitionId)
    expect(lot[labelAt]).toBe('\'=HYPERLINK("x";"y"): principal pago')
    expect(lot[rawAt]).toBe(String(first!.principalPaidCents))
    expect(find('historical_snapshot_business_subtotal', 'foto-1')[labelAt]).toContain('Planilha; "final"\nrevisada')
    expect(find('month_realized_profit', '2026-05')[rawAt]).toBe('-47000')

    const json = JSON.parse(serializeBi04ExportToJson(doc)) as Bi04ExportDocument
    expect(row(json, 'bi03_lot_principal_paid', first!.acquisitionId).label).toContain('=HYPERLINK("x";"y")')
    expect(json.rows).toEqual(doc.rows)
  })
})
