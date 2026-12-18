/**
 * Início/Painel (BI-04). Consome somente `Bi04DashboardService` (`bi-04-contract.v1`) e apresenta o
 * relatório devolvido; nenhum valor em dinheiro nem cobertura é recalculado aqui.
 *
 * Montagem: ver `MONTAGEM.md`.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  BI02_DEFAULT_MIN_SAMPLE,
  type AnalyticsErrorCode,
  type AnalyticsResult,
  type Bi04DashboardQuery,
  type Bi04DashboardReport,
  type Bi04DashboardService,
  type Bi04FilterKey,
  type Bi04QuickAction,
  type CompetenceMonthKey,
  buildHomeProfit,
  withMonthlyProfit,
} from '../../analytics'
import { resolveCompanyBusinessDate } from '../../app/businessDate'
import type { ReservationsService } from '../../reservations/types'
import type { FinanceService } from '../../finance/types'
import type { OpenPayables } from '../../finance/payables'
import { countPayables } from './todayPayables'
import { describeWindow } from '../analytics/analyticsModel'
import { Card } from '../analytics/analyticsUi'
import { ReadError } from '../exchanges/exchangeUi'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { RefreshIcon } from '../Icons'
import { PageHeader } from '../layout/PageHeader'
import { InfoHint } from '../ui/InfoHint'
import { MonthlyProfitCard } from './MonthlyProfitCard'
import { useMonthlyProfit } from './useMonthlyProfit'
import { HOME_CARD, HOME_TITLE, HomeActiveLots, HomeIndicators, HomeProfitChart, HomeStockAge } from './HomePanels'
import { homeProfitPoints, homeSummary } from './homeModel'
import type { HomeStock, StockAttention } from './useHomeStock'
import { AcquisitionPanel, RankingPanel } from './AnalysisPanels'
import { BusinessPositionPanel, PendingDecisions, ReconciledPanel, StraddlingNotice } from './BusinessPanels'
import { DashboardFilters } from './DashboardFilters'
import {
  filterList,
  activeFilterChips,
  aggregateFigure,
  attentionSummary,
  buildDashboardFile,
  createDefaultDashboardQuery,
  downloadFile,
  draftFromQuery,
  FILTER_LABELS,
  formatDay,
  isDraftDirty,
  positionFigure,
  plural,
  queryFromDraft,
  REGISTER_ACTIONS,
  sourceLabel,
  validateDraft,
  type DashboardFile,
  type FilterDraft,
} from './dashboardModel'
import { Fact, MUTED, type Navigate } from './dashboardUi'
import type { HomeStockFeed } from './homeIndicatorsModel'
import { CashPanel, StockPanel } from './PositionPanels'
import { ResultHero, SeriesPanel } from './ResultPanel'
import { readTodayReservations, type TodayReservationFilter } from './todayReservations'

/** O que o shell guarda para devolver o mesmo recorte na volta de um atalho. */
export interface DashboardViewState {
  /** `userId:companyId` em que o recorte foi criado; outro escopo o ignora. */
  readonly scopeKey: string
  readonly query: Bi04DashboardQuery
}

export interface DashboardSectionProps {
  readonly userId: string
  readonly companyId: string
  readonly companyName?: string | null
  /** Fuso cadastrado da empresa; define o dia de negócio do recorte inicial. */
  readonly timezone?: string | null
  readonly service: Bi04DashboardService | null
  readonly onSessionExpired: () => void
  /** Recebe o link tipado do contrato; o shell decide como abrir o destino. */
  readonly onNavigate: Navigate
  readonly categoryOptions?: readonly string[]
  readonly initialView?: DashboardViewState
  readonly onViewChange?: (view: DashboardViewState) => void
  readonly additionalNavigation?: ReactNode
  readonly stock?: HomeStock
  readonly onOpenStockItem?: (itemId: string) => void
  readonly onRefreshStock?: () => void
  /** Devolve ao shell o estoque do recorte padrão, que alimenta o cartão Estoque do Início. */
  readonly onStockReport?: (feed: HomeStockFeed) => void
  readonly onOpeningCashReport?: (confirmed: boolean) => void
  readonly reservationsService?: Pick<ReservationsService, 'listReservations'> | null
  readonly queryPayables?: FinanceService['queryPayables']
  /** Abre o Financeiro, onde as contas a pagar são resolvidas. */
  readonly onOpenPayables?: () => void
  readonly onOpenReservations?: (filter: TodayReservationFilter) => void
  /** Entrega do arquivo exportado; o padrão é o download do navegador. */
  readonly onDownload?: (file: DashboardFile) => void
}

