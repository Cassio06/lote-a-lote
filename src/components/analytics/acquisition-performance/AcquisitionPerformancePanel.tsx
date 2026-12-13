/**
 * Desempenho das aquisições (BI-03). Consome somente `Bi03AnalyticsService` (`bi-03-contract.v1`)
 * e apresenta o que o contrato devolveu; nenhum valor em dinheiro nem completude é recalculado aqui.
 *
 * Montagem: ver `MONTAGEM.md`.
 */
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import type {
  AnalyticsErrorCode,
  AnalyticsResult,
  Bi03AnalyticsService,
  Bi03PerformanceReport,
  Bi03Query,
  Bi03RankingMetric,
} from '../../../analytics'
import { ACQUISITION_TYPE_LABELS } from '../../../domain/acquisitions'
import { ReadError } from '../../exchanges/exchangeUi'
import { SECONDARY_BUTTON } from '../../finance/financeStyles'
import { RefreshIcon } from '../../Icons'
import { EmptyNote, Notice } from '../analyticsUi'
import { DataQualityPanel } from './DataQualityPanel'
import { InProgressView } from './InProgressView'
import { LotDetail } from './LotDetail'
import { PerformanceFilters } from './PerformanceFilters'
import { DATASET_COMPLETENESS_LABELS, formatDate, plural } from './performanceModel'
import { TabList } from './performanceUi'
import { RankingsView } from './RankingsView'

export type Bi03PerformanceSection = 'rankings' | 'in_progress'

/** O que a tela deixa para o chamador restaurar na volta (depois de abrir a aquisição, por exemplo). */
export interface Bi03PerformanceViewState {
  /** `userId:companyId` em que a visão foi criada; outro escopo a ignora. */
  readonly scopeKey: string
  readonly query: Bi03Query
  readonly section: Bi03PerformanceSection
  readonly metric: Bi03RankingMetric
  readonly selectedAcquisitionId: string | null
}

export interface Bi03AcquisitionPerformancePanelProps {
  readonly companyId: string
  readonly userId: string
  readonly service: Bi03AnalyticsService | null
  readonly onSessionExpired: () => void
  /** Abre o detalhe da aquisição no App. Sem o callback, o botão não aparece. */
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly initialView?: Bi03PerformanceViewState
  readonly onViewChange?: (view: Bi03PerformanceViewState) => void
}

export function Bi03AcquisitionPerformancePanel({ service, ...props }: Bi03AcquisitionPerformancePanelProps) {
  if (!service) {
    return (
      <p role="alert" className="hm-surface mx-auto rounded-2xl p-6 text-sm">
        O desempenho das aquisições não está disponível neste ambiente.
      </p>
    )
  }
  const scopeKey = `${props.userId}:${props.companyId}`
  // A chave reinicia consulta, seleção e ficha a cada troca de usuário ou empresa.
  return <Workspace key={scopeKey} scopeKey={scopeKey} service={service} {...props} />
}

interface Load {
  readonly service: Bi03AnalyticsService
  readonly requestKey: string
  readonly report: Bi03PerformanceReport | null
  readonly error: { readonly code: AnalyticsErrorCode; readonly message: string } | null
}

const UNEXPECTED: AnalyticsResult<Bi03PerformanceReport> = {
  ok: false,
  code: 'unknown',
  message: 'Não foi possível consultar o desempenho das aquisições.',
}

function describeScope(report: Bi03PerformanceReport): string {
  const { acquiredFrom, acquiredTo, acquisitionTypes, acquisitionIds } = report.scope
  const period =
    acquiredFrom && acquiredTo
      ? `adquiridas de ${formatDate(acquiredFrom)} a ${formatDate(acquiredTo)}`
      : acquiredFrom
        ? `adquiridas a partir de ${formatDate(acquiredFrom)}`
        : acquiredTo
          ? `adquiridas até ${formatDate(acquiredTo)}`
          : 'todas as datas de aquisição'
  const types =
    acquisitionTypes.length > 0 ? acquisitionTypes.map((type) => ACQUISITION_TYPE_LABELS[type]).join(', ') : 'todos os tipos'
  const ids = acquisitionIds.length > 0 ? ` · ${plural(acquisitionIds.length, 'aquisição escolhida', 'aquisições escolhidas')}` : ''
  return `${period} · ${types}${ids}`
}

