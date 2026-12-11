import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import {
  DEFAULT_EXCHANGE_LIST_QUERY,
  EXCHANGE_BOOT_FILTER_LABELS,
  EXCHANGE_RESALE_FILTER_LABELS,
  areExchangeListQueriesEqual,
  type ExchangeBootFilter,
  type ExchangeListQuery,
  type ExchangeResaleFilter,
} from '../../domain/exchanges'
import type { ExchangeListPage, ExchangeSummary, ExchangesService } from '../../exchanges/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon, RefreshIcon } from '../Icons'
import { plural } from '../reservations/reservationFormat'
import { Fact, Notice, Panel, TextField } from '../reservations/reservationUi'
import { formatProfit } from './exchangeFormat'
import type { PendingExchangeController } from './pendingExchangeController'
import { BootBadge, ChainStatusBadge, PendingFlowsPanel, ReadError } from './exchangeUi'

interface ExchangeListViewProps {
  readonly companyId: string
  readonly service: ExchangesService
  readonly controller: PendingExchangeController
  readonly revision: number
  readonly locked: boolean
  readonly query: ExchangeListQuery
  readonly onQueryChange: (query: ExchangeListQuery) => void
  readonly restoreFocusId: string | null
  readonly onOpenExchange: (exchangeId: string) => void
  readonly onCreate: () => void
}

interface ListLoad {
  readonly queryKey: string
  readonly requestKey: string
  readonly data: ExchangeListPage | null
  readonly error: string | null
}

const BOOT_FILTERS = Object.keys(EXCHANGE_BOOT_FILTER_LABELS) as ExchangeBootFilter[]
const RESALE_FILTERS = Object.keys(EXCHANGE_RESALE_FILTER_LABELS) as ExchangeResaleFilter[]

function SelectField<T extends string>({
  id,
  label,
  value,
  options,
  labels,
  onChange,
}: {
  readonly id: string
  readonly label: string
  readonly value: T
  readonly options: readonly T[]
  readonly labels: Record<T, string>
  readonly onChange: (value: T) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        className={FIELD}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {labels[option]}
          </option>
        ))}
      </select>
    </div>
  )
}

function countActiveFilters(query: ExchangeListQuery): number {
  return [
    query.bootFilter !== 'all',
    query.resaleStatus !== 'all',
    query.dateFrom !== '',
    query.dateTo !== '',
  ].filter(Boolean).length
}

function ExchangeRow({
  exchange,
  openRef,
  onOpen,
}: {
  readonly exchange: ExchangeSummary
  readonly openRef?: React.Ref<HTMLButtonElement>
  readonly onOpen: () => void
}) {
  const delivered = exchange.deliveredItemSkus.join(', ')
  const received = exchange.receivedItemSkus.join(', ')
  const title = `Troca de ${formatIsoDatePtBr(exchange.exchangeDate)}`
  return (
    <li className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-center gap-2">
            <BootBadge kind={exchange.bootKind} />
            <ChainStatusBadge status={exchange.resaleStatus} />
          </div>
          <h3 className="mt-1.5 text-sm font-bold break-words text-[var(--hm-text)]">{title}</h3>
          <p className="text-xs break-words text-[var(--hm-text-secondary)]">
            {exchange.counterpartyName ?? 'Contraparte não informada'}
          </p>
          <p className="text-xs break-words text-[var(--hm-text-secondary)]">
            Entrega {delivered || '—'} · recebe {received || '—'}
          </p>
          <p className="text-xs break-words text-[var(--hm-text-secondary)]">
            Origem: {exchange.originAcquisitionTitle ?? 'sem aquisição vinculada (rastreada pela unidade entregue)'}
          </p>
        </div>
        <button
          type="button"
          ref={openRef}
          onClick={onOpen}
          aria-label={`Abrir troca: ${formatIsoDatePtBr(exchange.exchangeDate)} · ${delivered} por ${received}`}
          className={SECONDARY_BUTTON}
        >
          Abrir
        </button>
      </div>
      <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-5">
        <Fact label="Custo de origem" value={formatBrlCents(exchange.originCostBasisTotalCents)} />
        <Fact
          label="Volta recebida"
          value={formatBrlCents(exchange.bootReceivedCents)}
          note={
            exchange.bootEffectiveDate
              ? `Caixa em ${formatIsoDatePtBr(exchange.bootEffectiveDate)}`
              : undefined
          }
        />
        <Fact label="Custo carregado" value={formatBrlCents(exchange.carriedCostBasisTotalCents)} />
        <Fact
          label="Falta recuperar"
          value={formatBrlCents(exchange.remainingCostToRecoverCents)}
          note={`${exchange.resoldUnitCount} de ${exchange.receivedItemCount} revendidas`}
        />
        <Fact
          label="Lucro das revendas"
          value={
            exchange.resoldUnitCount === 0
              ? 'Sem revendas'
              : formatProfit(exchange.accumulatedRealizedProfitCents)
          }
          note="Cada revenda no seu mês"
        />
      </dl>
    </li>
  )
}