export function DashboardSection({ service, ...props }: DashboardSectionProps) {
  const scopeKey = `${props.userId}:${props.companyId}`
  if (!service) {
    return (
      <div className="mx-auto flex w-full flex-col gap-4">
        <PageHeader title="Início" />
        <p role="alert" className="hm-surface rounded-2xl p-5 text-sm">
          O resumo do Painel não está disponível neste ambiente. Os cadastros continuam funcionando.
        </p>
        <QuickActions actions={REGISTER_ACTIONS} onNavigate={props.onNavigate} />
        {props.additionalNavigation}
      </div>
    )
  }
  // A chave reinicia consulta, filtros e relatório a cada troca de usuário ou empresa.
  return <Workspace key={scopeKey} scopeKey={scopeKey} service={service} {...props} />
}

function QuickActions({ actions, onNavigate, flattened }: {
  readonly actions: readonly Bi04QuickAction[]
  readonly onNavigate: Navigate
  readonly flattened?: boolean
}) {
  return (
    <nav aria-label={flattened ? undefined : 'Ações rápidas'} className={flattened ? 'contents' : 'flex min-w-0 flex-wrap gap-2'}>
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          className={action.id === 'new_sale' ? PRIMARY_BUTTON : SECONDARY_BUTTON}
          onClick={() => onNavigate(action.link)}
        >
          {action.label}
        </button>
      ))}
    </nav>
  )
}

interface Load {
  readonly service: Bi04DashboardService
  readonly requestKey: string
  readonly report: Bi04DashboardReport | null
  readonly error: { readonly code: AnalyticsErrorCode; readonly message: string } | null
}

const UNEXPECTED: AnalyticsResult<Bi04DashboardReport> = {
  ok: false,
  code: 'unknown',
  message: 'Não foi possível consultar o Painel.',
}

const CLEARED_DRAFT: Partial<Record<Bi04FilterKey, Partial<FilterDraft>>> = {
  category: { category: '' },
  brand: { brand: '' },
  condition: { condition: 'all' },
  salesChannel: { salesChannel: 'all' },
  minSample: { minSample: String(BI02_DEFAULT_MIN_SAMPLE) },
}

