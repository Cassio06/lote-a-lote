import { useToast } from '../ui/Toast'
import './operationsLayout.css'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { DEFAULT_RESERVATION_LIST_QUERY } from '../../domain/reservations'
import type { ReservationsSectionProps, ReservationsService } from '../../reservations/types'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, CheckCircleIcon } from '../Icons'
import { PendingReservationCommandPanel } from './PendingReservationCommandPanel'
import { getPendingReservationController } from './pendingReservationController'
import { ReservationCreateView } from './ReservationCreateView'
import { ReservationDetailView } from './ReservationDetailView'
import type { TodayReservationFilter } from '../dashboard/todayReservations'
import { ReservationListView } from './ReservationListView'
import type { ReservationScreenQuery } from './reservationListQuery'

type ReservationScreenProps = ReservationsSectionProps & {
  readonly initialFilter?: TodayReservationFilter
}

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'create'; readonly itemIds: readonly string[] }
  | { readonly kind: 'detail'; readonly reservationId: string }

export function ReservationsSection({ service, ...props }: ReservationScreenProps) {
  if (!service) {
    return (
      <p role="alert" className="hm-surface mx-auto rounded-2xl p-6 text-sm">
        O serviço de reservas não está disponível neste ambiente.
      </p>
    )
  }
  // A troca de usuário, empresa ou destino inicial descarta todo o estado da seção.
  const key = [
    props.userId,
    props.companyId,
    props.initialReservationId ?? '',
    props.initialView ?? '',
    props.initialFilter?.status ?? '',
    props.initialFilter?.status === 'open' ? props.initialFilter.expiresThrough : '',
    props.initialItemIds?.join(',') ?? '',
  ].join(':')
  return <ReservationsWorkspace key={key} service={service} {...props} />
}

function initialViewFor({
  initialReservationId,
  initialView,
  initialItemIds = [],
}: Pick<ReservationsSectionProps, 'initialReservationId' | 'initialView' | 'initialItemIds'>): View {
  if (initialReservationId) {
    return { kind: 'detail', reservationId: initialReservationId }
  }
  if (initialView === 'create' || (initialView === undefined && initialItemIds.length > 0)) {
    return { kind: 'create', itemIds: initialItemIds }
  }
  return { kind: 'list' }
}

