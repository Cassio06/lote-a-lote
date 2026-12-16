/**
 * Painel de Inteligência · rankings (BI-02): consulta, sete rankings, detalhe do cálculo do grupo
 * escolhido e qualidade da cobertura. Consome somente `Bi02AnalyticsService` (`bi-02-contract.v1`)
 * e apresenta o que o contrato devolveu; nenhuma regra de negócio é recalculada aqui.
 *
 * Montagem prevista pelo integrador:
 *   <Bi02RankingsPanel companyId userId service={bi02Service} businessDate onSessionExpired />
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  BI02_GROUP_BY_LABELS,
  type Bi02AnalyticsService,
  type Bi02GroupAnalytics,
  type Bi02RankingMetric,
  type Bi02RankingQuery,
  type Bi02RankingsResponse,
} from '../../../analytics'
import { ITEM_CONDITION_LABELS } from '../../../domain/acquisitions'
import { SALE_CHANNEL_LABELS } from '../../../domain/sales'
import { ReadError } from '../../exchanges/exchangeUi'
import { SECONDARY_BUTTON } from '../../finance/financeStyles'
import { RefreshIcon } from '../../Icons'
import { SMALL_TEXT } from '../analyticsStyles'
import { Card, EmptyNote, Notice, StateBadge, TagList } from '../analyticsUi'
import { CoveragePanel } from './CoveragePanel'
import { GroupDetail } from './GroupDetail'
import { RankingTable } from './RankingTable'
import { RankingsControls } from './RankingsControls'
import {
  BASE_TAGS,
  RANKING_DEFINITIONS,
  RANKING_ORDER,
  RANKING_SOURCES,
  coverageTag,
  createDefaultBi02Query,
  describeRankingsWindow,
  formatCount,
  rankingsWindowPresets,
} from './rankingsModel'

export interface Bi02RankingsViewState {
  readonly query: Bi02RankingQuery
  readonly metric: Bi02RankingMetric
  readonly selectedGroupKey: string | null
}

export interface Bi02RankingsPanelProps {
  readonly companyId: string
  /** Identificador do usuário autenticado: a troca de usuário ou empresa reinicia o painel. */
  readonly userId?: string
  readonly service: Bi02AnalyticsService | null
  /** Data de negócio da empresa (`YYYY-MM-DD`); define a janela padrão (últimos 30 dias). */
  readonly businessDate: string
  readonly initialQuery?: Bi02RankingQuery
  readonly initialMetric?: Bi02RankingMetric
  /** Informa consulta, ranking e grupo escolhidos a cada mudança, para restaurá-los na volta. */
  readonly onViewChange?: (view: Bi02RankingsViewState) => void
  /** Categorias e marcas oferecidas nos filtros, além das reveladas pelos grupos já carregados. */
  readonly categoryOptions?: readonly string[]
  readonly brandOptions?: readonly string[]
  readonly onSessionExpired: () => void
}

const FALLBACK_SESSION_USER_SCOPE = '__session__'

export function Bi02RankingsPanel({ service, ...props }: Bi02RankingsPanelProps) {
  if (!service) {
    return (
      <p role="alert" className="hm-surface mx-auto rounded-2xl p-6 text-sm">
        O serviço de rankings não está disponível neste ambiente.
      </p>
    )
  }
  const effectiveUserId = props.userId?.trim() || FALLBACK_SESSION_USER_SCOPE
  return <RankingsWorkspace key={`${effectiveUserId}:${props.companyId}`} service={service} {...props} />
}

interface Load {
  readonly requestKey: string
  readonly response: Bi02RankingsResponse | null
  readonly error: string | null
}

interface Catalog {
  readonly categories: ReadonlySet<string>
  readonly brands: ReadonlySet<string>
}

