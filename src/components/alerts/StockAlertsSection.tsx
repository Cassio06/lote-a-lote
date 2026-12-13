import { useToast } from '../ui/Toast'
import { PageHeader } from '../layout/PageHeader'
/**
 * Alertas de estoque parado (ALT-01 · RF-09, CA-13, CA-14, D-08).
 *
 * Consome somente `StockAlertsService` (contrato `alt-01-contract.v1`). A tela não calcula idade,
 * faixa, deduplicação nem dinheiro: apresenta o que o serviço devolveu, com cada estado (idade
 * indisponível, custo zero declarado, valor desconhecido, cobertura parcial, aviso suspenso)
 * distinguível. A verificação roda ao abrir o app (ver `useStockAlertsAppOpenEvaluation`) e sob
 * demanda; não há verificação com o app fechado.
 *
 * Contrato de montagem em `MONTAGEM.md`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ALERT_PAGE_SIZE,
  type AlertableAgingBand,
  type EvaluateStockAlertsOnOpenResult,
  type StockAgingReport,
  type StockAlertListItem,
  type StockAlertListPage,
  type StockAlertResult,
  type StockAlertsService,
} from '../../alerts'
import { DEFAULT_BUSINESS_TIMEZONE } from '../../app/businessDate'
import { formatIsoDatePtBr } from '../../domain/acquisitions'
import { ReadError } from '../exchanges/exchangeUi'
import { RefreshIcon } from '../Icons'
import { InfoHint } from '../ui/InfoHint'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { type AlertActionOutcome } from './AlertRow'
import { AlertQueue, type QueueFilters, type QueueLoad } from './AlertQueue'
import { CapitalPanel, MoneyFigure } from './CapitalPanel'
import { PolicyPanel, type PolicyPanelService } from './PolicyPanel'
import { Card, LoadingBlock, Notice, TabList, type TabDefinition } from './alertsUi'
import {
  describeEvaluation,
  formatEvaluatedAt,
  mergeCategories,
  plural,
  type AlertStatusTabId,
} from './alertsModel'
import type { AppOpenEvaluationState } from './useStockAlertsAppOpenEvaluation'

export type StockAlertsViewId = 'alerts' | 'capital' | 'policies'

/** Contagens da fila (empresa inteira) que alimentam o contador da navegação. */
export interface StockAlertsQueueCounts {
  readonly actionableCount: number
  readonly unreadCount: number
  readonly suspendedCount: number
}

/** O que a tela deixa para o chamador restaurar na volta (retorno de um atalho, por exemplo). */
export interface StockAlertsViewState {
  readonly view: StockAlertsViewId
  readonly status: AlertStatusTabId
  readonly band: 'all' | AlertableAgingBand
  readonly category: string
  readonly page: number
}

export interface StockAlertsSectionProps {
  readonly companyId: string
  /** Usuário autenticado. Junto com `companyId`, define o escopo: trocar um deles recomeça a tela do zero. */
  readonly userId?: string
  readonly service: StockAlertsService | null
  /**
   * Estado da verificação de abertura mantido pelo integrador (`useStockAlertsAppOpenEvaluation`).
   * Quando presente, a seção espera a verificação terminar antes de listar e não repete a abertura.
   * Ausente, a seção faz a própria verificação `app_open` ao montar (ver `evaluateOnMount`).
   */
  readonly appOpenEvaluation?: Pick<AppOpenEvaluationState, 'status' | 'result' | 'errorMessage'> | null
  /** `when_missing` (padrão): verifica ao montar se o integrador não informou `appOpenEvaluation`. `never`: só lista. */
  readonly evaluateOnMount?: 'when_missing' | 'never'
  readonly initialView?: Partial<StockAlertsViewState>
  readonly onViewChange?: (view: StockAlertsViewState) => void
  /** Categorias conhecidas do estoque, além das reveladas pelos próprios dados (sugestões do filtro e da política). */
  readonly categoryOptions?: readonly string[]
  /** Toda verificação concluída aqui (atualizar, mudança de política): atualiza o contador da navegação. */
  readonly onEvaluated?: (result: EvaluateStockAlertsOnOpenResult) => void
  /**
   * Contagens da empresa inteira devolvidas por cada listagem concluída (ler, adiar, resolver, filtrar):
   * mantém o contador da navegação igual ao que a fila mostra.
   */
  readonly onCountsChange?: (counts: StockAlertsQueueCounts) => void
  readonly onSessionExpired: () => void
  /** Abre a unidade no estoque (venda, ajuste de preço). Sem o callback, o botão não aparece. */
  readonly onOpenInventoryItem?: (itemId: string) => void
  /** Abre o estoque filtrado pela categoria. Sem o callback, o botão não aparece. */
  readonly onOpenInventoryCategory?: (category: string) => void
}