export function ExchangeListView({
  companyId,
  service,
  controller,
  revision,
  locked,
  query,
  onQueryChange,
  restoreFocusId,
  onOpenExchange,
  onCreate,
}: ExchangeListViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<ListLoad | null>(null)
  const [draft, setDraft] = useState(query)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const restoreRef = useRef<HTMLButtonElement>(null)
  const pendingFocus = useRef(true)

  const queryKey = JSON.stringify([
    query.bootFilter,
    query.resaleStatus,
    query.dateFrom,
    query.dateTo,
    query.search,
    query.page,
  ])
  const requestKey = `${queryKey}#${reloadToken}#${revision}`

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.listExchanges(companyId, query)
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      if (res.ok && res.data.items.length === 0 && res.data.filteredTotalCount > 0 && query.page > 0) {
        // A página deixou de existir: volta à última válida.
        onQueryChange({
          ...query,
          page: Math.max(0, Math.ceil(res.data.filteredTotalCount / query.limit) - 1),
        })
        return
      }
      setLoad((previous) => ({
        queryKey,
        requestKey,
        data: res.ok ? res.data : previous?.queryKey === queryKey ? previous.data : null,
        error: res.ok ? null : res.message,
      }))
    }
    void run()
    return () => {
      active = false
    }
  }, [companyId, controller, onQueryChange, query, queryKey, requestKey, service])

  // Dados de outro recorte nunca aparecem sob o rótulo do recorte atual.
  const current = load?.queryKey === queryKey ? load : null
  const data = current?.data ?? null
  const refreshing = current === null || current.requestKey !== requestKey
  const error = refreshing ? null : current.error

  useEffect(() => {
    if (data && pendingFocus.current) {
      pendingFocus.current = false
      // `null` é a entrada na seção: não tira o foco de onde a pessoa está.
      const target = restoreFocusId === null ? null : (restoreRef.current ?? headingRef.current)
      target?.focus()
    }
  }, [data, restoreFocusId])

  const reload = () => setReloadToken((previous) => previous + 1)

  function patch(next: Partial<ExchangeListQuery>) {
    setDraft((previous) => ({ ...previous, ...next }))
  }

  function applyFilters(event: FormEvent) {
    event.preventDefault()
    const next = { ...draft, search: draft.search.trim(), page: 0, limit: query.limit }
    if (areExchangeListQueriesEqual(next, query)) {
      reload()
      return
    }
    onQueryChange(next)
  }

  function clearFilters() {
    setDraft(DEFAULT_EXCHANGE_LIST_QUERY)
    onQueryChange(DEFAULT_EXCHANGE_LIST_QUERY)
  }

  const totals = data?.totals
  const active = countActiveFilters(query)
  const hasActiveSearchOrFilters = active > 0 || query.search.trim() !== ''
  const pageCount = data ? Math.max(1, Math.ceil(data.filteredTotalCount / query.limit)) : 1

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-xl font-bold tracking-tight text-[var(--hm-text)] sm:text-2xl"
          >
            Trocas
          </h1>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
            {data
              ? `Data da empresa: ${formatIsoDatePtBr(data.businessDate)} (${data.timezone})`
              : 'A troca não gera receita nem lucro. O lucro aparece na revenda; o caixa só muda com a volta.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={reload} disabled={refreshing} className={SECONDARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" />
            <span>{refreshing && data ? 'Atualizando...' : 'Atualizar'}</span>
          </button>
          <button type="button" onClick={onCreate} disabled={locked} className={PRIMARY_BUTTON}>
            <PlusIcon className="h-4 w-4 shrink-0" />
            <span>Nova troca</span>
          </button>
        </div>
      </div>

      {totals ? (
        <section aria-labelledby="titulo-totais-trocas" className="hm-surface rounded-2xl p-4 sm:p-5">
          <h2 id="titulo-totais-trocas" className="text-base font-bold text-[var(--hm-text)]">
            Totais do recorte
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            Somam {plural(totals.totalCount, 'troca', 'trocas')} · {totals.withBootCount} com volta,{' '}
            {totals.withoutBootCount} sem volta.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div>
              <h3 className="text-xs font-semibold text-[var(--hm-text-secondary)]">Custo e caixa</h3>
              <dl className="mt-2 grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-1">
                <Fact label="Custo de origem" value={formatBrlCents(totals.originCostBasisTotalCents)} />
                <Fact
                  label="Volta recebida (caixa)"
                  value={formatBrlCents(totals.bootReceivedTotalCents)}
                />
                <Fact
                  label="Custo carregado"
                  value={formatBrlCents(totals.carriedCostBasisTotalCents)}
                />
              </dl>
            </div>
            <div>
              <h3 className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                Valores atribuídos (conferência)
              </h3>
              <dl className="mt-2 grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-1">
                <Fact label="Entregues" value={formatBrlCents(totals.deliveredAgreedTotalCents)} />
                <Fact label="Recebidas" value={formatBrlCents(totals.receivedAgreedTotalCents)} />
              </dl>
            </div>
            <div>
              <h3 className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                Revendas (lucro no mês de cada uma)
              </h3>
              <dl className="mt-2 grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-1">
                <Fact
                  label="Lucro acumulado"
                  value={formatBrlCents(totals.accumulatedRealizedProfitTotalCents)}
                />
                <Fact
                  label="Situação"
                  value={`${totals.inStockCount} em estoque`}
                  note={`${totals.partiallyResoldCount} parciais · ${totals.fullyResoldCount} totalmente revendidas · ${totals.exitedNonSaleCount} com outra saída`}
                />
              </dl>
            </div>
          </div>
        </section>
      ) : null}

      <form
        onSubmit={applyFilters}
        aria-label="Filtrar trocas"
        className="hm-surface flex flex-col gap-3 rounded-2xl p-4 sm:p-5"
      >
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto_auto]">
          <TextField
            id="exchange-search"
            label="Buscar troca"
            type="search"
            value={draft.search}
            onChange={(search) => patch({ search })}
            placeholder="SKU ou contraparte"
          />
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls="exchange-filters"
            onClick={() => setFiltersOpen((open) => !open)}
            className={SECONDARY_BUTTON}
          >
            {filtersOpen ? 'Ocultar filtros' : 'Mais filtros'}
            {active > 0 ? ` (${active})` : ''}
          </button>
          <button type="submit" className={SECONDARY_BUTTON}>
            Aplicar
          </button>
        </div>
        <div
          id="exchange-filters"
          hidden={!filtersOpen}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          <SelectField
            id="exchange-filter-boot"
            label="Volta"
            value={draft.bootFilter}
            options={BOOT_FILTERS}
            labels={EXCHANGE_BOOT_FILTER_LABELS}
            onChange={(bootFilter) => patch({ bootFilter })}
          />
          <SelectField
            id="exchange-filter-resale"
            label="Desfecho das recebidas"
            value={draft.resaleStatus}
            options={RESALE_FILTERS}
            labels={EXCHANGE_RESALE_FILTER_LABELS}
            onChange={(resaleStatus) => patch({ resaleStatus })}
          />
          <TextField
            id="exchange-filter-from"
            label="Troca a partir de"
            type="date"
            value={draft.dateFrom}
            onChange={(dateFrom) => patch({ dateFrom })}
          />
          <TextField
            id="exchange-filter-to"
            label="Troca até"
            type="date"
            value={draft.dateTo}
            onChange={(dateTo) => patch({ dateTo })}
          />
        </div>
      </form>

      {!data && !error ? (
        <p role="status" className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
          Carregando trocas...
        </p>
      ) : null}

      {error ? (
        <ReadError
          title={
            data
              ? 'Não foi possível atualizar. Os dados abaixo são da última consulta.'
              : 'Não foi possível carregar as trocas'
          }
          message={error}
          onRetry={reload}
        />
      ) : null}

      {data ? (
        <Panel id="titulo-lista-trocas" title="Trocas">
          {data.items.length === 0 ? (
            !hasActiveSearchOrFilters && data.totals.totalCount === 0 ? (
              <Notice>
                Nenhuma troca registrada. Use "Nova troca" para entregar unidades do estoque e
                receber outras, com ou sem volta em dinheiro.
              </Notice>
            ) : (
              <div className="flex flex-col items-start gap-3">
                <Notice>Nenhuma troca neste recorte de busca e filtros.</Notice>
                <button type="button" onClick={clearFilters} className={SECONDARY_BUTTON}>
                  Limpar filtros
                </button>
              </div>
            )
          ) : (
            <>
              <p className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
                Exibindo {data.offset + 1}–{data.offset + data.items.length} de{' '}
                {plural(data.filteredTotalCount, 'troca', 'trocas')}
              </p>
              <ul className="flex flex-col gap-2.5">
                {data.items.map((exchange) => (
                  <ExchangeRow
                    key={exchange.id}
                    exchange={exchange}
                    openRef={exchange.id === restoreFocusId ? restoreRef : undefined}
                    onOpen={() => onOpenExchange(exchange.id)}
                  />
                ))}
              </ul>
            </>
          )}

          {query.page > 0 || data.hasMore ? (
            <nav aria-label="Paginação de trocas" className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={query.page === 0}
                onClick={() => onQueryChange({ ...query, page: query.page - 1 })}
                className={SECONDARY_BUTTON}
              >
                <ChevronLeftIcon className="h-4 w-4 shrink-0" />
                <span>Anterior</span>
              </button>
              <span className="text-xs font-semibold tabular-nums text-[var(--hm-text-secondary)]">
                Página {query.page + 1} de {pageCount}
              </span>
              <button
                type="button"
                disabled={!data.hasMore}
                onClick={() => onQueryChange({ ...query, page: query.page + 1 })}
                className={SECONDARY_BUTTON}
              >
                <span>Próxima</span>
                <ChevronRightIcon className="h-4 w-4 shrink-0" />
              </button>
            </nav>
          ) : null}
        </Panel>
      ) : null}

      <PendingFlowsPanel />
    </div>
  )
}
