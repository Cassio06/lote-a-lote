import { PageHeader } from '../layout/PageHeader'
import { RecordRow, RecordsTable, RecordValue, type RecordColumn } from '../reservations/RecordsTable'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import {
  DEFAULT_SALE_LIST_QUERY,
  SALE_CHARGE_FILTER_LABELS,
  SALE_COST_COMPLETENESS_FILTER_LABELS,
  SALE_ORIGIN_FILTER_LABELS,
  SALE_RECEIVABLE_FILTER_LABELS,
  areSaleListQueriesEqual,
  type SaleChargeFilter,
  type SaleCostCompletenessFilter,
  type SaleListQuery,
  type SaleOriginFilter,
  type SaleReceivableFilter,
} from '../../domain/sales'
import type { SaleListPage, SaleSummary, SalesService } from '../../sales/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon, RefreshIcon } from '../Icons'
import { plural } from '../reservations/reservationFormat'
import { Indicator, Notice, Panel, TextField } from '../reservations/reservationUi'
import type { PendingSaleController } from './pendingSaleController'
import { describeProfitGap, formatCompetence, formatProfit } from './saleFormat'
import { WarrantyAlerts } from './Warranties'
import { ChargeBadge, OriginBadge, ReadError, ReceivableBadge } from './saleUi'

interface SaleListViewProps {
  readonly companyId: string
  readonly service: SalesService
  readonly controller: PendingSaleController
  readonly revision: number
  readonly locked: boolean
  readonly query: SaleListQuery
  readonly onQueryChange: (query: SaleListQuery) => void
  readonly restoreFocusId: string | null
  readonly onOpenSale: (saleId: string) => void
  readonly onWarranties?: () => void
  readonly onCreateDirect: () => void
  readonly onConvertReservation: () => void
}

interface ListLoad {
  readonly queryKey: string
  readonly requestKey: string
  readonly data: SaleListPage | null
  readonly error: string | null
}

const RECEIVABLE_FILTERS = Object.keys(SALE_RECEIVABLE_FILTER_LABELS) as SaleReceivableFilter[]
const ORIGIN_FILTERS = Object.keys(SALE_ORIGIN_FILTER_LABELS) as SaleOriginFilter[]
const CHARGE_FILTERS = Object.keys(SALE_CHARGE_FILTER_LABELS) as SaleChargeFilter[]
const COST_FILTERS = Object.keys(SALE_COST_COMPLETENESS_FILTER_LABELS) as SaleCostCompletenessFilter[]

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

function countActiveFilters(query: SaleListQuery): number {
  return [
    query.receivableStatus !== 'all',
    query.originKind !== 'all',
    query.chargeStatus !== 'all',
    query.costCompleteness !== 'all',
    query.dateFrom !== '',
    query.dateTo !== '',
  ].filter(Boolean).length
}

const RECORD_COLUMNS: readonly RecordColumn[] = [
  { label: 'Cliente' },
  { label: 'Itens' },
  { label: 'Situação' },
  { label: 'Valor cobrado', numeric: true },
  { label: 'Receita líquida', numeric: true },
  { label: 'Lucro', numeric: true },
  { label: 'A receber', numeric: true },
  { label: 'Encargos a pagar', numeric: true },
  { label: 'Ações' },
]

function SaleRow({
  sale,
  columns,
  openRef,
  onOpen,
}: {
  readonly sale: SaleSummary
  readonly columns: readonly RecordColumn[]
  readonly openRef?: React.Ref<HTMLButtonElement>
  readonly onOpen: () => void
}) {
  const name = sale.customerName ?? 'Cliente não informado'
  const skus = sale.itemSkus.join(', ')
  const showProfit = columns.some(({ label }) => label === 'Lucro')
  const profitGap = describeProfitGap(sale.costCompleteness, sale.unknownCostItemCount, sale.itemCount)
  return (
    <RecordRow columns={columns} values={[
      <RecordValue note={`Entrega em ${formatIsoDatePtBr(sale.deliveryDate)} · competência ${formatCompetence(sale.competenceYear, sale.competenceMonth)}`}>
        {name}
      </RecordValue>,
      <span>{plural(sale.itemCount, 'unidade', 'unidades')}{skus ? ` · ${skus}` : ''}</span>,
      <div className="flex flex-wrap gap-1">
        <OriginBadge origin={sale.originKind} />
        <ReceivableBadge status={sale.receivableStatus} overdue={sale.overdueInstallmentCount > 0} />
        <ChargeBadge status={sale.chargeSettlementStatus} />
      </div>,
      <RecordValue>{formatBrlCents(sale.chargedAmountCents)}</RecordValue>,
      <RecordValue note={!showProfit ? <>
        Lucro <span className="lowercase">{formatProfit(sale.profitCents)}</span>
        {profitGap ? <span className="block">{profitGap}</span> : null}
      </> : undefined}>{formatBrlCents(sale.netRevenueAmountCents)}</RecordValue>,
      ...(showProfit ? [
        <RecordValue note={profitGap}>
          {formatProfit(sale.profitCents)}
        </RecordValue>,
      ] : []),
      <RecordValue note={sale.nextDueDate && sale.receivableRemainingCents > 0 ? `Previsão: ${formatIsoDatePtBr(sale.nextDueDate)}` : undefined}>
        {formatBrlCents(sale.receivableRemainingCents)}
      </RecordValue>,
      <RecordValue>{formatBrlCents(sale.chargesRemainingTotalCents)}</RecordValue>,
      <button
        type="button"
        ref={openRef}
        onClick={onOpen}
        aria-label={`Abrir venda: ${name} · ${skus}`}
        className={SECONDARY_BUTTON}
      >
        Abrir
      </button>,
    ]} />
  )
}

