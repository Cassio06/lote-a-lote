import { useToast } from '../ui/Toast'
import '../reservations/operationsLayout.css'
import { PageHeader } from '../layout/PageHeader'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { DEFAULT_SALE_LIST_QUERY, type SaleListQuery } from '../../domain/sales'
import type { SalesSectionProps, SalesService } from '../../sales/types'
import {
  PendingAdjustmentPanel,
  clearAdjustmentMarkersOutsideScope,
  focusAdjustmentsHeading,
  getAdjustmentCommandController,
  hasAdjustmentOperations,
  useAdjustmentSnapshot,
  type ItemVersionSource,
} from '../adjustments'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { LegacySalesView } from './LegacySalesView'
import { AlertTriangleIcon, ArrowLeftIcon, CheckCircleIcon } from '../Icons'
import { ConversionSaleView } from './ConversionSaleView'
import { DirectSaleView } from './DirectSaleView'
import { PendingSaleCommandPanel } from './PendingSaleCommandPanel'
import { getPendingSaleController } from './pendingSaleController'
import { SaleDetailView } from './SaleDetailView'
import { SaleListView } from './SaleListView'
import { WarrantyList, type WarrantyQuery } from './Warranties'

type View =
  | { readonly kind: 'history' }
  | { readonly kind: 'warranties' }
  | { readonly kind: 'list' }
  | { readonly kind: 'direct'; readonly itemIds: readonly string[] }
  | { readonly kind: 'conversion'; readonly reservationId: string | null }
  | { readonly kind: 'detail'; readonly saleId: string; readonly fromWarranties?: boolean }

type SalesSectionShellProps = SalesSectionProps & {
  readonly onViewedSaleChange?: (saleId: string | null) => void
  /**
   * Estoque, só para ler a versão vigente das unidades antes de confirmar uma devolução física.
   * Sem ele a devolução física fica bloqueada; a versão gravada na venda nunca a substitui.
   */
  readonly inventoryService?: ItemVersionSource | null
}

function serializeSaleListQuery(query?: SaleListQuery): string {
  if (!query) return ''
  return [
    query.receivableStatus,
    query.originKind,
    query.chargeStatus,
    query.costCompleteness,
    query.dateFrom,
    query.dateTo,
    query.search,
    String(query.page),
    String(query.limit),
  ].join('|')
}

export function SalesSection({ service, ...props }: SalesSectionShellProps) {
  if (!service) {
    return (
      <p role="alert" className="hm-surface mx-auto rounded-2xl p-6 text-sm">
        O serviço de vendas não está disponível neste ambiente.
      </p>
    )
  }
  // A troca de usuário, empresa ou destino inicial descarta todo o estado da seção.
  const key = [
    props.userId,
    props.companyId,
    props.initialSaleId ?? '',
    props.initialReservationId ?? '',
    props.initialView ?? '',
    props.initialItemIds?.join(',') ?? '',
    serializeSaleListQuery(props.initialQuery),
  ].join(':')
  return <SalesWorkspace key={key} service={service} {...props} />
}

function initialViewFor({
  initialSaleId,
  initialReservationId,
  initialView,
  initialItemIds = [],
}: Pick<
  SalesSectionProps,
  'initialSaleId' | 'initialReservationId' | 'initialView' | 'initialItemIds'
>): View {
  if (initialSaleId) {
    return { kind: 'detail', saleId: initialSaleId }
  }
  if (initialView === 'convert_reservation' || (initialView === undefined && initialReservationId)) {
    return { kind: 'conversion', reservationId: initialReservationId ?? null }
  }
  if (initialView === 'create_direct' || (initialView === undefined && initialItemIds.length > 0)) {
    return { kind: 'direct', itemIds: initialItemIds }
  }
  return { kind: 'list' }
}