function Workspace({
  scopeKey,
  companyId,
  companyName,
  timezone,
  service,
  onSessionExpired,
  onNavigate,
  categoryOptions = [],
  initialView,
  onViewChange,
  additionalNavigation,
  stock,
  onOpenStockItem,
  onRefreshStock,
  onStockReport,
  onOpeningCashReport,
  reservationsService,
  onOpenReservations,
  queryPayables,
  onOpenPayables,
  onDownload = downloadFile,
}: Omit<DashboardSectionProps, 'service'> & { readonly service: Bi04DashboardService; readonly scopeKey: string }) {
  const [query, setQuery] = useState<Bi04DashboardQuery>(() =>
    initialView?.scopeKey === scopeKey ? initialView.query : createDefaultDashboardQuery(resolveCompanyBusinessDate(timezone)),
  )
  const [draft, setDraft] = useState<FilterDraft>(() => draftFromQuery(query))
  const [attempted, setAttempted] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<Load | null>(null)
  const [exportMessage, setExportMessage] = useState<{ readonly requestKey: string; readonly text: string } | null>(null)
  const filtersId = useId()
  const exportHintId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const filtersToggleRef = useRef<HTMLButtonElement>(null)
  const sessionReported = useRef(false)
  const onSessionExpiredRef = useRef(onSessionExpired)

  useEffect(() => {
    onSessionExpiredRef.current = onSessionExpired
  }, [onSessionExpired])

  const requestKey = `${JSON.stringify(query)}|${reloadToken}`

  useEffect(() => {
    const request = new AbortController()
    void (async () => {
      let result: AnalyticsResult<Bi04DashboardReport>
      try {
        result = await service.queryDashboard(companyId, query, request.signal)
      } catch {
        result = UNEXPECTED
      }
      // Resposta de um recorte, serviço ou escopo que já não é o atual: descartada.
      if (request.signal.aborted) return
      if (result.ok && result.data.companyId !== companyId) {
        result = { ok: false, code: 'forbidden', message: 'A resposta pertence a outra empresa e foi descartada.' }
      }
      if (result.ok) {
        setLoad({ service, requestKey, report: result.data, error: null })
        return
      }
      const { code, message } = result
      // Sem autorização, nada do que já estava na tela continua visível.
      const revoked = code === 'session_expired' || code === 'forbidden'
      setLoad((previous) => ({
        service,
        requestKey,
        report: !revoked && previous?.service === service ? previous.report : null,
        error: { code, message },
      }))
      if (code === 'session_expired' && !sessionReported.current) {
        sessionReported.current = true
        onSessionExpiredRef.current()
      }
    })()
    return () => {
      request.abort()
    }
  }, [companyId, query, requestKey, service])

  useEffect(() => {
    onViewChange?.({ scopeKey, query })
  }, [onViewChange, query, scopeKey])

  const current = load?.service === service ? load : null
  const loading = current === null || current.requestKey !== requestKey
  const report = current?.report ?? null
  const error = loading ? null : current.error
  const refreshing = loading && report !== null
  const dirty = isDraftDirty(draft, query)

  const exportBlock = loading
    ? 'Aguarde a consulta terminar para exportar.'
    : error
      ? 'A última consulta falhou. Atualize antes de exportar.'
      : dirty
        ? 'Há alterações nos filtros ainda não aplicadas. Aplique ou desfaça antes de exportar.'
        : null

  const reportSessionExpired = useCallback(() => {
    if (sessionReported.current) return
    sessionReported.current = true
    onSessionExpiredRef.current()
  }, [])
  const stockSection = report?.stockAndAlerts
  const retryStockReport = useCallback(() => setReloadToken(previous => previous + 1), [])
  useEffect(() => {
    if (!onStockReport) return
    // Com filtro aplicado o estoque deixa de ser o da empresa inteira: o cartão mantém o último valor.
    if (stockSection?.filterScope.appliedFilters.length) return
    if (error || stockSection?.status === 'unavailable') {
      onStockReport({ companyId, status: 'error', retry: retryStockReport })
    } else if (stockSection) {
      onStockReport({ companyId, status: 'ready', stock: stockSection, retry: retryStockReport })
    } else onStockReport({ companyId, status: 'loading' })
  }, [companyId, error, onStockReport, retryStockReport, stockSection])
  const openingCashConfirmed = !error && Boolean(report?.finance.cashPosition.openingCashBalance)
  useEffect(() => {
    onOpeningCashReport?.(openingCashConfirmed)
  }, [onOpeningCashReport, openingCashConfirmed])
  const { state: monthlyProfit, retry: retryMonthlyProfit } = useMonthlyProfit({
    service, companyId, reloadToken, onSessionExpired: reportSessionExpired,
  })

  const refresh = useCallback(() => {
    setReloadToken((previous) => previous + 1)
    onRefreshStock?.()
  }, [onRefreshStock])
  // O botão de tentar de novo some com o erro: o foco vai para o título antes disso.
  const retry = useCallback(() => {
    headingRef.current?.focus()
    refresh()
  }, [refresh])

  const focusMonth = useCallback((month: CompetenceMonthKey) => {
    setQuery((previous) => (previous.focusMonth === month ? previous : { ...previous, focusMonth: month }))
  }, [])

  function apply() {
    if (Object.keys(validateDraft(draft)).length > 0) {
      setAttempted(true)
      return
    }
    const next = queryFromDraft(draft, query)
    setQuery(next)
    setDraft(draftFromQuery(next))
    setAttempted(false)
  }

  function discard() {
    setDraft(draftFromQuery(query))
    setAttempted(false)
  }

  function removeFilter(key: Bi04FilterKey) {
    const filters = { ...query.filters }
    delete filters[key]
    setQuery({ ...query, filters })
    setDraft((previous) => ({ ...previous, ...CLEARED_DRAFT[key] }))
    filtersToggleRef.current?.focus()
  }

  function exportReport(format: 'csv' | 'json') {
    if (!report || exportBlock) return
    try {
      const file = buildDashboardFile(report, format, { companyName, exportedAt: new Date().toISOString() })
      onDownload(file)
      setExportMessage({ requestKey, text: `Arquivo ${file.filename} gerado.` })
    } catch {
      setExportMessage({ requestKey, text: 'Não foi possível gerar o arquivo.' })
    }
  }

  // Cadastros não dependem do relatório; os demais atalhos carregam o recorte que o contrato calculou.
  const actions = report ? report.quickActions : REGISTER_ACTIONS
  const headerActions = ['new_sale', 'new_acquisition', 'new_reservation'].flatMap((id) =>
    actions.filter((action) => action.id === id),
  )
  const otherActions = actions.filter((action) => !headerActions.includes(action))
  const axes = report?.temporalAxes
  // Sem filtro e na fonte padrão, o topo usa o mesmo valor da barra do mês. Com filtro ou outra fonte, mantém a leitura do recorte.
  const consolidatedResult = report && monthlyProfit.status === 'ready' && report.source === 'operational' &&
    activeFilterChips(report).length === 0
    ? withMonthlyProfit(report.result, monthlyProfit.report)
    : null
  const lots = report?.rankings.bi03.lotProfit ?? null
  const months = monthlyProfit.status === 'error' || monthlyProfit.status === 'loading' ? null
    : buildHomeProfit(monthlyProfit.status === 'ready' ? monthlyProfit.report : null, lots)
  const headerResult = report ? homeProfitPoints(consolidatedResult ?? report.result, months, report.temporalAxes.competencePeriod.focusMonth) : null
  // O topo já mostra o valor somado: o aviso da transição fica só onde o topo lê só o app.
  const topIsConsolidated = consolidatedResult !== null && consolidatedResult !== report?.result
  // Em "Ver análises", o resultado por mês segue só com as vendas do app.
  const appOnlyNote = monthlyProfit.status === 'ready' && report?.source === 'operational'
    ? <p className={MUTED}>Só vendas lançadas no app, sem as planilhas.</p>
    : null
  const businessDate = resolveCompanyBusinessDate(timezone)
  const stockVisible = stock && stock.status !== 'unsupported' && onOpenStockItem
  const lotsVisible = report !== null && report.rankings.bi03.status !== 'unavailable'

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-5">
      <PageHeader
        title="Início"
        headingRef={headingRef}
        context={(
          <>
            <p>{companyName ? `${companyName} · ` : ''}{formatDay(businessDate)}</p>
            <p className="mt-1">{homeSummary(headerResult?.focusMonth ?? null, headerResult?.series ?? [])}</p>
          </>
        )}
        actions={(
          <>
            <QuickActions actions={headerActions} onNavigate={onNavigate} flattened />
            <button
              type="button"
              aria-label={refreshing ? 'Atualizando…' : 'Atualizar'}
              onClick={loading ? undefined : refresh}
              aria-disabled={loading}
              className={`${SECONDARY_BUTTON} w-11 shrink-0 px-0 aria-disabled:opacity-50`}
            >
              <RefreshIcon className="size-4 shrink-0" />
            </button>
          </>
        )}
      />
      {!report && loading ? (
        <p role="status" className="text-sm font-semibold text-[var(--hm-text-secondary)]">
          Carregando o Painel…
        </p>
      ) : null}

      {error ? (
        <ReadError
          title={
            report
              ? 'Não foi possível atualizar. Os números abaixo são da última consulta.'
              : error.code === 'session_expired'
                ? 'Sua sessão expirou'
                : 'Não foi possível carregar o Painel'
          }
          message={error.message}
          onRetry={retry}
        />
      ) : null}

      {refreshing ? (
        <p role="status" className="hm-badge-action rounded-xl p-3 text-sm">
          Consultando o novo recorte. Até terminar, os números abaixo ainda são do recorte escrito acima.
        </p>
      ) : null}

      {report ? (
        <div aria-busy={refreshing} className="flex min-w-0 flex-col gap-5">
          {report.reconciled.straddlingCompetence && report.source !== 'reconciled' && !topIsConsolidated ? (
            <StraddlingNotice straddling={report.reconciled.straddlingCompetence} />
          ) : null}
          <HomeIndicators result={headerResult!} ignoredFilters={filterList(activeFilterChips(report).map(chip => chip.key))} finance={report.finance} showResult={report.source !== 'reconciled'}
            consolidated={topIsConsolidated} />
          <TodayPanel report={report} onNavigate={onNavigate} stock={stock}
            queryPayables={queryPayables} onOpenPayables={onOpenPayables}
            companyId={companyId} reservationsService={reservationsService}
            onOpenReservations={onOpenReservations} onSessionExpired={onSessionExpired}
            reloadToken={reloadToken} />
          <MonthlyProfitCard state={monthlyProfit} entries={months} lots={lots}
            onOpenLots={() => onNavigate(report.rankings.bi03.drillDown)} onRetry={lots ? retryMonthlyProfit : refresh} />
        </div>
      ) : null}
      {otherActions.length > 0 ? <QuickActions actions={otherActions} onNavigate={onNavigate} /> : null}
      {additionalNavigation}
      <section aria-label="Recorte exibido" className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4">
        {report && axes ? (
          <p className="text-sm break-words text-[var(--hm-text)]">
            {report.source === 'operational' ? 'Mostrando' : <>Mostrando <strong>{sourceLabel(report.source)}</strong>:</>}{' '}
            as vendas de {describeWindow(axes.competencePeriod.startMonth, axes.competencePeriod.endMonth)} e o caixa de{' '}
            {formatDay(axes.cashWindow.startDate)} a {formatDay(axes.cashWindow.endDate)}.
          </p>
        ) : null}
        {report && activeFilterChips(report).length > 0 ? (
          <ul aria-label="Filtros em vigor" className="flex min-w-0 flex-wrap gap-2">
            {activeFilterChips(report).map((chip) => (
              <li key={chip.key} className="min-w-0">
                <button type="button" className={`${SECONDARY_BUTTON} max-w-full`} onClick={() => removeFilter(chip.key)} aria-label={`Remover filtro de ${FILTER_LABELS[chip.key]}`}>
                  <span className="min-w-0 break-all">{chip.text}</span>
                  <span aria-hidden="true">✕</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <button
            ref={filtersToggleRef}
            type="button"
            className={SECONDARY_BUTTON}
            aria-expanded={filtersOpen}
            aria-controls={filtersId}
            onClick={() => setFiltersOpen((previous) => !previous)}
          >
            Recorte e filtros{dirty ? ' (não aplicado)' : ''}
          </button>
          {report ? (
            <>
              <button type="button" className={`${SECONDARY_BUTTON} aria-disabled:opacity-50`} aria-disabled={exportBlock !== null} aria-describedby={exportBlock ? exportHintId : undefined} onClick={() => exportReport('csv')}>
                Exportar CSV
              </button>
              <button type="button" className={`${SECONDARY_BUTTON} aria-disabled:opacity-50`} aria-disabled={exportBlock !== null} aria-describedby={exportBlock ? exportHintId : undefined} onClick={() => exportReport('json')}>
                Exportar JSON
              </button>
              <InfoHint label="Sobre a exportação">
                O arquivo inclui os valores e seus períodos. Os avisos ficam só na tela.
              </InfoHint>
            </>
          ) : null}
        </div>
        {report && exportBlock ? (
          <p id={exportHintId} className={MUTED}>
            {exportBlock}
          </p>
        ) : null}
        <p role="status" className={MUTED}>
          {exportMessage && exportMessage.requestKey === requestKey ? exportMessage.text : ''}
        </p>
        <div id={filtersId} hidden={!filtersOpen}>
          <DashboardFilters
            draft={draft}
            errors={attempted ? validateDraft(draft) : {}}
            dirty={dirty}
            categoryOptions={categoryOptions}
            onChange={setDraft}
            onApply={apply}
            onDiscard={discard}
          />
        </div>
      </section>

      {report ? (
        <details id="hm-dash-analyses" aria-busy={refreshing} className="hm-surface min-w-0 rounded-2xl px-4">
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">Ver análises do negócio</summary>
          <div className="flex min-w-0 flex-col gap-5 pb-4">
            {report.source === 'reconciled' ? <ReconciledPanel reconciled={report.reconciled} onNavigate={onNavigate} /> : null}
            {report.source !== 'reconciled' && monthlyProfit.status !== 'ready' ? <HomeProfitChart result={report.result} businessDate={businessDate} /> : null}
            {stockVisible || lotsVisible ? (
              <div className={`grid min-w-0 gap-5 ${stockVisible && lotsVisible ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]' : ''}`}>
                {stockVisible && stock && onOpenStockItem ? <HomeStockAge stock={stock} onOpenItem={onOpenStockItem} /> : null}
                {lotsVisible ? <HomeActiveLots section={report.rankings.bi03} onNavigate={onNavigate} /> : null}
              </div>
            ) : null}
            {report.source !== 'reconciled' ? <div className="flex min-w-0 flex-col gap-2">{appOnlyNote}<ResultHero result={report.result} onFocusMonth={focusMonth} onNavigate={onNavigate} /></div> : null}
            <SituationPanel report={report} />
            {report.source !== 'reconciled' && <div className="flex min-w-0 flex-col gap-2">{appOnlyNote}<SeriesPanel result={report.result} onFocusMonth={focusMonth} /></div>}
            <div className="grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-2">
              <CashPanel finance={report.finance} onNavigate={onNavigate} />
              <StockPanel stock={report.stockAndAlerts} onNavigate={onNavigate} />
              <RankingPanel section={report.rankings.bi02} onNavigate={onNavigate} />
              <AcquisitionPanel section={report.rankings.bi03} onNavigate={onNavigate} />
            </div>
            <BusinessPositionPanel position={report.businessPosition} />
            <PendingDecisions decisions={report.pendingDecisions} />
          </div>
        </details>
      ) : null}
    </div>
  )
}

function TodayPanel({
  report, onNavigate, stock, companyId, reservationsService, onOpenReservations, onSessionExpired, reloadToken,
  queryPayables, onOpenPayables,
}: Pick<DashboardSectionProps,
  'onNavigate' | 'stock' | 'companyId' | 'reservationsService' | 'onOpenReservations' | 'onSessionExpired'
  | 'queryPayables' | 'onOpenPayables'
> & { readonly report: Bi04DashboardReport; readonly reloadToken: number }) {
  const readAttention = stock && stock.status !== 'unsupported' ? stock.readAttention : undefined
  const [stockLoad, setStockLoad] = useState<{
    readAttention: typeof readAttention
    reloadToken: number
    counts: StockAttention | null
  } | null>(null)
  useEffect(() => {
    if (!readAttention) return
    const request = new AbortController()
    const finish = (counts: StockAttention | null) => {
      if (!request.signal.aborted) setStockLoad({ readAttention, reloadToken, counts })
    }
    void readAttention(request.signal).then(finish, () => finish(null))
    return () => request.abort()
  }, [readAttention, reloadToken])

  const [reservationLoad, setReservationLoad] = useState<{
    service: DashboardSectionProps['reservationsService']
    reloadToken: number
    counts: { dueSoon: number; expiresThrough: string; expired: number } | null
  } | null>(null)
  useEffect(() => {
    if (!reservationsService) return
    const request = new AbortController()
    void readTodayReservations(reservationsService, companyId, request.signal).then((result) => {
      if (request.signal.aborted) return
      if (result && !result.ok && result.code === 'session_expired') onSessionExpired()
      setReservationLoad({ service: reservationsService, reloadToken, counts: result?.ok ? result.data : null })
    }).catch(() => {
      if (!request.signal.aborted) setReservationLoad({ service: reservationsService, reloadToken, counts: null })
    })
    return () => request.abort()
  }, [companyId, onSessionExpired, reloadToken, reservationsService])

  const [payableLoad, setPayableLoad] = useState<{
    query: DashboardSectionProps['queryPayables']
    companyId: string
    reloadToken: number
    data: OpenPayables | null
  } | null>(null)
  useEffect(() => {
    if (!queryPayables) return
    let active = true
    const finish = (data: OpenPayables | null) => {
      if (active) setPayableLoad({ query: queryPayables, companyId, reloadToken, data })
    }
    void queryPayables(companyId).then((result) => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') onSessionExpired()
      finish(result.ok ? result.data : null)
    }, () => finish(null))
    return () => { active = false }
  }, [companyId, onSessionExpired, queryPayables, reloadToken])
  const payablesRead = payableLoad?.query === queryPayables && payableLoad?.companyId === companyId &&
    payableLoad?.reloadToken === reloadToken ? payableLoad : null
  const payables = payablesRead?.data ? countPayables(payablesRead.data) : null

  const { items, unchecked } = attentionSummary(report)
  const rows: {
    id: string
    text: string
    tone: 'action' | 'attention'
    label?: string
    open?: () => void
  }[] = items
    // Com a leitura das contas, as vencidas aparecem abaixo, sem repetir a linha do relatório.
    .filter((item) => !(payables && item.id === 'payables-overdue'))
    .map((item) => ({ ...item, label: item.link.label, open: () => onNavigate(item.link) }))
  const zeros: string[] = []
  const stockCounts = stockLoad?.readAttention === readAttention && stockLoad?.reloadToken === reloadToken
    ? stockLoad.counts : null
  const reserves = reservationLoad?.service === reservationsService && reservationLoad?.reloadToken === reloadToken
    ? reservationLoad.counts : null

  function addRow(id: string, count: number | null | undefined, one: string, many: string, zero: string,
    label: string, open?: () => void, tone: 'action' | 'attention' = 'action') {
    if (count === 0) zeros.push(zero)
    if (count && count > 0) rows.push({ id, text: plural(count, one, many), label, open, tone })
  }

  const openStock = (label: string, supportedParams: { status: string } | { priceMode: string }) => () =>
    onNavigate({ targetSection: 'estoque', targetView: 'physical_stock', label, supportedParams, omittedFilters: [] })
  addRow('pending-inspection', stockCounts?.pendingInspection, 'unidade aguardando triagem', 'unidades aguardando triagem',
    'triagem', 'Abrir triagem', openStock('Abrir triagem', { status: 'pending_inspection' }))
  addRow('price-missing', stockCounts?.missingPrice, 'peça sem preço', 'peças sem preço',
    'preços', 'Abrir peças sem preço', openStock('Abrir peças sem preço', { priceMode: 'missing' }))
  addRow('reservations-expired', reservationsService ? reserves?.expired : report.finance.commitments.expiredPendingReservationCount,
    'reserva vencida aguardando decisão', 'reservas vencidas aguardando decisão', 'reservas vencidas',
    'Abrir reservas vencidas', onOpenReservations && (() => onOpenReservations({ status: 'expired_pending' })), 'attention')
  addRow('reservations-due', reserves?.dueSoon, 'reserva vence em até 3 dias', 'reservas vencem em até 3 dias',
    'vencimentos próximos', 'Abrir reservas a vencer', onOpenReservations && reserves
      ? () => onOpenReservations({ status: 'open', expiresThrough: reserves.expiresThrough }) : undefined)
  if (report.stockAndAlerts.alerts?.actionableCount === 0) zeros.push('alertas')
  if (payables) {
    const openFinance = onOpenPayables
    const row = (id: string, count: number, one: string, many: string, tone: 'action' | 'attention') => count > 0
      ? [{ id, text: plural(count, one, many), tone, label: 'Abrir o Financeiro', open: openFinance }] : []
    // O DAS vai para o topo da lista; atrasar o imposto custa mais que as outras contas.
    rows.unshift(
      ...row('das-overdue', payables.dasOverdue, 'DAS do MEI vencido', 'DAS do MEI vencidos', 'attention'),
      ...row('das-due', payables.dasDue, 'DAS do MEI vence em até 7 dias', 'DAS do MEI vencem em até 7 dias', 'attention'),
      ...row('payables-late', payables.otherOverdue, 'conta vencida a pagar', 'contas vencidas a pagar', 'attention'),
      ...row('payables-due', payables.otherDue, 'conta a pagar vence em até 7 dias', 'contas a pagar vencem em até 7 dias', 'action'),
    )
    if (Object.values(payables).every((count) => count === 0)) zeros.push('contas a pagar')
  }

  return (
    <section aria-labelledby="hm-dash-today" className={HOME_CARD}>
      <h2 id="hm-dash-today" className={HOME_TITLE}>Para hoje</h2>
      {rows.length > 0 ? (
        <ul aria-label="Pendências do dia" className="grid gap-x-6 lg:grid-cols-2">
          {rows.map((item) => {
            const content = (
              <>
                <span
                  aria-hidden="true"
                  className={`size-2 shrink-0 rounded-full ${item.id === 'critical-alerts' ? 'bg-[var(--hm-risk)]' : item.tone === 'attention' ? 'bg-[var(--hm-attention)]' : 'bg-[var(--hm-text-muted)]'}`}
                />
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm font-semibold break-words ${item.id === 'reservations-expired' || item.id.startsWith('das-') ? 'text-[var(--hm-attention)]' : ''}`}>{item.text}</span>
                  {item.open ? <span className="block text-xs text-[var(--hm-text-muted)]">{item.label}</span> : null}
                </span>
                {item.open ? <span aria-hidden="true" className="text-[var(--hm-text-muted)]">›</span> : null}
              </>
            )
            const style = 'flex min-h-12 w-full min-w-0 items-center gap-3 px-1 py-2 text-left'
            return (
              <li key={item.id} className="min-w-0 border-t border-[var(--hm-border-strong)]">
                {item.open
                  ? <button type="button" onClick={item.open} className={`${style} cursor-pointer rounded-lg hover:bg-[var(--hm-surface-subtle)]`}>{content}</button>
                  : <div className={style}>{content}</div>}
              </li>
            )
          })}
        </ul>
      ) : zeros.length === 0 ? (
        <p className="text-sm text-[var(--hm-text)]">
          {unchecked.length === 0 ? 'Nenhuma pendência nas fontes consultadas.' : 'Nenhuma pendência nas fontes que responderam.'}
        </p>
      ) : null}
      {zeros.length ? <p className={MUTED}>Tudo em dia · {zeros.join(', ')}</p> : null}
      {reservationsService && reservationLoad?.reloadToken === reloadToken && !reserves ? (
        <p className={MUTED}>Não foi possível conferir os vencimentos das reservas.</p>
      ) : null}
      {payablesRead && !payablesRead.data ? (
        <p className={MUTED}>Não foi possível conferir as contas a pagar que vencem em até 7 dias.</p>
      ) : null}
      {unchecked.length > 0 ? <p className={MUTED}>Não verificado nesta consulta: {unchecked.join(', ')}.</p> : null}
    </section>
  )
}

function SituationPanel({ report }: { readonly report: Bi04DashboardReport }) {
  const { cashPosition, commitments } = report.finance
  const stock = report.stockAndAlerts
  return (
    <Card id="hm-dash-situation" title="Situação na data" description={`Posição em ${formatDay(report.temporalAxes.positionDate)}. Não é o resultado do período.`}>
      <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2 lg:grid-cols-4">
        <Fact label="Saldo de caixa" figure={positionFigure(cashPosition.reconciledCashBalance)} />
        <Fact
          label="Estoque a custo"
          figure={aggregateFigure(stock.costCapital, stock.unavailableReason ?? 'source_unavailable')}
        />
        <Fact
          label="A receber de vendas"
          figure={positionFigure(commitments.receivablesRemaining)}
          hint={commitments.receivablesOpenCount === null ? null : `${commitments.receivablesOpenCount} em aberto`}
        />
        <Fact
          label="A pagar"
          figure={positionFigure(commitments.payablesRemaining)}
          hint={commitments.payablesOpenCount === null ? null : `${commitments.payablesOpenCount} em aberto`}
        />
      </dl>
    </Card>
  )
}
