import { useToast } from '../ui/Toast'
import { InfoHint } from '../ui/InfoHint'
/**
 * Tela de Inteligência (BI-01): série mensal por competência, evidências por mês, conferência e
 * fechamento mensal auditável (política v1), resultado após despesas gerais separado do lucro por
 * competência, recorde com empate, caixa efetivo com janela e escopo, e origem por aquisição.
 *
 * Consome somente `AnalyticsService` / `PeriodClosingService` (contratos `bi-01-contract.v1` e
 * `bi-01-closing.v1`). A tela não calcula resultado financeiro: apresenta o que o contrato
 * devolveu, com cada estado (ausência, parcial, zero confirmado, prejuízo, fechamento pendente,
 * fechamento invalidado, histórico só com mês, caixa omitido) distinguível.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  ANALYTICS_DATA_SOURCE_LABELS,
  createDefaultMonthlyAnalyticsQuery,
  enumerateCompetenceMonths,
  formatCompetenceMonthKey,
  parseCompetenceMonthKey,
  type AnalyticsService,
  type CompetenceMonthKey,
  type MonthlyAnalyticsQuery,
  type MonthlyAnalyticsResponse,
} from '../../analytics'
import { ITEM_CONDITION_LABELS } from '../../domain/acquisitions'
import { SALE_CHANNEL_LABELS } from '../../domain/sales'
import { ReadError } from '../exchanges/exchangeUi'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { CheckCircleIcon, RefreshIcon } from '../Icons'
import { PageHeader } from '../layout/PageHeader'
import { AnalyticsControls, type SelectOption, type WindowPreset } from './AnalyticsControls'
import { CashPanel } from './CashPanel'
import { ChartLegend, MonthlyChart, type ChartCashMode } from './MonthlyChart'
import { MonthEvidencePanel } from './MonthEvidencePanel'
import type { OpenClosingChecklistTarget } from './MonthClosingChecklist'
import { MonthLedger } from './MonthLedger'
import { OriginPanel } from './OriginPanel'
import { PendingPeriodClosingPanel } from './PendingPeriodClosingPanel'
import { ReconciledPanel } from './ReconciledPanel'
import { RecordPanel } from './RecordPanel'
import {
  buildLegacyRows,
  buildOperationalRows,
  describeWindow,
  type MonthRow,
} from './analyticsModel'
import { Card, EmptyNote, Notice } from './analyticsUi'
import { SMALL_TEXT } from './analyticsStyles'
import { summarizeRecentMonths, type RecentMonthsSummary } from './simulator/recentMonths'
import {
  IDLE_PENDING_PERIOD_CLOSING_SNAPSHOT,
  clearPendingPeriodClosingMarkersOutsideScope,
  getPendingPeriodClosingController,
  hasPeriodClosingWriteSupport,
  type PendingPeriodClosingController,
  type PendingPeriodClosingSnapshot,
  type PeriodClosingResolution,
} from './pendingPeriodClosingController'

export interface AnalyticsSectionProps {
  readonly companyId: string
  /** Identificador do usuário autenticado para escopo do marcador opaco de fechamento. */
  readonly userId?: string
  readonly service: AnalyticsService | null
  /** Data de negócio da empresa (`YYYY-MM-DD`); define o mês final da janela padrão. */
  readonly businessDate: string
  readonly initialQuery?: MonthlyAnalyticsQuery
  /** Mês que estava selecionado quando a tela foi deixada (retorno de um atalho). */
  readonly initialSelectedMonth?: CompetenceMonthKey | null
  /** Informa a consulta e o mês selecionados a cada mudança, para o chamador restaurá-los na volta. */
  readonly onViewChange?: (view: AnalyticsViewState) => void
  /** Mês mais antigo oferecido nas listas de janela. Padrão: 72 meses antes do mês da data de negócio. */
  readonly earliestMonth?: CompetenceMonthKey
  /** Categorias oferecidas no filtro, além das que a própria consulta já revelou. */
  readonly categoryOptions?: readonly string[]
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenChecklistTarget?: OpenClosingChecklistTarget
  readonly onGenerateAccountantPackage?: (month: CompetenceMonthKey) => void
  /** Média dos últimos meses completos da consulta carregada (sem filtros), para o simulador. */
  readonly onRecentMonthsChange?: (summary: RecentMonthsSummary | null) => void
}

