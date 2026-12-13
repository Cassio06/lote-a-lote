import { FilterBar, type FilterChip } from '../ui/FilterBar'
import { InfoHint } from '../ui/InfoHint'
import { StatStrip } from '../ui/StatStrip'
import { PageHeader } from '../layout/PageHeader'
import { DataTable, type DataColumn } from '../ui/DataTable'
import { RecordValue } from '../reservations/RecordValue'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import {
  DEFAULT_RESERVATION_LIST_QUERY,
  RESERVATION_DEPOSIT_HANDLING_LABELS,
  RESERVATION_STATUS_FILTER_LABELS,
  type ReservationStatusFilter,
} from '../../domain/reservations'
import type {
  ReservationListPage,
  ReservationSummary,
  ReservationsService,
} from '../../reservations/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon, RefreshIcon } from '../Icons'
import type { PendingReservationController } from './pendingReservationController'
import { readReservationList, type ReservationScreenQuery } from './reservationListQuery'
import { plural } from './reservationFormat'
import { Notice, Panel, ReservationStateBadge } from './reservationUi'

interface ReservationListViewProps {
  readonly companyId: string
  readonly service: ReservationsService
  readonly controller: PendingReservationController
  readonly revision: number
  readonly locked: boolean
  readonly query: ReservationScreenQuery
  readonly onQueryChange: (query: ReservationScreenQuery) => void
  readonly restoreFocusId: string | null
  readonly onOpenReservation: (reservationId: string) => void
  readonly onCreate: () => void
  readonly onOpenInventoryItem?: (itemId: string) => void
}

interface ListLoad {
  readonly queryKey: string
  readonly requestKey: string
  readonly data: ReservationListPage | null
  readonly error: string | null
}

const STATUS_FILTERS = Object.keys(RESERVATION_STATUS_FILTER_LABELS) as ReservationStatusFilter[]

function recordColumns(businessDate: string): DataColumn<ReservationSummary>[] {
  return [
    { label: 'Cliente', cell: (reservation) => (
      <strong id={`reservation-row-${reservation.id}`}>
        {reservation.customerName ?? 'Cliente não informado'}
      </strong>
    ) },
    { label: 'Itens', cell: (reservation) => {
      const skus = reservation.itemSkus.join(', ')
      return (
        <span>{plural(reservation.itemCount, 'unidade', 'unidades')}{skus ? ` · ${skus}` : ''}</span>
      )
    } },
    { label: 'Situação', cell: (reservation) => (
      <div className="flex flex-wrap gap-1">
        <ReservationStateBadge state={reservation.displayState} />
        {reservation.overdueInstallmentCount > 0 ? (
          <span className="hm-badge-attention rounded-full px-2.5 py-1 text-xs">
            {plural(reservation.overdueInstallmentCount, 'previsão vencida', 'previsões vencidas')}
          </span>
        ) : null}
      </div>
    ) },
    { label: 'Válida até', cell: (reservation) => {
      const daysToExpiry = (Date.parse(reservation.expiresOn) - Date.parse(businessDate)) / 86_400_000
      const expired = reservation.displayState === 'expired_pending' || reservation.status === 'expired'
      const dueSoon = reservation.status === 'open' && daysToExpiry >= 0 && daysToExpiry <= 3
      const expiryTone = expired ? 'text-[var(--hm-risk)]' : dueSoon ? 'text-[var(--hm-attention)]' : undefined
      const expiryLabel = expired ? 'Vencida' : dueSoon ? 'Vence em breve' : null
      return (
        <RecordValue note={reservation.nextDueDate ? `Próxima previsão: ${formatIsoDatePtBr(reservation.nextDueDate)}` : undefined}>
          <time dateTime={reservation.expiresOn} className={expiryTone}>
            {formatIsoDatePtBr(reservation.expiresOn)}
          </time>
          {expiryLabel ? <span className="block text-xs">{expiryLabel}</span> : null}
        </RecordValue>
      )
    } },
    { label: 'Valor combinado', numeric: true, cell: (reservation) => <RecordValue>{formatBrlCents(reservation.agreedAmountCents)}</RecordValue> },
    { label: 'Sinal no caixa após devoluções', numeric: true, cell: (reservation) => (
      <RecordValue note={RESERVATION_DEPOSIT_HANDLING_LABELS[reservation.depositHandlingStatus]}>
        {formatBrlCents(reservation.netReceivedCents)}
      </RecordValue>
    ) },
    { label: 'Saldo', numeric: true, cell: (reservation) => (
      <RecordValue note={reservation.status === 'open' ? 'Saldo da reserva' : 'Saldo não recebido · Reserva encerrada'}>
        {formatBrlCents(reservation.remainingAgreedCents)}
      </RecordValue>
    ) },
  ]
}