function ReservationsWorkspace({
  userId,
  companyId,
  service,
  initialReservationId = null,
  initialItemIds,
  initialView,
  initialFilter,
  detailBackLabel,
  onDetailBackOverride,
  onOpenInventoryItem,
  onOpenAcquisition,
  onOpenFinance,
  onConvertToSale,
  onOpenSale,
  onSessionExpired,
  onPendingMarkerChanged,
}: ReservationScreenProps & { readonly service: ReservationsService }) {
  // O marcador pendente é lido já na primeira renderização, antes de qualquer ação possível.
  const controller = useMemo(
    () => getPendingReservationController(service, userId, companyId),
    [companyId, service, userId],
  )
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const [view, setView] = useState<View>(() =>
    initialViewFor({ initialReservationId, initialView, initialItemIds }),
  )
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null)
  const [query, setQuery] = useState<ReservationScreenQuery>(() => ({ ...DEFAULT_RESERVATION_LIST_QUERY, ...initialFilter }))
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot.confirmed)

  useEffect(() => {
    controller.setHandlers({ onSessionExpired, onPendingMarkerChanged })
  }, [controller, onPendingMarkerChanged, onSessionExpired])

  const resolution = snapshot.resolution

  // Reserva criada: o formulário dá lugar ao detalhe da reserva confirmada.
  if (seenConfirmed !== snapshot.confirmed) {
    setSeenConfirmed(snapshot.confirmed)
    if (
      view.kind === 'create' &&
      resolution?.commandType === 'create_reservation' &&
      resolution.reservationId
    ) {
      setView({ kind: 'detail', reservationId: resolution.reservationId })
    }
  }

  const resolutionRef = useRef<HTMLDivElement>(null)
  const { show } = useToast()
  const notifiedConfirmation = useRef(snapshot.confirmed)
  const seenResolutionId = useRef(resolution?.id ?? null)

  useEffect(() => {
    if (resolution && notifiedConfirmation.current !== snapshot.confirmed) {
      notifiedConfirmation.current = snapshot.confirmed
      const message = {
        create_reservation: 'Reserva salva.',
        record_reservation_payment: 'Pagamento salvo.',
        record_reservation_refund: 'Devolução salva.',
        close_reservation: 'Encerramento salvo.',
      }[resolution.commandType]
      show(message, 'success')
    }
    const id = resolution?.id ?? null
    if (seenResolutionId.current !== id) {
      seenResolutionId.current = id
      resolutionRef.current?.focus()
    }
  }, [resolution, show, snapshot.confirmed])

  const viewedId = view.kind === 'detail' ? view.reservationId : null

  function openReservation(reservationId: string) {
    controller.dismissResolution()
    setView({ kind: 'detail', reservationId })
  }

  function backToList() {
    controller.dismissResolution()
    // Vindo da criação não há linha de origem: o foco vai para o título da lista.
    setReturnFocusId(viewedId ?? '')
    setView({ kind: 'list' })
  }

  return (
    <div className="hm-operations mx-auto flex w-full min-w-0 flex-col gap-4">
      <PendingReservationCommandPanel
        snapshot={snapshot}
        controller={controller}
        viewedReservationId={viewedId}
        onOpenReservation={openReservation}
      />

      {resolution ? (
        <div
          ref={resolutionRef}
          tabIndex={-1}
          role={resolution.tone === 'error' ? 'alert' : 'status'}
          className={`flex flex-wrap items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed ${
            resolution.tone === 'success'
              ? 'hm-badge-gain'
              : resolution.tone === 'info'
                ? 'hm-badge-action'
                : 'hm-badge-attention'
          }`}
        >
          {resolution.tone === 'success' ? (
            <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span className="min-w-0 flex-1 basis-48 break-words">{resolution.message}</span>
          {resolution.reservationId && resolution.reservationId !== viewedId ? (
            <button
              type="button"
              onClick={() => openReservation(resolution.reservationId!)}
              className={SECONDARY_BUTTON}
            >
              Abrir reserva
            </button>
          ) : null}
          <button type="button" onClick={controller.dismissResolution} className={SECONDARY_BUTTON}>
            Fechar aviso
          </button>
        </div>
      ) : null}

      {view.kind === 'detail' ? (
        <ReservationDetailView
          key={view.reservationId}
          companyId={companyId}
          reservationId={view.reservationId}
          service={service}
          controller={controller}
          snapshot={snapshot}
          backLabel={detailBackLabel ?? 'Voltar às reservas'}
          onBack={onDetailBackOverride ?? backToList}
          onOpenInventoryItem={onOpenInventoryItem}
          onOpenAcquisition={onOpenAcquisition}
          onOpenFinance={onOpenFinance}
          onConvertToSale={onConvertToSale}
          onOpenSale={onOpenSale}
        />
      ) : view.kind === 'create' ? (
        <ReservationCreateView
          companyId={companyId}
          service={service}
          controller={controller}
          snapshot={snapshot}
          initialItemIds={view.itemIds}
          onBack={backToList}
        />
      ) : (
        <ReservationListView
          companyId={companyId}
          service={service}
          controller={controller}
          revision={snapshot.revision}
          locked={snapshot.marker !== null}
          query={query}
          onQueryChange={setQuery}
          restoreFocusId={returnFocusId}
          onOpenReservation={openReservation}
          onCreate={() => {
            controller.dismissResolution()
            setView({ kind: 'create', itemIds: [] })
          }}
          onOpenInventoryItem={onOpenInventoryItem}
        />
      )}
    </div>
  )
}