export interface AnalyticsViewState {
  readonly query: MonthlyAnalyticsQuery
  readonly selectedMonth: CompetenceMonthKey | null
}

const FALLBACK_SESSION_USER_SCOPE = '__session__'

export function AnalyticsSection({ service, ...props }: AnalyticsSectionProps) {
  if (!service) {
    return (
      <p role="alert" className="hm-surface mx-auto rounded-2xl p-6 text-sm">
        O serviço de inteligência não está disponível neste ambiente.
      </p>
    )
  }
  const effectiveUserId = props.userId?.trim() || FALLBACK_SESSION_USER_SCOPE
  // A troca de usuário ou empresa descarta consulta, seleção, filtros e conferência aberta.
  return (
    <AnalyticsWorkspace
      key={`${effectiveUserId}:${props.companyId}`}
      service={service}
      effectiveUserId={effectiveUserId}
      {...props}
    />
  )
}

interface Load {
  readonly requestKey: string
  readonly report: MonthlyAnalyticsResponse | null
  readonly error: string | null
}

interface Catalog {
  readonly acquisitions: ReadonlyMap<string, string>
  readonly categories: ReadonlySet<string>
}

function shiftMonth(key: CompetenceMonthKey, delta: number): CompetenceMonthKey {
  const { competenceYear, competenceMonth } = parseCompetenceMonthKey(key)
  const index = competenceYear * 12 + (competenceMonth - 1) + delta
  return formatCompetenceMonthKey(Math.floor(index / 12), (index % 12) + 1)
}

function subscribeNoop(): () => void {
  return () => undefined
}

function getIdleSnapshot(): PendingPeriodClosingSnapshot {
  return IDLE_PENDING_PERIOD_CLOSING_SNAPSHOT
}