const DEFAULT_FILTERS: QueueFilters = { status: 'actionable', band: 'all', category: '', page: 1 }

export function StockAlertsSection({ service, ...props }: StockAlertsSectionProps) {
  if (!service) {
    return (
      <p role="alert" className="hm-surface mx-auto rounded-2xl p-6 text-sm">
        O serviço de alertas de estoque não está disponível neste ambiente.
      </p>
    )
  }
  // A troca de usuário ou empresa descarta filtros, formulários abertos e respostas em andamento.
  return <StockAlertsWorkspace key={`${props.userId?.trim() || '__session__'}:${props.companyId}`} service={service} {...props} />
}

interface ListLoad {
  readonly key: string
  readonly filterKey: string
  readonly page: StockAlertListPage | null
  readonly error: string | null
}

interface ReportLoad {
  readonly key: string
  readonly report: StockAgingReport | null
  readonly error: string | null
}

type FeedbackTone = 'gain' | 'attention'

function evaluatedLater(a: EvaluateStockAlertsOnOpenResult | null, b: EvaluateStockAlertsOnOpenResult | null) {
  if (!a) return b
  if (!b) return a
  return a.evaluatedAt >= b.evaluatedAt ? a : b
}

function StockAlertsWorkspace({
  companyId,
  service,
  appOpenEvaluation,
  evaluateOnMount = 'when_missing',
  initialView,
  onViewChange,
  categoryOptions = [],
  onEvaluated,
  onCountsChange,
  onSessionExpired,
  onOpenInventoryItem,
  onOpenInventoryCategory,
}: StockAlertsSectionProps & { readonly service: StockAlertsService }) {
  const { show } = useToast()
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const [view, setView] = useState<StockAlertsViewId>(initialView?.view ?? 'alerts')
  const [filters, setFilters] = useState<QueueFilters>({
    status: initialView?.status ?? DEFAULT_FILTERS.status,
    band: initialView?.band ?? DEFAULT_FILTERS.band,
    category: initialView?.category?.trim() ?? DEFAULT_FILTERS.category,
    page: initialView?.page && initialView.page > 0 ? initialView.page : DEFAULT_FILTERS.page,
  })
  const [categoryDraft, setCategoryDraft] = useState(filters.category)
  const [reloadToken, setReloadToken] = useState(0)
  const [localEvaluation, setLocalEvaluation] = useState<EvaluateStockAlertsOnOpenResult | null>(null)
  const [selfEvaluation, setSelfEvaluation] = useState<'pending' | 'done'>(() =>
    evaluateOnMount === 'when_missing' && !appOpenEvaluation ? 'pending' : 'done',
  )
  const [openNotice, setOpenNotice] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [feedback, setFeedback] = useState<{ readonly text: string; readonly tone: FeedbackTone } | null>(null)
  const feedbackRef = useRef<HTMLParagraphElement>(null)

  const waitingForIntegrator = appOpenEvaluation?.status === 'running'
  const gateOpen = selfEvaluation === 'done' && !waitingForIntegrator
  const evaluation = evaluatedLater(localEvaluation, appOpenEvaluation?.result ?? null)
  const integratorNotice = appOpenEvaluation?.status === 'error' ? appOpenEvaluation.errorMessage : null

  const emit = useCallback(
    (result: EvaluateStockAlertsOnOpenResult) => {
      if (!alive.current) return
      setLocalEvaluation(result)
      onEvaluated?.(result)
    },
    [onEvaluated],
  )

  const expireSession = useCallback(() => {
    if (alive.current) onSessionExpired()
  }, [onSessionExpired])

  // Verificação própria da abertura, só quando o integrador não cuida disso.
  useEffect(() => {
    if (selfEvaluation !== 'pending') return
    let current = true
    async function run() {
      const result = await service.evaluateOnAppOpen({ companyId, trigger: 'app_open' })
      if (!current) return
      if (result.ok) emit(result.data)
      else if (result.code === 'session_expired') {
        expireSession()
        return
      } else setOpenNotice(result.message)
      setSelfEvaluation('done')
    }
    void run()
    return () => {
      current = false
    }
  }, [companyId, emit, expireSession, selfEvaluation, service])

  /* ---------- Lista ---------- */

  const filterKey = `${filters.status}|${filters.band}|${filters.category}|${filters.page}`
  const listKey = `${filterKey}|${reloadToken}`
  const [listLoad, setListLoad] = useState<ListLoad>({ key: '', filterKey: '', page: null, error: null })

  useEffect(() => {
    if (!gateOpen) return
    let current = true
    async function run() {
      const result = await service.listAlerts(companyId, {
        status: filters.status,
        band: filters.band,
        category: filters.category === '' ? null : filters.category,
        page: filters.page,
        limit: ALERT_PAGE_SIZE,
      })
      if (!current) return
      if (!result.ok) {
        if (result.code === 'session_expired') {
          expireSession()
          return
        }
        setListLoad((previous) => ({
          key: listKey,
          filterKey,
          page: previous.filterKey === filterKey ? previous.page : null,
          error: result.message,
        }))
        return
      }
      // Depois de resolver o último aviso da última página, volta para a última página que existe.
      if (result.data.items.length === 0 && filters.page > 1 && result.data.pageCount >= 1 && filters.page > result.data.pageCount) {
        setFilters((previous) => ({ ...previous, page: result.data.pageCount }))
        return
      }
      setListLoad({ key: listKey, filterKey, page: result.data, error: null })
    }
    void run()
    return () => {
      current = false
    }
  }, [companyId, expireSession, filterKey, filters, gateOpen, listKey, service])

  const queueLoad: QueueLoad = useMemo(() => {
    if (!gateOpen) return { kind: 'loading' }
    if (listLoad.key === listKey) {
      return listLoad.error !== null || !listLoad.page
        ? { kind: 'error', message: listLoad.error ?? 'Resposta vazia.' }
        : { kind: 'ready', page: listLoad.page, refreshing: false }
    }
    if (listLoad.filterKey === filterKey && listLoad.page) return { kind: 'ready', page: listLoad.page, refreshing: true }
    return { kind: 'loading' }
  }, [filterKey, gateOpen, listKey, listLoad])

  // A fila recém-carregada é a leitura mais atual das contagens da empresa: o contador da navegação a acompanha.
  const freshCounts = listLoad.key === listKey && listLoad.page ? listLoad.page.counts : null
  useEffect(() => {
    if (!freshCounts || !alive.current) return
    onCountsChange?.({
      actionableCount: freshCounts.actionableCount,
      unreadCount: freshCounts.unreadCount,
      suspendedCount: freshCounts.suspendedCount,
    })
  }, [freshCounts, onCountsChange])

  /* ---------- Capital (relatório) ---------- */

  const reportKey = `${filters.category}|${reloadToken}`
  const [reportLoad, setReportLoad] = useState<ReportLoad>({ key: '', report: null, error: null })

  useEffect(() => {
    if (!gateOpen) return
    let current = true
    async function run() {
      const result = await service.getAgingReport(companyId, { category: filters.category === '' ? null : filters.category })
      if (!current) return
      if (!result.ok) {
        if (result.code === 'session_expired') {
          expireSession()
          return
        }
        setReportLoad((previous) => ({ key: reportKey, report: previous.report, error: result.message }))
        return
      }
      setReportLoad({ key: reportKey, report: result.data, error: null })
    }
    void run()
    return () => {
      current = false
    }
  }, [companyId, expireSession, filters.category, gateOpen, reportKey, service])

  const report = reportLoad.report
  const reportLoading = gateOpen && reportLoad.key !== reportKey
  const reportError = reportLoad.key === reportKey ? reportLoad.error : null

  /* ---------- Retorno ao chamador ---------- */

  const onViewChangeRef = useRef(onViewChange)
  useEffect(() => {
    onViewChangeRef.current = onViewChange
  })
  useEffect(() => {
    onViewChangeRef.current?.({ view, status: filters.status, band: filters.band, category: filters.category, page: filters.page })
  }, [view, filters.status, filters.band, filters.category, filters.page])

  /* ---------- Ações ---------- */

  const reloadAll = useCallback(() => setReloadToken((previous) => previous + 1), [])

  function announce(text: string, tone: FeedbackTone = 'gain') {
    setFeedback({ text, tone })
    queueMicrotask(() => feedbackRef.current?.focus())
  }

  async function settle<T>(
    promise: Promise<StockAlertResult<T>>,
    successText: string,
    toastText: string,
  ): Promise<AlertActionOutcome> {
    const result = await promise
    if (!alive.current) return { ok: true }
    if (result.ok) {
      show(toastText, 'success')
      announce(successText)
      reloadAll()
      return { ok: true }
    }
    if (result.code === 'session_expired') {
      expireSession()
      return { ok: false, message: result.message }
    }
    if (result.code === 'already_resolved' || result.code === 'not_found') {
      // O estado mudou fora desta tela: mostra o motivo e traz a lista atual.
      announce(result.message, 'attention')
      reloadAll()
    }
    return { ok: false, message: result.message }
  }

  const handleMarkRead = (item: StockAlertListItem) =>
    settle(service.markAlertRead({ companyId, alertId: item.id }), `Aviso de ${item.itemSku} marcado como lido.`, 'Leitura registrada.')

  const handleSnooze = (item: StockAlertListItem, until: string) =>
    settle(
      service.snoozeAlert({ companyId, alertId: item.id, snoozedUntilBusinessDate: until }),
      `Aviso de ${item.itemSku} adiado até ${formatIsoDatePtBr(until)}.`,
      'Adiamento salvo.',
    )

  const handleResolve = (item: StockAlertListItem, note: string) =>
    settle(
      service.resolveAlert({ companyId, alertId: item.id, note: note === '' ? null : note }),
      `Aviso de ${item.itemSku} resolvido. Ele continua no histórico.`,
      'Resolução registrada.',
    )

  async function handleRefresh() {
    setRefreshing(true)
    setOpenNotice(null)
    const result = await service.evaluateOnAppOpen({ companyId, trigger: 'manual_refresh' })
    if (!alive.current) return
    setRefreshing(false)
    if (result.ok) {
      emit(result.data)
      announce(`Verificação concluída: ${describeEvaluation(result.data)}.`)
      reloadAll()
      return
    }
    if (result.code === 'session_expired') {
      expireSession()
      return
    }
    announce(`Não foi possível atualizar a verificação. ${result.message} Os avisos exibidos são os já gravados.`, 'attention')
  }

  const policyService = useMemo<PolicyPanelService>(
    () => ({
      list: () => service.listCategoryPolicies(companyId),
      upsert: (input) => service.upsertCategoryPolicy({ companyId, ...input }),
      remove: (input) => service.deleteCategoryPolicy({ companyId, ...input }),
    }),
    [companyId, service],
  )

  const handlePolicyChanged = useCallback(
    (result: EvaluateStockAlertsOnOpenResult) => {
      emit(result)
      reloadAll()
    },
    [emit, reloadAll],
  )

  /* ---------- Derivados ---------- */

  const timezone = listLoad.page?.timezone ?? report?.timezone ?? evaluation?.timezone ?? DEFAULT_BUSINESS_TIMEZONE
  const knownCategories = useMemo(
    () =>
      mergeCategories(
        categoryOptions,
        report?.byCategory.map((row) => row.category) ?? [],
        listLoad.page?.items.map((item) => item.itemCategory) ?? [],
      ),
    [categoryOptions, listLoad.page, report],
  )
  const counts = queueLoad.kind === 'ready' ? queueLoad.page.counts : null

  const viewTabs: readonly TabDefinition<StockAlertsViewId>[] = [
    { id: 'alerts', label: 'Avisos', count: counts ? counts.actionableCount : null },
    { id: 'capital', label: 'Capital parado' },
    { id: 'policies', label: 'Limites por categoria' },
  ]

  function applyCategory() {
    const next = categoryDraft.trim()
    setFilters((previous) => (previous.category === next ? previous : { ...previous, category: next, page: 1 }))
  }

  function clearFilters() {
    setCategoryDraft('')
    setFilters((previous) => ({ ...previous, band: 'all', category: '', page: 1 }))
  }

  function showCategoryAlerts(category: string) {
    setCategoryDraft(category)
    setFilters((previous) => ({ ...previous, category, page: 1 }))
    setView('alerts')
  }

  const scopeLabel = filters.category === '' ? 'empresa inteira' : `categoria ${filters.category}`

  return (
    <div className="hm-stock-alerts mx-auto flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title="Alertas de estoque"
        hint={<InfoHint label="Sobre os alertas de estoque">
          Unidades paradas por idade no estoque. Faixas padrão: atenção a partir de 16 dias, parado de 31 e crítico de 46, configuráveis por categoria.
          A verificação acontece ao abrir o app e ao atualizar; não há aviso com o app fechado.
        </InfoHint>}
        context={(
          <>
            <p data-testid="evaluation-info" className="mt-1 text-xs text-[var(--hm-text-secondary)]">
              {evaluation
                ? `Última verificação ${formatEvaluatedAt(evaluation.evaluatedAt, evaluation.timezone)} · dia de negócio ${formatIsoDatePtBr(evaluation.businessDate)} · ${describeEvaluation(evaluation)}.`
                : gateOpen
                  ? 'Sem verificação registrada nesta sessão. Os avisos exibidos são os já gravados.'
                  : 'Verificando o estoque…'}
            </p>
          </>
        )}
        actions={(
          <button type="button" onClick={() => void handleRefresh()} disabled={refreshing || !gateOpen} className={SECONDARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" />
            <span>{refreshing ? 'Verificando…' : 'Atualizar verificação'}</span>
          </button>
        )}
      />

      <p
        ref={feedbackRef}
        tabIndex={-1}
        role={feedback?.tone === 'attention' ? 'alert' : 'status'}
        aria-live={feedback?.tone === 'attention' ? 'assertive' : 'polite'}
        data-testid="feedback"
        className={
          feedback
            ? `${feedback.tone === 'gain' ? 'hm-badge-gain' : 'hm-badge-attention'} flex items-start justify-between gap-3 rounded-xl p-3 text-sm`
            : 'sr-only'
        }
      >
        {feedback?.text}
      </p>

      {openNotice || integratorNotice ? (
        <Notice tone="attention" role="note">
          Não foi possível verificar o estoque agora: {openNotice ?? integratorNotice} Os avisos exibidos são os já gravados. Use “Atualizar
          verificação” para tentar de novo.
        </Notice>
      ) : null}

      <TabList idPrefix="alt-view" label="Seções de alertas" tabs={viewTabs} selected={view} onSelect={setView} />

      <div role="tabpanel" id="alt-view-panel" aria-labelledby={`alt-view-tab-${view}`} className="flex min-w-0 flex-col gap-6">
        {view === 'alerts' ? (
          <>
            <AlertQueue
              filters={filters}
              categoryDraft={categoryDraft}
              categoryOptions={knownCategories}
              load={queueLoad}
              onCategoryDraftChange={setCategoryDraft}
              onApplyCategory={applyCategory}
              onRemoveCategory={() => {
                setCategoryDraft('')
                setFilters((previous) => ({ ...previous, category: '', page: 1 }))
              }}
              onClearFilters={clearFilters}
              onStatusChange={(status) => setFilters((previous) => ({ ...previous, status, page: 1 }))}
              onBandChange={(band) => setFilters((previous) => ({ ...previous, band, page: 1 }))}
              onPageChange={(page) => setFilters((previous) => ({ ...previous, page }))}
              onRetry={reloadAll}
              onMarkRead={handleMarkRead}
              onSnooze={handleSnooze}
              onResolve={handleResolve}
              onOpenInventoryItem={onOpenInventoryItem}
            />
            <CapitalStrip
              report={report}
              loading={reportLoading}
              error={reportError}
              scopeLabel={scopeLabel}
              onSeeCapital={() => setView('capital')}
            />
          </>
        ) : null}

        {view === 'capital' ? (
          <>
            <p className="text-xs text-[var(--hm-text-secondary)]">
              Escopo do capital: <strong>{scopeLabel}</strong>. Para ver outra categoria, use a busca na aba Avisos.
            </p>
            {reportLoading && !report ? <LoadingBlock label="Carregando capital parado…" /> : null}
            {reportError ? <ReadError title="Não foi possível carregar o capital parado" message={reportError} onRetry={reloadAll} /> : null}
            {report ? (
              <div aria-busy={reportLoading} className="hm-alt-busy">
                <CapitalPanel
                  report={report}
                  scopeLabel={scopeLabel}
                  isCategoryScope={filters.category !== ''}
                  onViewCategoryAlerts={showCategoryAlerts}
                  onOpenInventoryCategory={onOpenInventoryCategory}
                />
              </div>
            ) : null}
          </>
        ) : null}

        {view === 'policies' ? (
          <PolicyPanel
            service={policyService}
            categoryOptions={knownCategories}
            timezone={timezone}
            onSessionExpired={expireSession}
            onPolicyChanged={handlePolicyChanged}
          />
        ) : null}
      </div>
    </div>
  )
}

/** Resumo do capital dos itens parados dentro da aba de avisos, com o escopo declarado. */
function CapitalStrip({
  report,
  loading,
  error,
  scopeLabel,
  onSeeCapital,
}: {
  readonly report: StockAgingReport | null
  readonly loading: boolean
  readonly error: string | null
  readonly scopeLabel: string
  readonly onSeeCapital: () => void
}) {
  return (
    <Card
      id="alt-strip"
      title="Capital parado"
      description={
        <span data-testid="strip-scope">
          Parado ou crítico · escopo: {scopeLabel}
          {report ? ` · ${plural(report.stalledOrCritical.itemCount, 'unidade', 'unidades')}` : ''}
        </span>
      }
      actions={
        <button type="button" className={SECONDARY_BUTTON} onClick={onSeeCapital}>
          Ver detalhes do capital
        </button>
      }
    >
      {report ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-busy={loading}>
          <MoneyFigure label="Capital a custo" aggregate={report.stalledOrCritical.costCapital} kind="cost" compact />
          <MoneyFigure label="Valor estimado de venda" aggregate={report.stalledOrCritical.estimatedSaleValue} kind="sale" compact />
        </div>
      ) : error ? (
        <Notice tone="attention" role="note">
          Não foi possível carregar o capital parado: {error}
        </Notice>
      ) : (
        <LoadingBlock label="Carregando capital parado…" />
      )}
    </Card>
  )
}
