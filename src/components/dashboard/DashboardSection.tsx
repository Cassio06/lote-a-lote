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
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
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
  /** Entrega do arquivo exportado; o padrão é o download do navegador. */
  readonly onDownload?: (file: DashboardFile) => void
}

export function DashboardSection({ service, ...props }: DashboardSectionProps) {
  const scopeKey = `${props.userId}:${props.companyId}`
  if (!service) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--hm-text)]">Painel</h1>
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

function QuickActions({ actions, onNavigate }: { readonly actions: readonly Bi04QuickAction[]; readonly onNavigate: Navigate }) {
  return (
    <nav aria-label="Ações rápidas" className="flex min-w-0 flex-wrap gap-2">
      {actions.map((action, index) => (
        <button
          key={action.id}
          type="button"
          className={index === 0 ? PRIMARY_BUTTON : SECONDARY_BUTTON}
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

  const refresh = useCallback(() => setReloadToken((previous) => previous + 1), [])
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
  const axes = report?.temporalAxes

  return (
    <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-5">
      <header className="flex min-w-0 flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold tracking-tight text-[var(--hm-text)] sm:text-3xl">
              Painel
            </h1>
            <p className="mt-0.5 text-sm break-words text-[var(--hm-text-secondary)]">
              {companyName ? `${companyName} · ` : ''}Resultado, caixa e estoque em uma leitura.
              {axes ? ` Posição em ${formatDay(axes.positionDate)}.` : ''}
            </p>
          </div>
          <button type="button" onClick={loading ? undefined : refresh} aria-disabled={loading} className={`${SECONDARY_BUTTON} min-w-11 shrink-0 aria-disabled:opacity-50`}>
            <RefreshIcon className="h-4 w-4 shrink-0" />
            <span className="sr-only sm:not-sr-only">{refreshing ? 'Atualizando…' : 'Atualizar'}</span>
          </button>
        </div>
        <QuickActions actions={actions} onNavigate={onNavigate} />
        {additionalNavigation}
      </header>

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
          {report.source === 'reconciled' ? <TodayPanel report={report} onNavigate={onNavigate} /> : (
            <div className="grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-12">
              <div className="min-w-0 lg:col-span-7">
                <ResultHero result={report.result} onFocusMonth={focusMonth} onNavigate={onNavigate} />
              </div>
              <div className="min-w-0 lg:col-span-5">
                <TodayPanel report={report} onNavigate={onNavigate} />
              </div>
            </div>
          )}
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
    <Card id="hm-dash-today" title="Para hoje" description={`Pendências na posição de ${formatDay(report.temporalAxes.positionDate)}.`}>
      {items.length > 0 ? (
        <ul aria-label="Pendências do dia" className="flex min-w-0 flex-col gap-2">
          {items.map((item) => (
            <li key={item.id} className="min-w-0">
              <button
                type="button"
                onClick={() => onNavigate(item.link)}
                className={`${item.tone === 'attention' ? 'hm-badge-attention' : 'hm-surface-subtle text-[var(--hm-text)]'} flex min-h-11 w-full min-w-0 cursor-pointer items-start gap-2 rounded-xl p-3 text-left`}
              >
                {item.tone === 'attention' ? <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" /> : null}
                <span className="min-w-0">
                  <span className="block text-sm font-semibold break-words">{item.text}</span>
                  <span className="block text-xs">{item.link.label}</span>
                </span>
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
    </Card>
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