function AnalyticsWorkspace({
  companyId,
  effectiveUserId,
  service,
  businessDate,
  initialQuery,
  initialSelectedMonth = null,
  onViewChange,
  earliestMonth,
  categoryOptions = [],
  onSessionExpired,
  onPendingMarkerChanged,
  onOpenSale,
  onOpenInventoryItem,
  onOpenAcquisition,
  onOpenChecklistTarget,
  onGenerateAccountantPackage,
  onRecentMonthsChange,
}: AnalyticsSectionProps & {
  readonly service: AnalyticsService
  readonly effectiveUserId: string
}) {
  const { show } = useToast()
  const [query, setQuery] = useState<MonthlyAnalyticsQuery>(
    () => initialQuery ?? createDefaultMonthlyAnalyticsQuery(businessDate),
  )
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<Load | null>(null)
  const [pickedKey, setPickedKey] = useState<CompetenceMonthKey | null>(initialSelectedMonth)
  const [catalog, setCatalog] = useState<Catalog>({ acquisitions: new Map(), categories: new Set() })
  const evidenceHeadingRef = useRef<HTMLHeadingElement>(null)

  const closingService = useMemo(
    () => (hasPeriodClosingWriteSupport(service) ? service : null),
    [service],
  )
  const pendingController: PendingPeriodClosingController | null = useMemo(
    () =>
      closingService
        ? getPendingPeriodClosingController(closingService, effectiveUserId, companyId)
        : null,
    [closingService, companyId, effectiveUserId],
  )

  const pendingSnapshot = useSyncExternalStore(
    pendingController ? pendingController.subscribe : subscribeNoop,
    pendingController ? pendingController.getSnapshot : getIdleSnapshot,
    pendingController ? pendingController.getSnapshot : getIdleSnapshot,
  )

  useEffect(() => {
    clearPendingPeriodClosingMarkersOutsideScope(effectiveUserId, companyId)
    pendingController?.sync()
  }, [companyId, effectiveUserId, pendingController])

  useEffect(() => {
    if (!pendingController) return
    pendingController.setHandlers({ onSessionExpired, onPendingMarkerChanged, onSaved: (message) => show(message, 'success') })
  }, [onPendingMarkerChanged, onSessionExpired, pendingController, show])

  const requestKey = `${companyId}|${JSON.stringify(query)}|${reloadToken}|${pendingSnapshot.refreshNeeded}`

  useEffect(() => {
    let active = true
    void (async () => {
      const response = await service.queryMonthlyMetrics(companyId, query)
      if (!active) return
      if (!response.ok && response.code === 'session_expired') {
        onSessionExpired()
        return
      }
      if (response.ok && response.data.source === 'operational') {
        const report = response.data
        setCatalog((previous) => {
          const acquisitions = new Map(previous.acquisitions)
          const categories = new Set(previous.categories)
          for (const rollup of report.acquisitionRollups) {
            if (rollup.originAcquisitionId) {
              acquisitions.set(
                rollup.originAcquisitionId,
                rollup.originAcquisitionTitle ?? rollup.originAcquisitionId,
              )
            }
          }
          for (const unit of report.unitOrigins) categories.add(unit.category)
          return { acquisitions, categories }
        })
      }
      setLoad((previous) => ({
        requestKey,
        report: response.ok ? response.data : (previous?.report ?? null),
        error: response.ok ? null : response.message,
      }))
    })()
    return () => {
      active = false
    }
  }, [companyId, onSessionExpired, query, requestKey, service])

  useEffect(() => {
    onViewChange?.({ query, selectedMonth: pickedKey })
  }, [onViewChange, pickedKey, query])

  const retry = useCallback(() => setReloadToken((previous) => previous + 1), [])

  const businessMonth = useMemo(
    () => formatCompetenceMonthKey(...monthParts(businessDate)),
    [businessDate],
  )
  const monthOptions = useMemo(() => {
    const first = earliestMonth ?? shiftMonth(businessMonth, -71)
    try {
      return enumerateCompetenceMonths(first, businessMonth).map((month) => month.competenceKey)
    } catch {
      return [businessMonth]
    }
  }, [businessMonth, earliestMonth])
  const presets = useMemo<
    Record<WindowPreset, { startMonth: CompetenceMonthKey; endMonth: CompetenceMonthKey }>
  >(() => {
    const { competenceYear } = parseCompetenceMonthKey(businessMonth)
    return {
      last6: { startMonth: shiftMonth(businessMonth, -5), endMonth: businessMonth },
      last12: { startMonth: shiftMonth(businessMonth, -11), endMonth: businessMonth },
      thisYear: { startMonth: formatCompetenceMonthKey(competenceYear, 1), endMonth: businessMonth },
      previousYear: {
        startMonth: formatCompetenceMonthKey(competenceYear - 1, 1),
        endMonth: formatCompetenceMonthKey(competenceYear - 1, 12),
      },
    }
  }, [businessMonth])

  const acquisitionOptions = useMemo<readonly SelectOption[]>(
    () =>
      Array.from(catalog.acquisitions, ([value, label]) => ({ value, label })).sort((a, b) =>
        a.label.localeCompare(b.label, 'pt-BR'),
      ),
    [catalog.acquisitions],
  )
  const allCategories = useMemo(
    () => Array.from(new Set([...categoryOptions, ...catalog.categories])),
    [categoryOptions, catalog.categories],
  )

  const report = load?.report ?? null
  const loading = load === null || load.requestKey !== requestKey
  const error = loading ? null : load.error

  const rows = useMemo<readonly MonthRow[]>(() => {
    if (!report) return []
    if (report.source === 'operational') return buildOperationalRows(report)
    if (report.source === 'legacy') return buildLegacyRows(report)
    return []
  }, [report])

  const recentSummary = useMemo(() => {
    if (!report) return null
    const { acquisitionId, category, condition, salesChannel } = report.query
    const filtered = Boolean(acquisitionId) || Boolean(category) || (condition ?? 'all') !== 'all' || (salesChannel ?? 'all') !== 'all'
    return filtered ? null : summarizeRecentMonths(rows, businessMonth)
  }, [businessMonth, report, rows])

  useEffect(() => {
    onRecentMonthsChange?.(recentSummary)
  }, [onRecentMonthsChange, recentSummary])

  const defaultKey = useMemo(() => {
    const withData = [...rows].reverse().find((row) => row.coverageStatus !== 'no_data')
    return (withData ?? rows[rows.length - 1])?.key ?? null
  }, [rows])
  const selectedKey = pickedKey && rows.some((row) => row.key === pickedKey) ? pickedKey : defaultKey
  const selectedRow = rows.find((row) => row.key === selectedKey) ?? null

  const applyQuery = useCallback((next: MonthlyAnalyticsQuery) => {
    setQuery(next)
    setPickedKey(null)
  }, [])

  function selectMonth(key: CompetenceMonthKey, focusEvidence: boolean) {
    setPickedKey(key)
    if (focusEvidence) {
      // O painel já existe; espera a seleção renderizar e leva o foco ao título dele.
      window.requestAnimationFrame(() => evidenceHeadingRef.current?.focus())
    }
  }

  const refreshing = loading && report !== null
  const operational = report?.source === 'operational' ? report : null
  const legacy = report?.source === 'legacy' ? report : null
  const cashMode: ChartCashMode = operational
    ? operational.cashSeries.status === 'available'
      ? 'available'
      : 'omitted'
    : 'not_applicable'
  const recordSummary = operational?.recordSummary ?? legacy?.recordSummary ?? null
  const recordKeys = useMemo(
    () => new Set(recordSummary?.tiedMonths.map((month) => month.competenceKey) ?? []),
    [recordSummary],
  )
  const unitsOfMonth =
    operational && operational.query.includeUnitOrigins !== false && selectedKey
      ? operational.unitOrigins.filter((unit) => unit.competenceKey === selectedKey)
      : null

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title="Inteligência"
        hint={<InfoHint label="Sobre a inteligência mensal">Resultado mensal por mês de referência, separado do caixa. Cada número diz de que fonte vem e quanto do mês ele cobre.</InfoHint>}
        actions={
          <button type="button" onClick={retry} disabled={loading} className={SECONDARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" />
            <span>{refreshing ? 'Atualizando…' : 'Atualizar'}</span>
          </button>
        }
      />

      {pendingController ? (
        <PendingPeriodClosingPanel snapshot={pendingSnapshot} controller={pendingController} />
      ) : null}

      {pendingController && pendingSnapshot.resolution ? (
        <ClosingResolutionBanner
          resolution={pendingSnapshot.resolution}
          onDismiss={pendingController.dismissResolution}
        />
      ) : null}

      <AnalyticsControls
        query={query}
        monthOptions={monthOptions}
        acquisitionOptions={acquisitionOptions}
        categoryOptions={allCategories}
        presets={presets}
        busy={loading}
        onApply={applyQuery}
      />

      {!report && loading ? (
        <p role="status" className="text-sm font-semibold text-[var(--hm-text-secondary)]">
          Carregando a inteligência mensal…
        </p>
      ) : null}

      {error ? (
        <ReadError
          title={
            report
              ? 'Não foi possível atualizar. Os números abaixo são da última consulta.'
              : 'Não foi possível carregar a inteligência mensal'
          }
          message={error}
          onRetry={retry}
        />
      ) : null}

      {refreshing ? (
        <p role="status" className="hm-badge-action rounded-xl p-3 text-sm">
          Consultando a nova janela. Até terminar, os números abaixo ainda são da consulta anterior.
        </p>
      ) : null}

      {report ? <QueryScope report={report} acquisitions={catalog.acquisitions} /> : null}

      {report?.source === 'reconciled' ? <ReconciledPanel report={report} /> : null}

      {report && report.source !== 'reconciled' ? (
        <div aria-busy={refreshing} className="flex min-w-0 flex-col gap-5">
          <Card
            descriptionAsHint
            id="titulo-bi-meses"
            title="Meses, fechamento e cobertura"
            description="Estado explícito de cada mês. Mês sem fechamento informado fica pendente, mês sem registros fica sem dados, e nenhum dos dois vira R$ 0,00."
          >
            <MonthLedger
              rows={rows}
              selectedKey={selectedKey}
              showCash={cashMode === 'available'}
              recordKeys={recordKeys}
              recordIsTie={recordSummary?.isTie ?? false}
              onSelect={(key) => selectMonth(key, true)}
            />
          </Card>

          <Card
            descriptionAsHint
            id="titulo-bi-serie"
            title="Série mensal"
            description={`Meses de ${describeWindow(report.query.startMonth, report.query.endMonth)}, na fonte ${ANALYTICS_DATA_SOURCE_LABELS[report.source]}. Cada mês é um botão; a tabela abaixo traz os mesmos valores.`}
          >
            <ChartLegend cashMode={cashMode} />
            {rows.length === 0 ? (
              <EmptyNote>Nenhum mês na janela consultada.</EmptyNote>
            ) : (
              <>
                <MonthlyChart
                  rows={rows}
                  selectedKey={selectedKey}
                  onSelect={(key) => selectMonth(key, false)}
                  cashMode={cashMode}
                  recordKeys={recordKeys}
                  recordIsTie={recordSummary?.isTie ?? false}
                />
                {selectedRow ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className={SMALL_TEXT}>
                      Mês selecionado: <strong>{selectedRow.label}</strong>.
                    </p>
                    <button
                      type="button"
                      onClick={() => selectMonth(selectedRow.key, true)}
                      className={SECONDARY_BUTTON}
                    >
                      Ir às evidências de {selectedRow.label}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </Card>

          {recordSummary ? (
            <RecordPanel
              summary={recordSummary}
              onSelectMonth={(key) => selectMonth(key, true)}
            />
          ) : null}

          <MonthEvidencePanel
            ref={evidenceHeadingRef}
            row={selectedRow}
            units={unitsOfMonth}
            companyId={companyId}
            closingService={closingService}
            listPeriodClosings={service.listPeriodClosings}
            pendingController={pendingController}
            pendingSnapshot={pendingSnapshot}
            closingHistoryReloadToken={pendingSnapshot.refreshNeeded + reloadToken}
            onSessionExpired={onSessionExpired}
            onOpenSale={onOpenSale}
            onOpenInventoryItem={onOpenInventoryItem}
            onOpenAcquisition={onOpenAcquisition}
            onOpenChecklistTarget={onOpenChecklistTarget}
            onGenerateAccountantPackage={onGenerateAccountantPackage}
          />

          <CashPanel
            cashSeries={report.cashSeries}
            onIncludeCash={
              operational && operational.cashSeries.status === 'omitted_by_query'
                ? () => applyQuery({ ...query, includeCashSeries: true })
                : undefined
            }
          />

          {operational ? (
            <OriginPanel
              rollups={operational.acquisitionRollups}
              gaps={operational.sliceAttributionGaps}
              activeAcquisitionId={operational.query.acquisitionId ?? null}
              onFilterAcquisition={(acquisitionId) => applyQuery({ ...query, acquisitionId })}
              onOpenAcquisition={onOpenAcquisition}
            />
          ) : null}
        </div>
      ) : null}

      {report ? <PendingPolicies /> : null}
    </div>
  )
}

function ClosingResolutionBanner({
  resolution,
  onDismiss,
}: {
  readonly resolution: PeriodClosingResolution
  readonly onDismiss: () => void
}) {
  const role = resolution.tone === 'error' ? 'alert' : 'status'
  const badgeClass =
    resolution.tone === 'success'
      ? 'hm-badge-gain'
      : resolution.tone === 'info'
        ? 'hm-badge-action'
        : 'hm-badge-attention'
  return (
    <div
      role={role}
      className={`${badgeClass} flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-2xl p-4 text-sm`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        {resolution.tone === 'success' ? (
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        ) : null}
        <p className="min-w-0 break-words font-semibold">{resolution.message}</p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className={`${SECONDARY_BUTTON} min-h-12 shrink-0`}
      >
        Fechar aviso
      </button>
    </div>
  )
}

function monthParts(businessDate: string): [number, number] {
  const [year, month] = businessDate.split('-')
  return [Number(year), Number(month)]
}

function QueryScope({
  report,
  acquisitions,
}: {
  readonly report: MonthlyAnalyticsResponse
  readonly acquisitions: ReadonlyMap<string, string>
}) {
  const q = report.query
  const chips: string[] = [
    `Fonte: ${ANALYTICS_DATA_SOURCE_LABELS[q.source]}`,
    `Janela: ${describeWindow(q.startMonth, q.endMonth)}`,
  ]
  if (q.acquisitionId) {
    chips.push(`Aquisição: ${acquisitions.get(q.acquisitionId) ?? q.acquisitionId}`)
  }
  if (q.category) chips.push(`Categoria: ${q.category}`)
  if (q.condition && q.condition !== 'all') {
    chips.push(`Condição: ${ITEM_CONDITION_LABELS[q.condition]}`)
  }
  if (q.salesChannel && q.salesChannel !== 'all') {
    chips.push(`Canal: ${SALE_CHANNEL_LABELS[q.salesChannel]}`)
  }
  if (report.source === 'operational') {
    chips.push(
      report.cashSeries.status === 'available'
        ? `Caixa: ${report.cashSeries.cashWindow.kind === 'query_period' ? describeWindow(report.cashSeries.cashWindow.startMonth, report.cashSeries.cashWindow.endMonth) : 'todo o histórico carregado'}`
        : 'Caixa: omitido',
    )
  } else if (report.source === 'legacy') {
    chips.push('Caixa: não se aplica ao legado')
  }
  return (
    <section aria-label="Escopo da consulta exibida" className="flex min-w-0 flex-col gap-1.5">
      <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">
        Consulta exibida ·{' '}
        {report.businessDate && `dados até ${report.businessDate.split('-').reverse().join('/')}`}
      </p>
      <ul className="flex flex-wrap gap-2">
        {chips.map((chip) => (
          <li
            key={chip}
            className="hm-badge-neutral max-w-full rounded-full px-2.5 py-1 text-xs font-semibold break-words"
          >
            {chip}
          </li>
        ))}
      </ul>
    </section>
  )
}

function PendingPolicies() {
  return (
    <section aria-labelledby="titulo-bi-pendencias" className="flex min-w-0 flex-col gap-2">
      <h2 id="titulo-bi-pendencias" className="text-sm font-bold text-[var(--hm-text)]">
        Políticas ativas e pontos ainda em aberto
      </h2>
      <Notice tone="action" role="note">
        O fechamento mensal explícito (v1) e o resultado após despesas gerais operacional já estão
        disponíveis como indicador separado, sem alterar o lucro por mês de referência nem o recorde.
        Nos rankings de médias e percentuais, o mínimo padrão é de 3 unidades e pode ser ajustado.
        O Painel consolida o histórico e a operação. As despesas do histórico reduzem o resultado do mês.
      </Notice>
    </section>
  )
}