export function ReservationListView({
  companyId,
  service,
  controller,
  revision,
  locked,
  query,
  onQueryChange,
  restoreFocusId,
  onOpenReservation,
  onCreate,
  onOpenInventoryItem,
}: ReservationListViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<ListLoad | null>(null)
  const [searchDraft, setSearchDraft] = useState(query.search)
  const [statusDraft, setStatusDraft] = useState(query.status)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const pendingFocus = useRef(true)

  const queryKey = [query.status, query.search, query.expiresThrough, query.page].join('|')
  const requestKey = `${queryKey}#${reloadToken}#${revision}`

  useEffect(() => {
    const request = new AbortController()
    async function run() {
      const res = await readReservationList(service, companyId, query, request.signal)
      if (request.signal.aborted || !res) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      if (
        res.ok &&
        res.data.items.length === 0 &&
        res.data.filteredTotalCount > 0 &&
        query.page > 0
      ) {
        // A página deixou de existir depois de um encerramento: volta à última válida.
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
    return () => request.abort()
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
      const cell = document.getElementById(`reservation-row-${restoreFocusId}`)?.parentElement
      const rowButton = cell?.querySelector<HTMLButtonElement>('button.hm-table-open')
      const target = rowButton ?? headingRef.current
      target?.focus()
    }
  }, [data, restoreFocusId])

  const reload = () => setReloadToken((previous) => previous + 1)

  function applyFilters(event: FormEvent) {
    event.preventDefault()
    const next = { ...query, status: statusDraft, expiresThrough: statusDraft === 'open' ? query.expiresThrough : undefined, search: searchDraft.trim(), page: 0 }
    if (next.status === query.status && next.search === query.search && query.page === 0) {
      reload()
      return
    }
    onQueryChange(next)
  }

  function clearFilters() {
    setSearchDraft('')
    setStatusDraft('all')
    onQueryChange(DEFAULT_RESERVATION_LIST_QUERY)
  }

  function removeFilter(id: string) {
    if (id === 'expiresThrough') {
      onQueryChange({ ...query, expiresThrough: undefined, page: 0 })
      return
    }
    const key = id as 'status' | 'search'
    if (key === 'search') setSearchDraft('')
    if (key === 'status') setStatusDraft('all')
    onQueryChange({ ...query, [key]: DEFAULT_RESERVATION_LIST_QUERY[key], expiresThrough: key === 'status' ? undefined : query.expiresThrough, page: 0 })
  }

  const chips: FilterChip[] = []
  if (query.search) chips.push({ id: 'search', label: `Busca: ${query.search}` })
  if (query.status !== 'all') chips.push({ id: 'status', label: `Situação: ${RESERVATION_STATUS_FILTER_LABELS[query.status]}` })

  if (query.expiresThrough) chips.push({ id: 'expiresThrough', label: `Vence até ${formatIsoDatePtBr(query.expiresThrough)}` })

  const totals = data?.totals
  const pageCount = data ? Math.max(1, Math.ceil(data.filteredTotalCount / query.limit)) : 1
  const legacyCount = totals?.unlinkedLegacyReservedItemCount ?? 0

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Reservas e sinais"
        headingRef={headingRef}
        context={data ? `Data da empresa: ${formatIsoDatePtBr(data.businessDate)} (${data.timezone})` : undefined}
        hint={<InfoHint label="Sobre reservas">Unidades reservadas continuam no estoque físico e saem do disponível. A busca aceita cliente ou SKU.</InfoHint>}
        actions={<>
          <button type="button" onClick={reload} disabled={refreshing} className={SECONDARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" />
            <span>{refreshing && data ? 'Atualizando...' : 'Atualizar'}</span>
          </button>
          <button type="button" onClick={onCreate} disabled={locked} className={PRIMARY_BUTTON}>
            <PlusIcon className="h-4 w-4 shrink-0" />
            <span>Nova reserva</span>
          </button>
        </>}
      />

      {totals ? (
        <section aria-label="Em aberto na empresa">
          <div className="hm-hint-heading flex items-center gap-1 text-sm font-semibold">
            Em aberto na empresa
            <InfoHint label="Sobre os totais de reservas">
               {plural(totals.openCount, 'reserva no prazo', 'reservas no prazo')} ·{' '}
                {plural(totals.expiredPendingCount, 'vencida pendente', 'vencidas pendentes')}.
              Os valores somam as duas situações, sem efeito de busca ou filtro.
            </InfoHint>
          </div>
          <StatStrip items={[
            { label: 'Valor combinado', value: formatBrlCents(totals.openAgreedTotalCents, 'Sem dado') },
            { label: 'Sinal que ficou no caixa', value: formatBrlCents(totals.openNetReceivedTotalCents, 'Sem dado') },
            { label: 'Saldo a receber (previsto)', value: formatBrlCents(totals.openRemainingTotalCents, 'Sem dado') },
          ]} />
        </section>
      ) : null}

      <FilterBar
        search={searchDraft}
        searchLabel="Buscar reserva"
        onSearchChange={setSearchDraft}
        chips={chips}
        onRemove={removeFilter}
        onClear={clearFilters}
        onApply={applyFilters}
      >
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor="reservation-status" className={FIELD_LABEL}>
            Situação
          </label>
          <select
            id="reservation-status"
            value={statusDraft}
            onChange={(event) => setStatusDraft(event.target.value as ReservationStatusFilter)}
            className={FIELD}
          >
            {STATUS_FILTERS.map((status) => (
              <option key={status} value={status}>
                {RESERVATION_STATUS_FILTER_LABELS[status]}
              </option>
            ))}
          </select>
        </div>
      </FilterBar>

      {!data && !error ? (
        <p role="status" className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
          Carregando reservas...
        </p>
      ) : null}

      {error ? (
        <section role="alert" className="hm-surface flex flex-col items-start gap-3 rounded-2xl p-5">
          <p className="text-sm font-semibold text-[var(--hm-text)]">
            {data
              ? 'Não foi possível atualizar. Os dados abaixo são da última consulta.'
              : 'Não foi possível carregar as reservas'}
          </p>
          <p className="text-sm text-[var(--hm-text-secondary)]">{error}</p>
          <button type="button" onClick={reload} className={SECONDARY_BUTTON}>
            Tentar novamente
          </button>
        </section>
      ) : null}

      {data ? (
        <section aria-label="Reservas" className="flex min-w-0 flex-col gap-2">
          {data.items.length === 0 ? (
            data.totals.totalCount === 0 ? (
              <Notice>
                Nenhuma reserva registrada. Use "Nova reserva" para separar unidades disponíveis para um
                cliente.
              </Notice>
            ) : (
              <div className="flex flex-col items-start gap-3">
                <Notice>Nenhuma reserva neste recorte de busca e situação.</Notice>
              </div>
            )
          ) : (
            <>
              <p className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
                Exibindo {data.offset + 1}–{data.offset + data.items.length} de{' '}
                {plural(data.filteredTotalCount, 'reserva', 'reservas')}
              </p>
              <DataTable
                label="Reservas"
                columns={recordColumns(data.businessDate)}
                rows={data.items}
                rowKey={({ id }) => id}
                openRow={(reservation) => ({
                  label: `Abrir reserva: ${reservation.customerName ?? 'Cliente não informado'} · ${reservation.itemSkus.join(', ')}`,
                  onClick: () => onOpenReservation(reservation.id),
                })}
              />
            </>
          )}

          {query.page > 0 || data.hasMore ? (
            <nav
              aria-label="Paginação de reservas"
              className="flex flex-wrap items-center justify-between gap-2"
            >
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

      {data && legacyCount > 0 ? (
        <Panel compact
          id="titulo-reservadas-sem-origem"
          title="Reservadas sem reserva de origem"
          note="Unidades marcadas como reservadas antes deste fluxo. Nenhuma reserva é presumida: elas ficam bloqueadas até tratamento explícito."
        >
          <DataTable
            label="Reservadas sem reserva de origem"
            rows={data.legacyReservedItems}
            rowKey={(item) => item.itemId}
            openRow={onOpenInventoryItem ? (item) => ({
              label: `Ver no estoque: ${item.sku}`,
              onClick: () => onOpenInventoryItem(item.itemId),
            }) : undefined}
            columns={[
              { label: 'Unidade', cell: (item) => <strong>{item.sku} · {item.title}</strong> },
              { label: 'Categoria', cell: (item) => item.category },
              { label: 'Data de entrada', cell: (item) => formatIsoDatePtBr(item.entryDate) },
            ]}
          />
          {legacyCount > data.legacyReservedItems.length ? (
            <Notice>
              Mostrando {data.legacyReservedItems.length} de {legacyCount} unidades sem origem. Consulte
              o Estoque filtrando por reservadas para ver as demais.
            </Notice>
          ) : null}
        </Panel>
      ) : null}
    </div>
  )
}
