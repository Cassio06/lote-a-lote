import { useEffect, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { RESERVATION_SALE_INELIGIBILITY_LABELS, SALE_PAGE_SIZE } from '../../domain/sales'
import type {
  EligibleSaleReservationDetail,
  EligibleSaleReservationsPage,
  SalesService,
} from '../../sales/types'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { ChevronLeftIcon, ChevronRightIcon } from '../Icons'
import { describeMethod, plural } from '../reservations/reservationFormat'
import { FACTS_GRID, Fact, Notice, Panel, TextField } from '../reservations/reservationUi'
import type { PendingSaleController, PendingSaleSnapshot } from './pendingSaleController'
import { SaleComposer } from './SaleComposer'
import { unitFromReservation } from './saleDraft'
import { ReadError } from './saleUi'

interface ConversionSaleViewProps {
  readonly companyId: string
  readonly service: SalesService
  readonly controller: PendingSaleController
  readonly snapshot: PendingSaleSnapshot
  readonly initialReservationId: string | null
  readonly onCompanyDay: (businessDate: string, timezone: string) => void
  readonly businessDate: string | null
  readonly onOpenReservation?: (reservationId: string) => void
}

export function ConversionSaleView({
  initialReservationId,
  ...props
}: ConversionSaleViewProps) {
  const [reservationId, setReservationId] = useState(initialReservationId)
  return reservationId ? (
    <ReservationConversion
      key={reservationId}
      {...props}
      reservationId={reservationId}
      onChooseAnother={() => {
        props.controller.dismissResolution()
        setReservationId(null)
      }}
    />
  ) : (
    <EligibleReservationList {...props} onChoose={setReservationId} />
  )
}

type SharedProps = Omit<ConversionSaleViewProps, 'initialReservationId'>

interface ListLoad {
  readonly queryKey: string
  readonly requestKey: string
  readonly page: EligibleSaleReservationsPage | null
  readonly error: string | null
}

function EligibleReservationList({
  companyId,
  service,
  controller,
  snapshot,
  onCompanyDay,
  onChoose,
}: SharedProps & { readonly onChoose: (reservationId: string) => void }) {
  const [searchDraft, setSearchDraft] = useState('')
  const [search, setSearch] = useState('')
  const [pageIndex, setPageIndex] = useState(0)
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<ListLoad | null>(null)

  const queryKey = `${search}|${pageIndex}`
  const requestKey = `${queryKey}#${reloadToken}#${snapshot.revision}`

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.queryEligibleReservations(companyId, {
        search: search || undefined,
        page: pageIndex,
        limit: SALE_PAGE_SIZE,
      })
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      if (res.ok) onCompanyDay(res.data.businessDate, res.data.timezone)
      setLoad((previous) => ({
        queryKey,
        requestKey,
        page: res.ok ? res.data : previous?.queryKey === queryKey ? previous.page : null,
        error: res.ok ? null : res.message,
      }))
    }
    void run()
    return () => {
      active = false
    }
  }, [companyId, controller, onCompanyDay, pageIndex, queryKey, requestKey, search, service])

  const current = load?.queryKey === queryKey ? load : null
  const page = current?.page ?? null
  const loading = current === null || current.requestKey !== requestKey
  const error = loading ? null : current.error

  function applySearch(event: FormEvent) {
    event.preventDefault()
    const next = searchDraft.trim()
    if (next === search && pageIndex === 0) {
      setReloadToken((previous) => previous + 1)
      return
    }
    setPageIndex(0)
    setSearch(next)
  }

  return (
    <Panel
      id="titulo-reservas-elegiveis"
      title="Escolha a reserva"
      note="Somente reservas abertas e dentro do prazo. A conversão consome a reserva inteira."
    >
      <form onSubmit={applySearch} className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto]">
        <TextField
          id="sale-reservation-search"
          label="Buscar reserva"
          type="search"
          value={searchDraft}
          onChange={setSearchDraft}
          placeholder="Cliente ou SKU"
        />
        <button type="submit" className={SECONDARY_BUTTON}>
          Buscar
        </button>
      </form>

      {!page && !error ? (
        <p role="status" className="text-sm text-[var(--hm-text-secondary)]">
          Carregando reservas elegíveis...
        </p>
      ) : null}

      {error ? (
        <ReadError
          title="Não foi possível carregar as reservas elegíveis."
          message={error}
          onRetry={() => setReloadToken((previous) => previous + 1)}
        />
      ) : null}

      {page && page.items.length === 0 ? (
        <Notice>
          {search
            ? 'Nenhuma reserva elegível corresponde à busca.'
            : 'Não há reservas abertas e vigentes para converter. Reservas vencidas são tratadas na área de Reservas.'}
        </Notice>
      ) : null}

      {page && page.items.length > 0 ? (
        <ul aria-label="Reservas elegíveis" className="flex flex-col gap-2.5">
          {page.items.map((reservation) => {
            const name = reservation.customerName ?? 'Cliente não informado'
            const skus = reservation.itemSkus.join(', ')
            return (
              <li
                key={reservation.reservationId}
                className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="text-sm font-bold break-words text-[var(--hm-text)]">{name}</p>
                    <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                      {plural(reservation.itemCount, 'unidade', 'unidades')} · {skus}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onChoose(reservation.reservationId)}
                    aria-label={`Converter reserva: ${name} · ${skus}`}
                    className={SECONDARY_BUTTON}
                  >
                    Converter
                  </button>
                </div>
                <dl className={FACTS_GRID}>
                  <Fact label="Valor combinado" value={formatBrlCents(reservation.agreedAmountCents)} />
                  <Fact label="Sinal líquido" value={formatBrlCents(reservation.netDepositCents)} />
                  <Fact label="Válida até" value={formatIsoDatePtBr(reservation.expiresOn)} />
                </dl>
              </li>
            )
          })}
        </ul>
      ) : null}

      {page && (pageIndex > 0 || page.hasMore) ? (
        <nav aria-label="Paginação de reservas" className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={pageIndex === 0}
            onClick={() => setPageIndex(pageIndex - 1)}
            className={SECONDARY_BUTTON}
          >
            <ChevronLeftIcon className="h-4 w-4 shrink-0" />
            <span>Anterior</span>
          </button>
          <button
            type="button"
            disabled={!page.hasMore}
            onClick={() => setPageIndex(pageIndex + 1)}
            className={SECONDARY_BUTTON}
          >
            <span>Próxima</span>
            <ChevronRightIcon className="h-4 w-4 shrink-0" />
          </button>
        </nav>
      ) : null}
    </Panel>
  )
}

