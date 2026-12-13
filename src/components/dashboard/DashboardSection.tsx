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
} from '../../analytics'
import { resolveCompanyBusinessDate } from '../../app/businessDate'
import { describeWindow } from '../analytics/analyticsModel'
import { Card } from '../analytics/analyticsUi'
import { ReadError } from '../exchanges/exchangeUi'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { RefreshIcon } from '../Icons'
import { PageHeader } from '../layout/PageHeader'
import { HOME_CARD, HOME_TITLE, HomeActiveLots, HomeIndicators, HomeProfitChart, HomeStockAge } from './HomePanels'
import { homeSummary } from './homeModel'
import type { HomeStock } from './useHomeStock'
import { AcquisitionPanel, RankingPanel } from './AnalysisPanels'
import { BusinessPositionPanel, PendingDecisions, ReconciledPanel, StraddlingNotice } from './BusinessPanels'
import { DashboardFilters } from './DashboardFilters'
import {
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
  queryFromDraft,
  REGISTER_ACTIONS,
  sourceLabel,
  validateDraft,
  type DashboardFile,
  type FilterDraft,
} from './dashboardModel'
import { Fact, MUTED, type Navigate } from './dashboardUi'
import { CashPanel, StockPanel } from './PositionPanels'
import { ResultHero, SeriesPanel } from './ResultPanel'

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
            <p className="mt-1">{homeSummary(report?.result.focusMonth ?? null, report?.result.series ?? [])}</p>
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
          {report.reconciled.straddlingCompetence && report.source !== 'reconciled' ? (
            <StraddlingNotice straddling={report.reconciled.straddlingCompetence} />
          ) : null}
          {report.source === 'reconciled' ? <ReconciledPanel reconciled={report.reconciled} onNavigate={onNavigate} /> : null}
          {report.source !== 'reconciled' ? <HomeIndicators result={report.result} /> : null}
          <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            {report.source !== 'reconciled' ? <HomeProfitChart result={report.result} businessDate={businessDate} /> : null}
            <TodayPanel report={report} onNavigate={onNavigate} />
          </div>
          {stockVisible || lotsVisible ? (
            <div className={`grid min-w-0 gap-6 ${stockVisible && lotsVisible ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]' : ''}`}>
              {stock && onOpenStockItem ? <HomeStockAge stock={stock} onOpenItem={onOpenStockItem} /> : null}
              <HomeActiveLots section={report.rankings.bi03} onNavigate={onNavigate} />
            </div>
          ) : null}
        </div>
      ) : null}
      {otherActions.length > 0 ? <QuickActions actions={otherActions} onNavigate={onNavigate} /> : null}
      {additionalNavigation}
      <section aria-label="Recorte exibido" className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4">
        {report && axes ? (
          <p className="text-sm break-words text-[var(--hm-text)]">
            <strong>{sourceLabel(report.source)}</strong> · competência {describeWindow(axes.competencePeriod.startMonth, axes.competencePeriod.endMonth)} · caixa de{' '}
            {formatDay(axes.cashWindow.startDate)} a {formatDay(axes.cashWindow.endDate)} · posição em {formatDay(axes.positionDate)}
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
        ) : report ? (
          <p className={MUTED}>Sem filtros além de fonte e períodos.</p>
        ) : null}
        <div className="flex flex-wrap gap-2">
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
            </>
          ) : null}
        </div>
        {report && exportBlock ? (
          <p id={exportHintId} className={MUTED}>
            {exportBlock}
          </p>
        ) : null}
        {report ? (
          <p className={MUTED}>
            O arquivo leva os valores deste recorte, cada um com o período ou a data a que se refere; percentuais e prazos saem com duas
            casas. Avisos e textos explicativos, como as decisões em aberto, ficam só na tela.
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
        <div aria-busy={refreshing} className="flex min-w-0 flex-col gap-5">
          {report.source !== 'reconciled' ? <ResultHero result={report.result} onFocusMonth={focusMonth} onNavigate={onNavigate} /> : null}
          <SituationPanel report={report} />
          {report.source !== 'reconciled' && <SeriesPanel result={report.result} onFocusMonth={focusMonth} />}
          <div className="grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-2">
            <CashPanel finance={report.finance} onNavigate={onNavigate} />
            <StockPanel stock={report.stockAndAlerts} onNavigate={onNavigate} />
            <RankingPanel section={report.rankings.bi02} onNavigate={onNavigate} />
            <AcquisitionPanel section={report.rankings.bi03} onNavigate={onNavigate} />
          </div>
          <BusinessPositionPanel position={report.businessPosition} />
          <PendingDecisions decisions={report.pendingDecisions} />
        </div>
      ) : null}
    </div>
  )
}

/** Pendências do dia que o relatório comprova, cada uma levando ao lugar de resolver. */
function TodayPanel({ report, onNavigate }: { readonly report: Bi04DashboardReport; readonly onNavigate: Navigate }) {
  const { items, unchecked } = attentionSummary(report)
  return (
    <section aria-labelledby="hm-dash-today" className={HOME_CARD}>
      <h2 id="hm-dash-today" className={HOME_TITLE}>Para hoje</h2>
      {items.length > 0 ? (
        <ul aria-label="Pendências do dia" className="divide-y divide-[var(--hm-border-strong)] border-t border-[var(--hm-border-strong)]">
          {items.map((item) => (
            <li key={item.id} className="min-w-0">
              <button
                type="button"
                onClick={() => onNavigate(item.link)}
                className="flex min-h-14 w-full min-w-0 cursor-pointer items-center gap-3 rounded-lg px-1 py-2 text-left hover:bg-[var(--hm-surface-subtle)]"
              >
                <span
                  aria-hidden="true"
                  className={`size-2 shrink-0 rounded-full ${item.id === 'critical-alerts' ? 'bg-[var(--hm-risk)]' : item.tone === 'attention' ? 'bg-[var(--hm-attention)]' : 'bg-[var(--hm-text-muted)]'}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold break-words">{item.text}</span>
                  <span className="block text-xs text-[var(--hm-text-muted)]">{item.link.label}</span>
                </span>
                <span aria-hidden="true" className="text-[var(--hm-text-muted)]">›</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-[var(--hm-text)]">
          {unchecked.length === 0 ? 'Nenhuma pendência nas fontes consultadas.' : 'Nenhuma pendência nas fontes que responderam.'}
        </p>
      )}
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
