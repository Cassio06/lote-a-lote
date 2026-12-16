import { useToast } from '../ui/Toast'
import '../reservations/operationsLayout.css'
import { PageHeader } from '../layout/PageHeader'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { DEFAULT_EXCHANGE_LIST_QUERY, type ExchangeListQuery } from '../../domain/exchanges'
import type { ExchangesSectionProps, ExchangesService } from '../../exchanges/types'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, ArrowLeftIcon, CheckCircleIcon } from '../Icons'
import { ExchangeCreateView } from './ExchangeCreateView'
import { ExchangeDetailView } from './ExchangeDetailView'
import { ExchangeListView } from './ExchangeListView'
import { PendingExchangeCommandPanel } from './PendingExchangeCommandPanel'
import { getPendingExchangeController } from './pendingExchangeController'

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'create'; readonly itemIds: readonly string[] }
  | { readonly kind: 'detail'; readonly exchangeId: string }

type ExchangesSectionShellProps = ExchangesSectionProps & {
  readonly onViewedExchangeChange?: (exchangeId: string | null) => void
}

export function ExchangesSection({ service, ...props }: ExchangesSectionShellProps) {
  if (!service) {
    return (
      <p role="alert" className="hm-surface mx-auto rounded-2xl p-6 text-sm">
        O serviço de trocas não está disponível neste ambiente.
      </p>
    )
  }
  // A troca de usuário, empresa ou destino inicial descarta todo o estado da seção.
  const key = [
    props.userId,
    props.companyId,
    props.initialExchangeId ?? '',
    props.initialView ?? '',
    props.initialDeliveredItemIds?.join(',') ?? '',
  ].join(':')
  return <ExchangesWorkspace key={key} service={service} {...props} />
}

function initialViewFor({
  initialExchangeId,
  initialView,
  initialDeliveredItemIds = [],
}: Pick<ExchangesSectionProps, 'initialExchangeId' | 'initialView' | 'initialDeliveredItemIds'>): View {
  if (initialExchangeId) {
    return { kind: 'detail', exchangeId: initialExchangeId }
  }
  if (initialView === 'create' || (initialView === undefined && initialDeliveredItemIds.length > 0)) {
    return { kind: 'create', itemIds: initialDeliveredItemIds }
  }
  return { kind: 'list' }
}

