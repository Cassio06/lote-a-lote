import { PageHeader } from '../layout/PageHeader'
import { RecordRow, RecordsTable, RecordValue, type RecordColumn } from './RecordsTable'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import {
  DEFAULT_RESERVATION_LIST_QUERY,
  RESERVATION_DEPOSIT_HANDLING_LABELS,
  RESERVATION_STATUS_FILTER_LABELS,
  type ReservationListQuery,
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
import { plural } from './reservationFormat'
import { Indicator, Notice, Panel, ReservationStateBadge, TextField } from './reservationUi'

interface ReservationListViewProps {
  readonly companyId: string
  readonly service: ReservationsService
  readonly controller: PendingReservationController
  readonly revision: number
  readonly locked: boolean
  readonly query: ReservationListQuery
  readonly onQueryChange: (query: ReservationListQuery) => void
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

const RECORD_COLUMNS: readonly RecordColumn[] = [
  { label: 'Cliente' },
  { label: 'Itens' },
  { label: 'Situação' },
  { label: 'Válida até' },
  { label: 'Valor combinado', numeric: true },
  { label: 'Líquido no caixa', numeric: true },
  { label: 'Saldo', numeric: true },
  { label: 'Ações' },
]

function ReservationRow({
  reservation,
  businessDate,
  columns,
  openRef,
  onOpen,
}: {
  readonly reservation: ReservationSummary
  readonly businessDate: string
  readonly columns: readonly RecordColumn[]
  readonly openRef?: React.Ref<HTMLButtonElement>
  readonly onOpen: () => void
}) {
  const name = reservation.customerName ?? 'Cliente não informado'
  const skus = reservation.itemSkus.join(', ')

  const daysToExpiry = (Date.parse(reservation.expiresOn) - Date.parse(businessDate)) / 86_400_000
  const expired = reservation.displayState === 'expired_pending' || reservation.status === 'expired'
  const dueSoon = reservation.status === 'open' && daysToExpiry >= 0 && daysToExpiry <= 3
  const expiryTone = expired ? 'text-[var(--hm-risk)]' : dueSoon ? 'text-[var(--hm-attention)]' : undefined
  const expiryLabel = expired ? 'Vencida' : dueSoon ? 'Vence em breve' : null
  return (
    <RecordRow columns={columns} values={[
      <RecordValue>{name}</RecordValue>,
      <span>{plural(reservation.itemCount, 'unidade', 'unidades')}{skus ? ` · ${skus}` : ''}</span>,
      <div className="flex flex-wrap gap-1">
        <ReservationStateBadge state={reservation.displayState} />
        {reservation.overdueInstallmentCount > 0 ? (
          <span className="hm-badge-attention rounded-full px-2.5 py-1 text-xs">
            {plural(reservation.overdueInstallmentCount, 'previsão vencida', 'previsões vencidas')}
          </span>
        ) : null}
      </div>,
      <RecordValue note={reservation.nextDueDate ? `Próxima previsão: ${formatIsoDatePtBr(reservation.nextDueDate)}` : undefined}>
        <time dateTime={reservation.expiresOn} className={expiryTone}>
          {formatIsoDatePtBr(reservation.expiresOn)}
        </time>
        {expiryLabel ? <span className="block text-xs">{expiryLabel}</span> : null}
      </RecordValue>,
      <RecordValue>{formatBrlCents(reservation.agreedAmountCents)}</RecordValue>,
      <RecordValue note={RESERVATION_DEPOSIT_HANDLING_LABELS[reservation.depositHandlingStatus]}>
        {formatBrlCents(reservation.netReceivedCents)}
      </RecordValue>,
      <RecordValue note={reservation.status === 'open' ? 'Saldo da reserva' : 'Saldo não recebido · Reserva encerrada'}>
        {formatBrlCents(reservation.remainingAgreedCents)}
      </RecordValue>,
      <button
        type="button"
        ref={openRef}
        onClick={onOpen}
        aria-label={`Abrir reserva: ${name} · ${skus}`}
        className={SECONDARY_BUTTON}
      >
        Abrir
      </button>,
    ]} />
  )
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
  const restoreRef = useRef<HTMLButtonElement>(null)
  const pendingFocus = useRef(true)

  const queryKey = [query.status, query.search, query.page].join('|')
  const requestKey = `${queryKey}#${reloadToken}#${revision}`

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.listReservations(companyId, query)
      if (!active) return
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

  function applyFilters(event: FormEvent) {
    event.preventDefault()
    const next = { ...query, status: statusDraft, search: searchDraft.trim(), page: 0 }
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

  const totals = data?.totals
  const pageCount = data ? Math.max(1, Math.ceil(data.filteredTotalCount / query.limit)) : 1
  const legacyCount = totals?.unlinkedLegacyReservedItemCount ?? 0

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Reservas e sinais"
        headingRef={headingRef}
        context={data
              ? `Data da empresa: ${formatIsoDatePtBr(data.businessDate)} (${data.timezone})`
              : 'Unidades reservadas continuam no estoque físico e saem do disponível.'}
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
        <section
          aria-labelledby="titulo-totais-reservas"
          className="hm-surface rounded-2xl p-4 sm:p-6"
        >
          <h2 id="titulo-totais-reservas" className="text-base font-bold text-[var(--hm-text)]">
            Em aberto na empresa
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            {plural(totals.openCount, 'reserva no prazo', 'reservas no prazo')} ·{' '}
            {plural(totals.expiredPendingCount, 'vencida pendente', 'vencidas pendentes')}. Os valores
            somam as duas situações, sem efeito de busca ou filtro.
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Indicator label="Valor combinado" value={formatBrlCents(totals.openAgreedTotalCents)} />
            <Indicator
              label="Líquido já no caixa"
              value={formatBrlCents(totals.openNetReceivedTotalCents)}
            />
            <Indicator
              label="Saldo a receber (previsto)"
              value={formatBrlCents(totals.openRemainingTotalCents)}
            />
          </dl>
        </section>
      ) : null}

      <form
        onSubmit={applyFilters}
        aria-label="Filtrar reservas"
        className="hm-surface grid grid-cols-1 items-end gap-3 rounded-2xl p-4 sm:grid-cols-[1fr_14rem_auto] sm:p-5"
      >
        <TextField
          id="reservation-search"
          label="Buscar reserva"
          type="search"
          value={searchDraft}
          onChange={setSearchDraft}
          placeholder="Cliente ou SKU"
        />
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
        <button type="submit" className={SECONDARY_BUTTON}>
          Aplicar
        </button>
      </form>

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
          <button type="button" onClick={reload} className={PRIMARY_BUTTON}>
            Tentar novamente
          </button>
        </section>
      ) : null}

      {data ? (
        <Panel id="titulo-lista-reservas" title="Reservas">
          {data.items.length === 0 ? (
            data.totals.totalCount === 0 ? (
              <Notice>
                Nenhuma reserva registrada. Use "Nova reserva" para separar unidades disponíveis para um
                cliente.
              </Notice>
            ) : (
              <div className="flex flex-col items-start gap-3">
                <Notice>Nenhuma reserva neste recorte de busca e situação.</Notice>
                <button type="button" onClick={clearFilters} className={SECONDARY_BUTTON}>
                  Limpar filtros
                </button>
              </div>
            )
          ) : (
            <>
              <p className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
                Exibindo {data.offset + 1}–{data.offset + data.items.length} de{' '}
                {plural(data.filteredTotalCount, 'reserva', 'reservas')}
              </p>
              <RecordsTable label="Reservas" columns={RECORD_COLUMNS}>
                {data.items.map((reservation) => (
                  <ReservationRow
                    key={reservation.id}
                    reservation={reservation}
                    columns={RECORD_COLUMNS}
                    businessDate={data.businessDate}
                    openRef={reservation.id === restoreFocusId ? restoreRef : undefined}
                    onOpen={() => onOpenReservation(reservation.id)}
                  />
                ))}
              </RecordsTable>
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
        </Panel>
      ) : null}

      {data && legacyCount > 0 ? (
        <Panel
          id="titulo-reservadas-sem-origem"
          title="Reservadas sem reserva de origem"
          note="Unidades marcadas como reservadas antes deste fluxo. Nenhuma reserva é presumida: elas ficam bloqueadas até tratamento explícito."
        >
          <ul className="flex flex-col gap-2.5">
            {data.legacyReservedItems.map((item) => (
              <li
                key={item.itemId}
                className="hm-surface-subtle flex flex-wrap items-center justify-between gap-2 rounded-xl p-3.5"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                    {item.sku} · {item.title}
                  </p>
                  <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                    {item.category} · Data de entrada: {formatIsoDatePtBr(item.entryDate)}
                  </p>
                </div>
                {onOpenInventoryItem ? (
                  <button
                    type="button"
                    onClick={() => onOpenInventoryItem(item.itemId)}
                    aria-label={`Ver no estoque: ${item.sku}`}
                    className={SECONDARY_BUTTON}
                  >
                    Ver no estoque
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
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