interface DetailLoad {
  readonly requestKey: string
  readonly detail: EligibleSaleReservationDetail | null
  readonly error: string | null
}

function ReservationConversion({
  companyId,
  service,
  controller,
  snapshot,
  reservationId,
  onCompanyDay,
  businessDate,
  onOpenReservation,
  onChooseAnother,
}: SharedProps & { readonly reservationId: string; readonly onChooseAnother: () => void }) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<DetailLoad | null>(null)
  const requestKey = `${reloadToken}:${snapshot.revision}`

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.getEligibleReservationForSale(companyId, reservationId)
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      if (res.ok) onCompanyDay(res.data.businessDate, res.data.timezone)
      setLoad((previous) => ({
        requestKey,
        detail: res.ok ? res.data : (previous?.detail ?? null),
        error: res.ok ? null : res.message,
      }))
    }
    void run()
    return () => {
      active = false
    }
  }, [companyId, controller, onCompanyDay, requestKey, reservationId, service])

  const detail = load?.detail ?? null
  const reloading = load === null || load.requestKey !== requestKey
  const loadError = reloading ? null : load.error

  const actions = (
    <div className="flex flex-wrap gap-2">
      {onOpenReservation ? (
        <button type="button" onClick={() => onOpenReservation(reservationId)} className={SECONDARY_BUTTON}>
          Abrir reserva
        </button>
      ) : null}
      <button type="button" onClick={onChooseAnother} className={SECONDARY_BUTTON}>
        Escolher outra reserva
      </button>
    </div>
  )

  if (!detail) {
    return loadError ? (
      <>
        <ReadError
          title="Não foi possível conferir a reserva."
          message={loadError}
          onRetry={() => setReloadToken((previous) => previous + 1)}
        />
        {actions}
      </>
    ) : (
      <p role="status" className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
        Conferindo a reserva...
      </p>
    )
  }

  const { reservation } = detail
  const units = detail.items.filter((item) => item.releasedAt === null).map(unitFromReservation)

  if (!detail.isEligibleForConversion) {
    return (
      <Panel id="titulo-reserva-inelegivel" title="Esta reserva não pode ser convertida">
        <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
          {detail.ineligibilityReason
            ? RESERVATION_SALE_INELIGIBILITY_LABELS[detail.ineligibilityReason]
            : 'A reserva não está elegível para conversão.'}
        </p>
        {actions}
      </Panel>
    )
  }

  return (
    <>
      {loadError ? (
        <ReadError
          title="Não foi possível atualizar a reserva. Os dados abaixo são da última consulta."
          message={loadError}
          onRetry={() => setReloadToken((previous) => previous + 1)}
        />
      ) : null}
      <SaleComposer
        companyId={companyId}
        controller={controller}
        snapshot={snapshot}
        units={units}
        businessDate={businessDate}
        reservation={detail}
        outdated={reloading || loadError !== null}
      >
        <Panel
          id="titulo-reserva-convertida"
          title={`Reserva de ${reservation.customerName ?? 'cliente não informado'}`}
          note={`Válida até ${formatIsoDatePtBr(reservation.expiresOn)}, inclusive. O sinal já está no caixa: a conversão não cria nova entrada.`}
        >
          <dl className={FACTS_GRID}>
            <Fact label="Valor combinado" value={formatBrlCents(reservation.agreedAmountCents)} />
            <Fact label="Recebido na reserva" value={formatBrlCents(reservation.totalReceivedCents)} />
            <Fact label="Devolvido" value={formatBrlCents(reservation.totalRefundedCents)} />
            <Fact label="Sinal líquido a creditar" value={formatBrlCents(reservation.netReceivedCents)} />
          </dl>
          {detail.carriedPayments.length > 0 ? (
            <ul
              aria-label="Recebimentos da reserva"
              className="flex flex-col gap-1 text-xs tabular-nums text-[var(--hm-text-secondary)]"
            >
              {detail.carriedPayments.map((payment) => (
                <li key={payment.reservationPaymentId} className="break-words">
                  {formatBrlCents(payment.originalAmountCents)} em{' '}
                  {formatIsoDatePtBr(payment.effectiveDate)} · {describeMethod(payment.paymentMethod)}
                  {payment.refundedAmountCents > 0
                    ? ` · devolvido ${formatBrlCents(payment.refundedAmountCents)}, creditado ${formatBrlCents(payment.netAppliedCents)}`
                    : ''}
                </li>
              ))}
            </ul>
          ) : (
            <Notice>Nenhum sinal recebido nesta reserva.</Notice>
          )}
          {actions}
        </Panel>
      </SaleComposer>
    </>
  )
}