function Workspace({
  scopeKey,
  companyId,
  service,
  onSessionExpired,
  onOpenAcquisition,
  initialView,
  onViewChange,
}: Omit<Bi03AcquisitionPerformancePanelProps, 'service'> & {
  readonly service: Bi03AnalyticsService
  readonly scopeKey: string
}) {
  const restored = initialView?.scopeKey === scopeKey ? initialView : undefined
  const [query, setQuery] = useState<Bi03Query>(restored?.query ?? {})
  const [section, setSection] = useState<Bi03PerformanceSection>(restored?.section ?? 'rankings')
  const [metric, setMetric] = useState<Bi03RankingMetric>(restored?.metric ?? 'realizedProfit')
  const [selectedId, setSelectedId] = useState<string | null>(restored?.selectedAcquisitionId ?? null)
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<Load | null>(null)
  const idBase = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const lotListRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLButtonElement | null>(null)
  const sessionReported = useRef(false)
  const onSessionExpiredRef = useRef(onSessionExpired)

  useEffect(() => {
    onSessionExpiredRef.current = onSessionExpired
  }, [onSessionExpired])

  const requestKey = `${JSON.stringify(query)}|${reloadToken}`

  useEffect(() => {
    let active = true
    void (async () => {
      let result: AnalyticsResult<Bi03PerformanceReport>
      try {
        result = await service.queryPerformance(companyId, query)
      } catch {
        result = UNEXPECTED
      }
      // Resposta de uma consulta, serviço ou escopo que já não é o atual: descartada.
      if (!active) return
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
      active = false
    }
  }, [companyId, query, requestKey, service])

  useEffect(() => {
    onViewChange?.({ scopeKey, query, section, metric, selectedAcquisitionId: selectedId })
  }, [metric, onViewChange, query, scopeKey, section, selectedId])

  const retry = useCallback(() => setReloadToken((previous) => previous + 1), [])
  const applyQuery = useCallback((next: Bi03Query) => {
    setQuery(next)
    setSelectedId(null)
  }, [])

  const current = load?.service === service ? load : null
  const loading = current === null || current.requestKey !== requestKey
  const report = current?.report ?? null
  const error = loading ? null : current.error
  const refreshing = loading && report !== null
  const selected = selectedId ? (report?.lots.find((lot) => lot.acquisitionId === selectedId) ?? null) : null
  const hasSelectedLot = selected !== null

  useEffect(() => {
    if (hasSelectedLot) headingRef.current?.focus()
  }, [hasSelectedLot, selectedId])

  function openLot(acquisitionId: string, event?: MouseEvent<HTMLButtonElement>) {
    openerRef.current = event?.currentTarget ?? null
    setSelectedId(acquisitionId)
  }

  function closeLot() {
    const opener = openerRef.current?.isConnected
      ? openerRef.current
      : Array.from(lotListRef.current?.querySelectorAll<HTMLElement>('[data-open-lot]') ?? [])
          .filter((element) => element.dataset.openLot === selectedId)
          .map((element) => element instanceof HTMLButtonElement
            ? element
            : element.closest('tr')?.querySelector<HTMLButtonElement>('button.hm-table-open'))
          .find(Boolean)
    setSelectedId(null)
    window.requestAnimationFrame(() => opener?.focus())
  }

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--hm-text)]">Desempenho das aquisições</h1>
          <p className="mt-0.5 text-sm text-[var(--hm-text-secondary)]">
            Quanto cada compra já rendeu e recuperou. Lucro segue o mês de referência; recuperação segue o caixa nas datas efetivas.
          </p>
        </div>
        <button type="button" onClick={retry} disabled={loading} className={SECONDARY_BUTTON}>
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>{refreshing ? 'Atualizando…' : 'Atualizar'}</span>
        </button>
      </div>

      <PerformanceFilters query={query} busy={loading} onApply={applyQuery} />

      {!report && loading ? (
        <p role="status" className="text-sm font-semibold text-[var(--hm-text-secondary)]">
          Carregando o desempenho das aquisições…
        </p>
      ) : null}

      {error ? (
        <ReadError
          title={
            report
              ? 'Não foi possível atualizar. Os números abaixo são da última consulta.'
              : error.code === 'session_expired'
                ? 'Sua sessão expirou'
                : 'Não foi possível carregar o desempenho das aquisições'
          }
          message={error.message}
          onRetry={retry}
        />
      ) : null}

      {refreshing ? (
        <p role="status" className="hm-badge-action rounded-xl p-3 text-sm">
          Consultando o novo recorte. Até terminar, os números abaixo ainda são da consulta anterior.
        </p>
      ) : null}

      {report ? (
        <div aria-busy={refreshing} className="flex min-w-0 flex-col gap-5">
          <section aria-label="Resumo do recorte" className="hm-surface min-w-0 rounded-2xl p-4">
            <p className="text-sm break-words text-[var(--hm-text)]">
              <strong>Até {formatDate(report.businessDate)}</strong> ({report.timezone}) · {describeScope(report)} ·{' '}
              {plural(report.lots.length, 'aquisição', 'aquisições')}
              {report.outOfScopeAcquisitionCount > 0 ? ` · ${report.outOfScopeAcquisitionCount} fora do recorte` : ''} ·{' '}
              {DATASET_COMPLETENESS_LABELS[report.datasetCompleteness]}
            </p>
          </section>

          {report.datasetCompleteness !== 'complete' ? (
            <Notice tone="attention" role="note">
              A leitura não comprova que todos os registros vieram. Os valores abaixo são apenas os conhecidos, e nenhuma aquisição
              entra nos rankings.
            </Notice>
          ) : null}

          {selected ? (
            <LotDetail
              lot={selected}
              report={report}
              headingRef={headingRef}
              onClose={closeLot}
              onOpenAcquisition={onOpenAcquisition}
            />
          ) : null}

          {/* A lista fica montada, só escondida, para o foco voltar ao botão que abriu a ficha. */}
          <div ref={lotListRef} hidden={selected !== null} className="flex min-w-0 flex-col gap-4">
            {report.lots.length === 0 ? (
              <EmptyNote>Nenhuma aquisição no recorte consultado. Amplie as datas ou limpe o filtro.</EmptyNote>
            ) : (
              <>
                <TabList
                  idBase={idBase}
                  label="Visões de desempenho"
                  options={[
                    { value: 'rankings', label: `Rankings definitivos (${report.closedAcquisitionIds.length} encerradas)` },
                    { value: 'in_progress', label: `Em andamento (${report.inProgressAcquisitionIds.length})` },
                  ]}
                  value={section}
                  onChange={setSection}
                />
                <div id={`${idBase}-panel`} role="tabpanel" aria-labelledby={`${idBase}-tab-${section}`} className="min-w-0">
                  {section === 'rankings' ? (
                    <RankingsView report={report} metric={metric} onMetricChange={setMetric} onOpenLot={openLot} />
                  ) : (
                    <InProgressView report={report} onOpenLot={openLot} />
                  )}
                </div>
              </>
            )}
          </div>

          <DataQualityPanel report={report} />
        </div>
      ) : null}
    </div>
  )
}