function ExchangesWorkspace({
  userId,
  companyId,
  service,
  initialExchangeId = null,
  initialDeliveredItemIds,
  initialView,
  detailBackLabel,
  onDetailBackOverride,
  onOpenInventoryItem,
  onOpenAcquisition,
  onOpenSale,
  onOpenFinance,
  onSessionExpired,
  onPendingMarkerChanged,
  onViewedExchangeChange,
}: ExchangesSectionShellProps & { readonly service: ExchangesService }) {
  const { show } = useToast()
  // O marcador pendente é lido já na primeira renderização, antes de qualquer ação possível.
  const controller = useMemo(
    () => getPendingExchangeController(service, userId, companyId),
    [companyId, service, userId],
  )
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const [view, setView] = useState<View>(() =>
    initialViewFor({ initialExchangeId, initialView, initialDeliveredItemIds }),
  )
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null)
  const [query, setQuery] = useState<ExchangeListQuery>(DEFAULT_EXCHANGE_LIST_QUERY)
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot.confirmed)
  const [businessDate, setBusinessDate] = useState<string | null>(null)
  const [timezone, setTimezone] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    controller.setHandlers({ onSessionExpired, onPendingMarkerChanged, onSaved: (message) => show(message, 'success') })
  }, [controller, onPendingMarkerChanged, onSessionExpired, show])

  const resolution = snapshot.resolution

  // Troca confirmada: a tela de preenchimento dá lugar ao detalhe da troca gravada.
  if (seenConfirmed !== snapshot.confirmed) {
    setSeenConfirmed(snapshot.confirmed)
    if (view.kind === 'create' && resolution?.commandType === 'confirm_exchange' && resolution.exchangeId) {
      setView({ kind: 'detail', exchangeId: resolution.exchangeId })
    }
  }

  const resolutionRef = useRef<HTMLDivElement>(null)
  const seenResolutionId = useRef(resolution?.id ?? null)

  useEffect(() => {
    const id = resolution?.id ?? null
    if (seenResolutionId.current !== id) {
      seenResolutionId.current = id
      resolutionRef.current?.focus()
    }
  }, [resolution])

  useEffect(() => {
    if (view.kind === 'create') {
      headingRef.current?.focus()
    }
  }, [view.kind])

  const handleCompanyDay = useCallback((date: string, zone: string) => {
    setBusinessDate(date)
    setTimezone(zone)
  }, [])

  const viewedId = view.kind === 'detail' ? view.exchangeId : null

  useEffect(() => {
    onViewedExchangeChange?.(viewedId)
  }, [onViewedExchangeChange, viewedId])

  function openExchange(exchangeId: string) {
    controller.dismissResolution()
    setView({ kind: 'detail', exchangeId })
  }

  function backToList() {
    controller.dismissResolution()
    // Vindo da criação não há linha de origem: o foco vai para o título da lista.
    setReturnFocusId(viewedId ?? '')
    setView({ kind: 'list' })
  }

  const creating = view.kind === 'create'

  return (
    <div className="hm-operations mx-auto flex w-full min-w-0 flex-col gap-4">
      <PendingExchangeCommandPanel
        snapshot={snapshot}
        controller={controller}
        onOpenExchange={openExchange}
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
          {resolution.exchangeId && resolution.exchangeId !== viewedId ? (
            <button
              type="button"
              onClick={() => openExchange(resolution.exchangeId!)}
              className={SECONDARY_BUTTON}
            >
              Abrir troca
            </button>
          ) : null}
          <button type="button" onClick={controller.dismissResolution} className={SECONDARY_BUTTON}>
            Fechar aviso
          </button>
        </div>
      ) : null}

      {creating ? (
        <PageHeader
          title="Nova troca"
          headingRef={headingRef}
          context={businessDate ? (
            <>
              Data da empresa: {businessDate.split('-').reverse().join('/')}
              {timezone ? ` (${timezone})` : ''}
            </>
          ) : null}
          actions={(
          <button type="button" onClick={backToList} className={SECONDARY_BUTTON}>
            <ArrowLeftIcon className="h-4 w-4 shrink-0" />
            <span>Voltar às trocas</span>
          </button>
          )}
        />
      ) : null}

      {view.kind === 'detail' ? (
        <ExchangeDetailView
          key={view.exchangeId}
          companyId={companyId}
          exchangeId={view.exchangeId}
          service={service}
          controller={controller}
          snapshot={snapshot}
          backLabel={detailBackLabel ?? 'Voltar às trocas'}
          onBack={onDetailBackOverride ?? backToList}
          onOpenInventoryItem={onOpenInventoryItem}
          onOpenAcquisition={onOpenAcquisition}
          onOpenSale={onOpenSale}
          onOpenFinance={onOpenFinance}
        />
      ) : view.kind === 'create' ? (
        <ExchangeCreateView
          companyId={companyId}
          service={service}
          controller={controller}
          snapshot={snapshot}
          initialItemIds={view.itemIds}
          businessDate={businessDate}
          onCompanyDay={handleCompanyDay}
        />
      ) : (
        <ExchangeListView
          companyId={companyId}
          service={service}
          controller={controller}
          revision={snapshot.revision}
          locked={snapshot.marker !== null}
          query={query}
          onQueryChange={setQuery}
          restoreFocusId={returnFocusId}
          onOpenExchange={openExchange}
          onCreate={() => {
            controller.dismissResolution()
            setView({ kind: 'create', itemIds: [] })
          }}
        />
      )}
    </div>
  )
}