function SalesWorkspace({
  userId,
  companyId,
  service,
  initialSaleId = null,
  initialItemIds,
  initialReservationId = null,
  initialView,
  initialQuery,
  detailBackLabel,
  onDetailBackOverride,
  onOpenInventoryItem,
  onOpenAcquisition,
  onOpenReservation,
  onOpenExchange,
  onOpenFinance,
  onSessionExpired,
  onPendingMarkerChanged,
  onViewedSaleChange,
  inventoryService = null,
}: SalesSectionShellProps & { readonly service: SalesService }) {
  // O marcador pendente é lido já na primeira renderização, antes de qualquer ação possível.
  const controller = useMemo(
    () => getPendingSaleController(service, userId, companyId),
    [companyId, service, userId],
  )
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  // Ajustes pós-venda: só existem quando o serviço do ambiente oferece todas as operações.
  const adjustmentController = useMemo(
    () => (hasAdjustmentOperations(service) ? getAdjustmentCommandController(service, userId, companyId) : null),
    [companyId, service, userId],
  )
  const adjustmentSnapshot = useAdjustmentSnapshot(adjustmentController)
  const [view, setView] = useState<View>(() =>
    initialViewFor({ initialSaleId, initialReservationId, initialView, initialItemIds }),
  )
  const [warrantyQuery, setWarrantyQuery] = useState<WarrantyQuery>({ filter: 'alerts', offset: 0 })
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null)
  const [query, setQuery] = useState<SaleListQuery>(() => initialQuery ?? DEFAULT_SALE_LIST_QUERY)
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot.confirmed)
  const [businessDate, setBusinessDate] = useState<string | null>(null)
  const [timezone, setTimezone] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    controller.setHandlers({ onSessionExpired, onPendingMarkerChanged })
  }, [controller, onPendingMarkerChanged, onSessionExpired])

  useEffect(() => {
    adjustmentController?.setHandlers({ onSessionExpired, onPendingMarkerChanged })
  }, [adjustmentController, onPendingMarkerChanged, onSessionExpired])

  // Marcadores de outro usuário ou empresa não sobrevivem à troca de contexto na mesma aba.
  useEffect(() => {
    clearAdjustmentMarkersOutsideScope(userId, companyId)
  }, [companyId, userId])

  const resolution = snapshot.resolution

  // Venda confirmada: a tela de preenchimento dá lugar ao detalhe da venda gravada.
  if (seenConfirmed !== snapshot.confirmed) {
    setSeenConfirmed(snapshot.confirmed)
    if (
      (view.kind === 'direct' || view.kind === 'conversion') &&
      resolution?.commandType === 'confirm_sale' &&
      resolution.saleId
    ) {
      setView({ kind: 'detail', saleId: resolution.saleId })
    }
  }

  const resolutionRef = useRef<HTMLDivElement>(null)
  const { show } = useToast()
  const notifiedConfirmation = useRef(snapshot.confirmed)
  const notifiedAdjustment = useRef(adjustmentSnapshot?.confirmed ?? 0)
  const seenResolutionId = useRef(resolution?.id ?? null)

  useEffect(() => {
    if (!adjustmentSnapshot?.resolution || adjustmentSnapshot.confirmed === notifiedAdjustment.current) return
    notifiedAdjustment.current = adjustmentSnapshot.confirmed
    show({
      record_sale_adjustment: 'Ajuste da venda salvo.',
      record_sale_refund: 'Devolução da venda salva.',
      record_sale_charge_recovery: 'Recuperação da taxa salva.',
    }[adjustmentSnapshot.resolution.commandType], 'success')
  }, [adjustmentSnapshot, show])

  useEffect(() => {
    if (resolution && notifiedConfirmation.current !== snapshot.confirmed) {
      notifiedConfirmation.current = snapshot.confirmed
      const message = {
        confirm_sale: 'Venda salva.',
        record_sale_receipt: 'Recebimento salvo.',
        record_sale_charge_settlement: 'Pagamento de taxa salvo.',
        record_sale_warranty: 'Garantia atualizada.',
        correct_sale_invoice: 'Nota fiscal atualizada.',
      }[resolution.commandType]
      show(message, 'success')
    }
    const id = resolution?.id ?? null
    if (seenResolutionId.current !== id) {
      seenResolutionId.current = id
      resolutionRef.current?.focus()
    }
  }, [resolution, show, snapshot.confirmed])

  useEffect(() => {
    if (view.kind === 'direct' || view.kind === 'conversion') {
      headingRef.current?.focus()
    }
  }, [view.kind])

  const handleCompanyDay = useCallback((date: string, zone: string) => {
    setBusinessDate(date)
    setTimezone(zone)
  }, [])

  const viewedId = view.kind === 'detail' ? view.saleId : null

  useEffect(() => {
    onViewedSaleChange?.(viewedId)
  }, [onViewedSaleChange, viewedId])

  function openSale(saleId: string) {
    controller.dismissResolution()
    setView({ kind: 'detail', saleId, fromWarranties: view.kind === 'warranties' })
  }

  function createDirectSale() {
    controller.dismissResolution()
    setView({ kind: 'direct', itemIds: [] })
  }

  function backToList() {
    controller.dismissResolution()
    // Vindo da criação não há linha de origem: o foco vai para o título da lista.
    setReturnFocusId(viewedId ?? '')
    setView({ kind: 'list' })
  }

  const composing = view.kind === 'direct' || view.kind === 'conversion'

  return (
    <div className="hm-operations mx-auto flex w-full min-w-0 flex-col gap-4">
      <PendingSaleCommandPanel
        snapshot={snapshot}
        controller={controller}
        viewedSaleId={viewedId}
        onOpenSale={openSale}
        onOpenReservation={onOpenReservation}
      />

      {adjustmentController && adjustmentSnapshot ? (
        <PendingAdjustmentPanel
          snapshot={adjustmentSnapshot}
          controller={adjustmentController}
          viewedSaleId={viewedId}
          onOpenSale={openSale}
          onResolutionDismissed={focusAdjustmentsHeading}
        />
      ) : null}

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
          {resolution.saleId && resolution.saleId !== viewedId ? (
            <button type="button" onClick={() => openSale(resolution.saleId!)} className={SECONDARY_BUTTON}>
              Abrir venda
            </button>
          ) : null}
          <button type="button" onClick={controller.dismissResolution} className={SECONDARY_BUTTON}>
            Fechar aviso
          </button>
        </div>
      ) : null}

      {composing ? (
        <PageHeader
          title={view.kind === 'conversion' ? 'Converter reserva em venda' : 'Nova venda'}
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
            <span>Voltar às vendas</span>
          </button>
          )}
        />
      ) : null}

      {service.listLegacySales && (view.kind === 'list' || view.kind === 'history') ? (
        <div role="group" aria-label="Origem das vendas" className="flex flex-wrap gap-2">
          <button type="button" aria-pressed={view.kind === 'list'}
            className={SECONDARY_BUTTON + ' aria-pressed:border-[var(--hm-action)] aria-pressed:text-[var(--hm-action)]'}
            onClick={() => setView({ kind: 'list' })}>Vendas</button>
          <button type="button" aria-pressed={view.kind === 'history'}
            className={SECONDARY_BUTTON + ' aria-pressed:border-[var(--hm-action)] aria-pressed:text-[var(--hm-action)]'}
            onClick={() => setView({ kind: 'history' })}>Histórico (planilhas)</button>
        </div>
      ) : null}

      {view.kind === 'history' && service.listLegacySales ? (
        <LegacySalesView companyId={companyId} read={service.listLegacySales} controller={controller} />
      ) : view.kind === 'warranties' ? (
        <WarrantyList key={snapshot.revision} companyId={companyId} service={service} controller={controller}
          query={warrantyQuery} onChange={setWarrantyQuery} onBack={backToList} onOpen={openSale} />
      ) : view.kind === 'detail' ? (
        <SaleDetailView
          key={view.saleId}
          companyId={companyId}
          saleId={view.saleId}
          service={service}
          controller={controller}
          snapshot={snapshot}
          adjustmentController={adjustmentController}
          adjustmentSnapshot={adjustmentSnapshot}
          inventoryService={inventoryService}
          backLabel={view.fromWarranties ? 'Voltar às garantias' : detailBackLabel ?? 'Voltar às vendas'}
          onBack={view.fromWarranties ? () => setView({ kind: 'warranties' }) : onDetailBackOverride ?? backToList}
          onCreateDirect={createDirectSale}
          onOpenInventoryItem={onOpenInventoryItem}
          onOpenAcquisition={onOpenAcquisition}
          onOpenReservation={onOpenReservation}
          onOpenExchange={onOpenExchange}
          onOpenFinance={onOpenFinance}
        />
      ) : view.kind === 'direct' ? (
        <DirectSaleView
          companyId={companyId}
          service={service}
          controller={controller}
          snapshot={snapshot}
          initialItemIds={view.itemIds}
          businessDate={businessDate}
          onCompanyDay={handleCompanyDay}
        />
      ) : view.kind === 'conversion' ? (
        <ConversionSaleView
          companyId={companyId}
          service={service}
          controller={controller}
          snapshot={snapshot}
          initialReservationId={view.reservationId}
          businessDate={businessDate}
          onCompanyDay={handleCompanyDay}
          onOpenReservation={onOpenReservation}
        />
      ) : (
        <SaleListView
          companyId={companyId}
          service={service}
          controller={controller}
          revision={snapshot.revision}
          locked={snapshot.marker !== null}
          query={query}
          onQueryChange={setQuery}
          restoreFocusId={returnFocusId}
          onOpenSale={openSale}
          onWarranties={service.queryWarranties ? () => {
            controller.dismissResolution()
            setWarrantyQuery({ filter: 'alerts', offset: 0 })
            setView({ kind: 'warranties' })
          } : undefined}
          onCreateDirect={createDirectSale}
          onConvertReservation={() => {
            controller.dismissResolution()
            setView({ kind: 'conversion', reservationId: null })
          }}
        />
      )}
    </div>
  )
}