export function SaleListView({
  companyId,
  service,
  controller,
  revision,
  locked,
  query,
  onQueryChange,
  restoreFocusId,
  onOpenSale,
  onWarranties,
  onCreateDirect,
  onConvertReservation,
}: SaleListViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<ListLoad | null>(null)
  const [draft, setDraft] = useState(query)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const restoreRef = useRef<HTMLButtonElement>(null)
  const pendingFocus = useRef(true)

  const queryKey = JSON.stringify([
    query.receivableStatus,
    query.originKind,
    query.chargeStatus,
    query.costCompleteness,
    query.dateFrom,
    query.dateTo,
    query.search,
    query.page,
  ])
  const requestKey = `${queryKey}#${reloadToken}#${revision}`

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.listSales(companyId, query)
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

  function patch(next: Partial<SaleListQuery>) {
    setDraft((previous) => ({ ...previous, ...next }))
  }

  function applyFilters(event: FormEvent) {
    event.preventDefault()
    const next = { ...draft, search: draft.search.trim(), page: 0, limit: query.limit }
    if (areSaleListQueriesEqual(next, query)) {
      reload()
      return
    }
    onQueryChange(next)
  }

  function clearFilters() {
    setDraft(DEFAULT_SALE_LIST_QUERY)
    onQueryChange(DEFAULT_SALE_LIST_QUERY)
  }

  const totals = data?.totals
  const active = countActiveFilters(query)
  const hasActiveSearchOrFilters = active > 0 || query.search.trim() !== ''
  const pageCount = data ? Math.max(1, Math.ceil(data.filteredTotalCount / query.limit)) : 1

  const columns = data?.items.some(({ profitCents }) => profitCents !== null)
    ? RECORD_COLUMNS : RECORD_COLUMNS.filter(({ label }) => label !== 'Lucro')

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Vendas e recebíveis"
        headingRef={headingRef}
        context={data
              ? `Data da empresa: ${formatIsoDatePtBr(data.businessDate)} (${data.timezone})`
              : 'A venda é reconhecida na entrega. O caixa só muda quando o valor entra ou sai.'}
        actions={<>
          <button type="button" onClick={reload} disabled={refreshing} className={SECONDARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" />
            <span>{refreshing && data ? 'Atualizando...' : 'Atualizar'}</span>
          </button>
          {onWarranties && <button type="button" onClick={onWarranties} className={SECONDARY_BUTTON}>Garantias</button>}
          <button type="button" onClick={onConvertReservation} disabled={locked} className={SECONDARY_BUTTON}>
            Converter reserva
          </button>
          <button type="button" onClick={onCreateDirect} disabled={locked} className={PRIMARY_BUTTON}>
            <PlusIcon className="h-4 w-4 shrink-0" />
            <span>Nova venda</span>
          </button>
        </>}
      />

      {onWarranties && <WarrantyAlerts key={`${reloadToken}:${revision}`} companyId={companyId} service={service}
        controller={controller} onOpen={onWarranties} />}

      {totals ? (
        <section aria-labelledby="titulo-totais-vendas" className="hm-surface rounded-2xl p-4 sm:p-6">
          <h2 id="titulo-totais-vendas" className="text-base font-bold text-[var(--hm-text)]">
            Totais do recorte
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            Somam {plural(totals.totalCount, 'venda', 'vendas')} · {totals.directCount} diretas,{' '}
            {totals.reservationConversionCount} de reserva.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
              <h3 className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                Competência (pela entrega)
              </h3>
              <dl className="mt-2 grid grid-cols-1 gap-4 min-[380px]:grid-cols-2">
                <Indicator label="Valor cobrado" value={formatBrlCents(totals.chargedTotalCents)} />
                <Indicator label="Receita líquida" value={formatBrlCents(totals.netRevenueTotalCents)} />
                <Indicator
                  label="Lucro conhecido"
                  value={formatBrlCents(totals.knownProfitTotalCents)}
                  note={
                    totals.incompleteCostSaleCount > 0
                      ? `Só ${plural(totals.completeCostSaleCount, 'venda com custo completo', 'vendas com custo completo')}; ${plural(totals.incompleteCostSaleCount, 'venda sem lucro disponível', 'vendas sem lucro disponível')}`
                      : `${plural(totals.completeCostSaleCount, 'venda com custo completo', 'vendas com custo completo')}`
                  }
                />
              </dl>
            </div>
            <div>
              <h3 className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                Previsão e caixa pendente
              </h3>
              <dl className="mt-2 grid grid-cols-1 gap-4 min-[380px]:grid-cols-2">
                <Indicator
                  label="A receber"
                  value={formatBrlCents(totals.receivableRemainingTotalCents)}
                  note={
                    totals.overdueReceivableCount > 0
                      ? plural(totals.overdueReceivableCount, 'venda com parcela vencida', 'vendas com parcela vencida')
                      : undefined
                  }
                />
                <Indicator
                  label="Encargos a pagar"
                  value={formatBrlCents(totals.chargeRemainingTotalCents)}
                  note={plural(totals.pendingChargeCount, 'venda com encargo pendente', 'vendas com encargo pendente')}
                />
              </dl>
            </div>
          </div>
        </section>
      ) : null}

      <form
        onSubmit={applyFilters}
        aria-label="Filtrar vendas"
        className="hm-surface flex flex-col gap-3 rounded-2xl p-4 sm:p-6"
      >
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto_auto]">
          <TextField
            id="sale-search"
            label="Buscar venda"
            type="search"
            value={draft.search}
            onChange={(search) => patch({ search })}
            placeholder="Cliente ou SKU"
          />
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls="sale-filters"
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
          id="sale-filters"
          hidden={!filtersOpen}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          <SelectField
            id="sale-filter-receivable"
            label="Recebível"
            value={draft.receivableStatus}
            options={RECEIVABLE_FILTERS}
            labels={SALE_RECEIVABLE_FILTER_LABELS}
            onChange={(receivableStatus) => patch({ receivableStatus })}
          />
          <SelectField
            id="sale-filter-origin"
            label="Origem"
            value={draft.originKind}
            options={ORIGIN_FILTERS}
            labels={SALE_ORIGIN_FILTER_LABELS}
            onChange={(originKind) => patch({ originKind })}
          />
          <SelectField
            id="sale-filter-charge"
            label="Encargos"
            value={draft.chargeStatus}
            options={CHARGE_FILTERS}
            labels={SALE_CHARGE_FILTER_LABELS}
            onChange={(chargeStatus) => patch({ chargeStatus })}
          />
          <SelectField
            id="sale-filter-cost"
            label="Custo"
            value={draft.costCompleteness}
            options={COST_FILTERS}
            labels={SALE_COST_COMPLETENESS_FILTER_LABELS}
            onChange={(costCompleteness) => patch({ costCompleteness })}
          />
          <TextField
            id="sale-filter-from"
            label="Entrega a partir de"
            type="date"
            value={draft.dateFrom}
            onChange={(dateFrom) => patch({ dateFrom })}
          />
          <TextField
            id="sale-filter-to"
            label="Entrega até"
            type="date"
            value={draft.dateTo}
            onChange={(dateTo) => patch({ dateTo })}
          />
        </div>
      </form>

      {!data && !error ? (
        <p role="status" className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
          Carregando vendas...
        </p>
      ) : null}

      {error ? (
        <ReadError
          title={
            data
              ? 'Não foi possível atualizar. Os dados abaixo são da última consulta.'
              : 'Não foi possível carregar as vendas'
          }
          message={error}
          onRetry={reload}
        />
      ) : null}

      {data ? (
        <Panel id="titulo-lista-vendas" title="Vendas">
          {data.items.length === 0 ? (
            !hasActiveSearchOrFilters && data.totals.totalCount === 0 ? (
              <Notice>
                Nenhuma venda registrada. Use "Nova venda" para vender unidades disponíveis ou
                "Converter reserva" para fechar uma reserva aberta.
              </Notice>
            ) : (
              <div className="flex flex-col items-start gap-3">
                <Notice>Nenhuma venda neste recorte de busca e filtros.</Notice>
                <button type="button" onClick={clearFilters} className={SECONDARY_BUTTON}>
                  Limpar filtros
                </button>
              </div>
            )
          ) : (
            <>
              <p className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
                Exibindo {data.offset + 1}–{data.offset + data.items.length} de{' '}
                {plural(data.filteredTotalCount, 'venda', 'vendas')}
              </p>
              <RecordsTable label="Vendas" columns={columns}>
                {data.items.map((sale) => (
                  <SaleRow
                    key={sale.id}
                    sale={sale}
                    columns={columns}
                    openRef={sale.id === restoreFocusId ? restoreRef : undefined}
                    onOpen={() => onOpenSale(sale.id)}
                  />
                ))}
              </RecordsTable>
            </>
          )}

          {query.page > 0 || data.hasMore ? (
            <nav aria-label="Paginação de vendas" className="flex flex-wrap items-center justify-between gap-2">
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
    </div>
  )
}