function RankingsWorkspace({
  companyId,
  service,
  businessDate,
  initialQuery,
  initialMetric = 'volume',
  onViewChange,
  categoryOptions = [],
  brandOptions = [],
  onSessionExpired,
}: Bi02RankingsPanelProps & { readonly service: Bi02AnalyticsService }) {
  const [query, setQuery] = useState<Bi02RankingQuery>(() => initialQuery ?? createDefaultBi02Query(businessDate))
  const [metric, setMetric] = useState<Bi02RankingMetric>(initialMetric)
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<Load | null>(null)
  const [catalog, setCatalog] = useState<Catalog>({ categories: new Set(), brands: new Set() })
  const detailHeadingRef = useRef<HTMLHeadingElement>(null)
  const idBase = useId()

  const requestKey = `${companyId}|${JSON.stringify(query)}|${reloadToken}`

  useEffect(() => {
    const request = new AbortController()
    void (async () => {
      const result = await service.queryRankings(companyId, query, request.signal)
      if (request.signal.aborted) return
      if (!result.ok && result.code === 'session_expired') {
        onSessionExpired()
        return
      }
      if (result.ok && result.data.available) {
        const { groups } = result.data
        const dimension = result.data.scope.groupBy
        if (dimension === 'category' || dimension === 'brand') {
          setCatalog((previous) => {
            const categories = new Set(previous.categories)
            const brands = new Set(previous.brands)
            for (const group of groups) {
              if (group.classification !== 'explicit') continue
              ;(dimension === 'category' ? categories : brands).add(group.groupLabel)
            }
            return { categories, brands }
          })
        }
      }
      setLoad((previous) => ({
        requestKey,
        response: result.ok ? result.data : (previous?.response ?? null),
        error: result.ok ? null : result.message,
      }))
    })()
    return () => {
      request.abort()
    }
  }, [companyId, onSessionExpired, query, requestKey, service])

  useEffect(() => {
    onViewChange?.({ query, metric, selectedGroupKey: pickedKey })
  }, [metric, onViewChange, pickedKey, query])

  const retry = useCallback(() => setReloadToken((previous) => previous + 1), [])
  const applyQuery = useCallback((next: Bi02RankingQuery) => {
    setQuery(next)
    setPickedKey(null)
  }, [])

  const presets = useMemo(() => rankingsWindowPresets(businessDate), [businessDate])
  const categories = useMemo(() => Array.from(new Set([...categoryOptions, ...catalog.categories])), [categoryOptions, catalog.categories])
  const brands = useMemo(() => Array.from(new Set([...brandOptions, ...catalog.brands])), [brandOptions, catalog.brands])

  const response = load?.response ?? null
  const loading = load === null || load.requestKey !== requestKey
  const error = loading ? null : load.error
  const refreshing = loading && response !== null
  const report = response?.available ? response : null
  const reconciled = response && !response.available ? response : null

  const groupMap = useMemo<ReadonlyMap<string, Bi02GroupAnalytics>>(
    () => new Map(report?.groups.map((group) => [group.groupKey, group]) ?? []),
    [report],
  )
  const ranking = report?.rankings[metric] ?? null
  const definition = RANKING_DEFINITIONS[metric]

  const defaultKey = ranking?.ranked[0]?.groupKey ?? ranking?.unranked[0]?.groupKey ?? report?.groups[0]?.groupKey ?? null
  const selectedKey = pickedKey && groupMap.has(pickedKey) ? pickedKey : defaultKey
  const selectedGroup = selectedKey ? (groupMap.get(selectedKey) ?? null) : null

  function selectGroup(key: string) {
    setPickedKey(key)
    window.requestAnimationFrame(() => detailHeadingRef.current?.focus())
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = RANKING_ORDER.length - 1
    let next: number
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = index === last ? 0 : index + 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = index === 0 ? last : index - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    else return
    event.preventDefault()
    const target = RANKING_ORDER[next]
    if (!target) return
    setMetric(target)
    document.getElementById(`${idBase}-tab-${target}`)?.focus()
  }

  const windowLabel = report ? describeRankingsWindow(report.scope.startDate, report.scope.endDate) : ''
  const scopeFilters = report
    ? [
        report.scope.filters.category ? `categoria ${report.scope.filters.category}` : null,
        report.scope.filters.brand ? `marca ${report.scope.filters.brand}` : null,
        report.scope.filters.condition !== 'all' ? `condição ${ITEM_CONDITION_LABELS[report.scope.filters.condition]}` : null,
        report.scope.filters.salesChannel !== 'all' ? `canal ${SALE_CHANNEL_LABELS[report.scope.filters.salesChannel]}` : null,
      ].filter((item): item is string => item !== null)
    : []

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--hm-text)]">Inteligência · rankings</h1>
          <p className="mt-0.5 text-sm text-[var(--hm-text-secondary)]">
            Quais grupos mais vendem, giram, rendem e lucram. Cada ranking diz a unidade, a base de cálculo e a amostra que o
            sustenta; o caixa fica separado do lucro.
          </p>
        </div>
        <button type="button" onClick={retry} disabled={loading} className={SECONDARY_BUTTON}>
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>{refreshing ? 'Atualizando…' : 'Atualizar'}</span>
        </button>
      </div>

      <RankingsControls
        query={query}
        presets={presets}
        categoryOptions={categories}
        brandOptions={brands}
        busy={loading}
        onApply={applyQuery}
      />

      {!response && loading ? (
        <p role="status" className="text-sm font-semibold text-[var(--hm-text-secondary)]">
          Carregando os rankings…
        </p>
      ) : null}

      {error ? (
        <ReadError
          title={
            response
              ? 'Não foi possível atualizar. Os números abaixo são da última consulta.'
              : 'Não foi possível carregar os rankings'
          }
          message={error}
          onRetry={retry}
        />
      ) : null}

      {refreshing ? (
        <p role="status" className="hm-badge-action rounded-xl p-3 text-sm">
          Consultando o novo recorte. Até terminar, os números abaixo ainda são da consulta anterior.
        </p>
      ) : null}

      {reconciled ? (
        <Card
          id="titulo-bi02-conciliada"
          title="Rankings conciliados indisponíveis"
          description="A visão conjunta está disponível por produto."
        >
          <Notice tone="attention" role="note">
            <strong>Nenhum ranking foi calculado.</strong> Escolha Produto em Agrupar por e aplique a consulta.
          </Notice>
        </Card>
      ) : null}

      {report ? (
        <div aria-busy={refreshing} className="flex min-w-0 flex-col gap-5">
          {report.retrieval?.truncated ? (
            <Notice tone="attention" role="note">
              A consulta atingiu o limite de leitura. Os números e as posições abaixo consideram apenas os registros
              carregados. Reduza o período para consultar um recorte menor.
            </Notice>
          ) : null}
          <section
            aria-label="Resumo do recorte"
            className="hm-surface flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl p-4"
          >
            <p className="text-sm text-[var(--hm-text)]">
              <strong>{windowLabel}</strong> · {RANKING_SOURCES[report.scope.source]} · por{' '}
              {BI02_GROUP_BY_LABELS[report.scope.groupBy].toLowerCase()} ·{' '}
              {scopeFilters.length > 0 ? `filtros: ${scopeFilters.join(', ')}` : 'sem filtros'} · amostra mínima{' '}
              {formatCount(report.scope.minSample)} · {formatCount(report.groups.length)} grupo(s)
            </p>
            <StateBadge tag={coverageTag(report.coverage)} />
          </section>

          <Card
            id="titulo-bi02-rankings"
            title="Rankings"
            description="Escolha o ranking. Cada um tem unidade, base e regra de amostra próprias."
          >
            <div role="tablist" aria-label="Rankings" className="flex min-w-0 flex-wrap gap-1.5">
              {RANKING_ORDER.map((key, index) => {
                const selected = key === metric
                return (
                  <button
                    key={key}
                    id={`${idBase}-tab-${key}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`${idBase}-panel`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setMetric(key)}
                    onKeyDown={(event) => onTabKeyDown(event, index)}
                    className={`${SECONDARY_BUTTON} ${selected ? 'ring-2 ring-[var(--hm-focus,currentColor)]' : ''}`}
                    data-selected={selected}
                  >
                    {RANKING_DEFINITIONS[key].tabLabel}
                  </button>
                )
              })}
            </div>

            <div
              id={`${idBase}-panel`}
              role="tabpanel"
              aria-labelledby={`${idBase}-tab-${metric}`}
              className="flex min-w-0 flex-col gap-4"
            >
              <div className="flex min-w-0 flex-col gap-2">
                <p className="text-sm text-[var(--hm-text)]">{definition.description}</p>
                <TagList tags={[BASE_TAGS[definition.base]]} label="Base do ranking" />
                <dl className="grid grid-cols-1 gap-2 text-xs text-[var(--hm-text-secondary)] min-[560px]:grid-cols-3">
                  <div className="min-w-0">
                    <dt className="font-semibold">Unidade</dt>
                    <dd className="break-words">{definition.unit}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="font-semibold">Base</dt>
                    <dd className="break-words">
                      {definition.baseLabel}. {definition.baseNote}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="font-semibold">Amostra mínima</dt>
                    <dd className="break-words">
                      {definition.sampleRule === 'applies'
                        ? `Grupos com menos de ${formatCount(report.scope.minSample)} unidade(s) elegível(is) ficam fora do ranking, com a amostra visível.`
                        : 'Não se aplica: o filtro não retira unidades do volume nem do lucro total.'}
                    </dd>
                  </div>
                </dl>
                {report.scope.source === 'reconciled' && (metric === 'turnover' || metric === 'sell_through') ? (
                  <Notice tone="action" role="note">Este ranking considera apenas a operação.</Notice>
                ) : null}
                {ranking?.coverage.verified ? null : (
                  <Notice tone="attention" role="note">
                    A cobertura do recorte não está verificada: totais aparecem como parciais, razões e sell-through ficam
                    indisponíveis, e os grupos afetados saem da ordenação com o motivo.
                  </Notice>
                )}
              </div>

              {report.groups.length === 0 ? (
                <EmptyNote>Nenhum grupo no recorte consultado. Amplie a janela ou remova filtros.</EmptyNote>
              ) : ranking ? (
                <RankingTable ranking={ranking} groups={groupMap} selectedKey={selectedKey} onSelect={selectGroup} />
              ) : null}
            </div>
          </Card>

          <Card
            id="titulo-bi02-detalhe"
            title="Detalhe do cálculo"
            description="Como cada número do grupo escolhido foi obtido, com a base, a amostra, as exclusões e as origens."
          >
            {selectedGroup ? (
              <GroupDetail group={selectedGroup} headingRef={detailHeadingRef} windowLabel={windowLabel} />
            ) : (
              <EmptyNote>Escolha um grupo em “Cálculo” para ver como cada número foi obtido.</EmptyNote>
            )}
          </Card>

          <CoveragePanel report={report} groups={groupMap} />
          <p className={SMALL_TEXT}>
            Os rankings usam <strong>mês de referência</strong> para o lucro total e <strong>coorte de vendas</strong> para médias,
            margem e ROI. O caixa líquido atribuído aparece em uma seção própria no detalhe.
          </p>
        </div>
      ) : null}
    </div>
  )
}
