import { FilterBar, type FilterChip } from '../ui/FilterBar'
import { InfoHint } from '../ui/InfoHint'
import { StatStrip } from '../ui/StatStrip'
import { PageHeader } from '../layout/PageHeader'
import { DataTable, type DataColumn } from '../ui/DataTable'
import { RecordValue } from '../reservations/RecordValue'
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
import { Notice, TextField } from '../reservations/reservationUi'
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

function recordColumns(showResaleProfit: boolean): DataColumn<ExchangeSummary>[] {
  const columns: DataColumn<ExchangeSummary>[] = [
    { label: 'Outra parte da troca', cell: (exchange) => (
      <div id={`exchange-row-${exchange.id}`}>
        <RecordValue note={`Troca de ${formatIsoDatePtBr(exchange.exchangeDate)}`}>
          {exchange.counterpartyName ?? 'Outra parte não informada'}
        </RecordValue>
      </div>
    ) },
    { label: 'Itens', cell: (exchange) => {
      const delivered = exchange.deliveredItemSkus.join(', ')
      const received = exchange.receivedItemSkus.join(', ')
      return (
        <RecordValue note={`Origem: ${exchange.originAcquisitionTitle ?? 'sem aquisição vinculada (rastreada pela unidade entregue)'}`}>
          {delivered ? `Entrega ${delivered}` : 'Entrega —'} · {received ? `recebe ${received}` : 'recebe —'}
        </RecordValue>
      )
    } },
    { label: 'Situação', cell: (exchange) => (
      <div className="flex flex-wrap gap-1">
        <BootBadge kind={exchange.bootKind} />
        <ChainStatusBadge status={exchange.resaleStatus} />
      </div>
    ) },
    { label: 'Custo de origem', numeric: true, cell: (exchange) => <RecordValue>{formatBrlCents(exchange.originCostBasisTotalCents)}</RecordValue> },
    { label: 'Volta recebida', numeric: true, cell: (exchange) => (
      <RecordValue note={exchange.bootEffectiveDate ? `Caixa em ${formatIsoDatePtBr(exchange.bootEffectiveDate)}` : undefined}>
        {formatBrlCents(exchange.bootReceivedCents)}
      </RecordValue>
    ) },
    { label: 'Custo carregado', numeric: true, cell: (exchange) => <RecordValue>{formatBrlCents(exchange.carriedCostBasisTotalCents)}</RecordValue> },
    { label: 'Falta recuperar', numeric: true, cell: (exchange) => (
      <RecordValue note={`${exchange.resoldUnitCount} de ${exchange.receivedItemCount} revendidas`}>
        {formatBrlCents(exchange.remainingCostToRecoverCents)}
      </RecordValue>
    ) },
    { label: 'Lucro das revendas', numeric: true, cell: (exchange) => (
      <RecordValue note="Cada revenda no seu mês">
        {exchange.resoldUnitCount === 0 ? 'Sem revendas' : formatProfit(exchange.accumulatedRealizedProfitCents)}
      </RecordValue>
    ) },
  ]
  return showResaleProfit ? columns : columns.filter(({ label }) => label !== 'Lucro das revendas')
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
  const headingRef = useRef<HTMLHeadingElement>(null)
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
      if (restoreFocusId === null) return
      const cell = document.getElementById(`exchange-row-${restoreFocusId}`)?.parentElement
      const rowButton = cell?.querySelector<HTMLButtonElement>('button.hm-table-open')
      const target = rowButton ?? headingRef.current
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

  function removeFilter(id: string) {
    const key = id as 'bootFilter' | 'resaleStatus' | 'dateFrom' | 'dateTo' | 'search'
    patch({ [key]: DEFAULT_EXCHANGE_LIST_QUERY[key] })
    onQueryChange({ ...query, [key]: DEFAULT_EXCHANGE_LIST_QUERY[key], page: 0 })
  }

  const chips: FilterChip[] = []
  if (query.search) chips.push({ id: 'search', label: `Busca: ${query.search}` })
  if (query.bootFilter !== 'all') chips.push({ id: 'bootFilter', label: `Volta: ${EXCHANGE_BOOT_FILTER_LABELS[query.bootFilter]}` })
  if (query.resaleStatus !== 'all') chips.push({ id: 'resaleStatus', label: `Desfecho das recebidas: ${EXCHANGE_RESALE_FILTER_LABELS[query.resaleStatus]}` })
  if (query.dateFrom !== '') chips.push({ id: 'dateFrom', label: `Troca a partir de: ${formatIsoDatePtBr(query.dateFrom)}` })
  if (query.dateTo !== '') chips.push({ id: 'dateTo', label: `Troca até: ${formatIsoDatePtBr(query.dateTo)}` })

  const totals = data?.totals
  const pageCount = data ? Math.max(1, Math.ceil(data.filteredTotalCount / query.limit)) : 1

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Trocas"
        headingRef={headingRef}
        context={data ? `Data da empresa: ${formatIsoDatePtBr(data.businessDate)} (${data.timezone})` : undefined}
        hint={<InfoHint label="Sobre trocas">A troca não gera receita nem lucro. O lucro aparece na revenda e o caixa só muda com a volta. A busca aceita SKU ou nome da outra parte.</InfoHint>}
        actions={<>
          <button type="button" onClick={reload} disabled={refreshing} className={SECONDARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" />
            <span>{refreshing && data ? 'Atualizando...' : 'Atualizar'}</span>
          </button>
          <button type="button" onClick={onCreate} disabled={locked} className={PRIMARY_BUTTON}>
            <PlusIcon className="h-4 w-4 shrink-0" />
            <span>Nova troca</span>
          </button>
        </>}
      />

      {totals ? (
        <section aria-label="Totais do recorte">
          <div className="hm-hint-heading flex items-center gap-1 text-sm font-semibold">
            Totais do recorte
            <InfoHint label="Sobre os totais de trocas">
              Somam {plural(totals.totalCount, 'troca', 'trocas')} · {totals.withBootCount} com volta,{' '}
                {totals.withoutBootCount} sem volta.
              Os valores combinados servem para conferência. O lucro entra no mês de cada revenda.
            </InfoHint>
          </div>
          <div className="grid min-w-0 gap-2 xl:grid-cols-[3fr_4fr]">
            <StatStrip items={[
              { label: 'Custo de origem', value: formatBrlCents(totals.originCostBasisTotalCents, 'Sem dado') },
              { label: 'Volta recebida (caixa)', value: formatBrlCents(totals.bootReceivedTotalCents, 'Sem dado') },
              { label: 'Custo carregado', value: formatBrlCents(totals.carriedCostBasisTotalCents, 'Sem dado') },
            ]} />
            <StatStrip items={[
              { label: 'Entregues', value: formatBrlCents(totals.deliveredAgreedTotalCents, 'Sem dado') },
              { label: 'Recebidas', value: formatBrlCents(totals.receivedAgreedTotalCents, 'Sem dado') },
              { label: 'Lucro acumulado', value: formatBrlCents(totals.accumulatedRealizedProfitTotalCents, 'Sem dado') },
              { label: 'Situação', value: `${totals.inStockCount} em estoque`,
                hint: <InfoHint label="Sobre a situação das revendas">
                  {totals.partiallyResoldCount} parciais · {totals.fullyResoldCount} totalmente revendidas · {totals.exitedNonSaleCount} com outra saída
                </InfoHint> },
            ]} />
          </div>
        </section>
      ) : null}

      <FilterBar
        search={draft.search}
        searchLabel="Buscar troca"
        onSearchChange={(search) => patch({ search })}
        chips={chips}
        onRemove={removeFilter}
        onClear={clearFilters}
        onApply={applyFilters}
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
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
      </FilterBar>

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
        <section aria-label="Trocas" className="flex min-w-0 flex-col gap-2">
          {data.items.length === 0 ? (
            chips.length === 0 && data.totals.totalCount === 0 ? (
              <Notice>
                Nenhuma troca registrada. Use "Nova troca" para entregar unidades do estoque e
                receber outras, com ou sem volta em dinheiro.
              </Notice>
            ) : (
              <div className="flex flex-col items-start gap-3">
                <Notice>Nenhuma troca neste recorte de busca e filtros.</Notice>
              </div>
            )
          ) : (
            <>
              <p className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
                Exibindo {data.offset + 1}–{data.offset + data.items.length} de{' '}
                {plural(data.filteredTotalCount, 'troca', 'trocas')}
              </p>
              <DataTable
                label="Trocas"
                columns={recordColumns(data.items.some(({ resoldUnitCount }) => resoldUnitCount > 0))}
                rows={data.items}
                rowKey={({ id }) => id}
                openRow={(exchange) => ({
                  label: `Abrir troca: ${formatIsoDatePtBr(exchange.exchangeDate)} · ${exchange.deliveredItemSkus.join(', ')} por ${exchange.receivedItemSkus.join(', ')}`,
                  onClick: () => onOpenExchange(exchange.id),
                })}
              />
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
        </section>
      ) : null}

      <PendingFlowsPanel />
    </div>
  )
}
