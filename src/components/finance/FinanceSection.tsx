import { DocumentsSearch } from '../documents/Documents'
import { useToast } from '../ui/Toast'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { DEFAULT_FINANCE_QUERY, type FinanceQuery } from '../../domain/finance'
import type { AccountantPackageDeps } from '../../finance/accountantPackage'
import type { FinanceService } from '../../finance/types'
import { AlertTriangleIcon, CheckCircleIcon } from '../Icons'
import { FinanceOverviewView } from './FinanceOverviewView'
import { FiscalRevenuePanel } from './FiscalRevenuePanel'
import { ManagerialResultPanel } from './ManagerialResultPanel'
import { SECONDARY_BUTTON } from './financeStyles'
import { ObligationDetailView } from './ObligationDetailView'
import { PendingFinanceCommandPanel } from './PendingFinanceCommandPanel'
import { getPendingFinanceController } from './pendingFinanceController'

export interface FinanceClosingDestination {
  readonly target: 'payables' | 'das' | 'expenses' | 'expense_receipts' | 'tax_reserve' | 'mei_revenue' | 'opening' | 'accountant_package'
  readonly month: string
}

export interface FinanceSectionProps {
  readonly userId: string
  readonly companyId: string
  readonly companyName?: string
  readonly service: FinanceService | null
  readonly accountantPackageDeps?: AccountantPackageDeps
  readonly initialObligationId?: string | null
  readonly focusFiscalLimit?: boolean
  readonly focusMeiObligations?: boolean
  readonly closingDestination?: FinanceClosingDestination
  readonly onClosingDestinationConsumed?: () => void
  /** Recorte inicial opcional (intervalo de caixa, origem e situação da obrigação). */
  readonly initialQuery?: FinanceQuery
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenReservation?: (reservationId: string) => void
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenExchange?: (exchangeId: string) => void
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

function serializeFinanceQuery(query?: FinanceQuery): string {
  if (!query) return ''
  return [query.dateFrom, query.dateTo, query.origin, query.obligationStatus].join('|')
}

export function FinanceSection({ service, ...props }: FinanceSectionProps) {
  if (!service) {
    return (
      <p role="alert" className="hm-surface mx-auto rounded-2xl p-6 text-sm">
        O serviço financeiro não está disponível neste ambiente.
      </p>
    )
  }
  // A troca de usuário, empresa ou destino inicial descarta todo o estado da seção.
  return (
    <FinanceWorkspace
      key={`${props.userId}:${props.companyId}:${props.initialObligationId ?? ''}:${serializeFinanceQuery(props.initialQuery)}`}
      service={service}
      {...props}
    />
  )
}

function FinanceWorkspace({
  userId,
  companyId,
  companyName,
  service,
  accountantPackageDeps,
  initialObligationId = null,
  focusFiscalLimit = false,
  focusMeiObligations = false,
  closingDestination,
  onClosingDestinationConsumed,
  initialQuery,
  onOpenAcquisition,
  onOpenInventoryItem,
  onOpenReservation,
  onOpenSale,
  onOpenExchange,
  onSessionExpired,
  onPendingMarkerChanged,
}: FinanceSectionProps & { readonly service: FinanceService }) {
  const { show } = useToast()
  // O marcador pendente é lido já na primeira renderização, antes de qualquer ação possível.
  const controller = useMemo(
    () => getPendingFinanceController(service, userId, companyId),
    [companyId, service, userId],
  )
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const [selectedId, setSelectedId] = useState<string | null>(initialObligationId)
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null)
  const [query, setQuery] = useState<FinanceQuery>(() => initialQuery ?? DEFAULT_FINANCE_QUERY)

  useEffect(() => {
    controller.setHandlers({ onSessionExpired, onPendingMarkerChanged, onSaved: (message) => show(message, 'success') })
  }, [controller, onPendingMarkerChanged, onSessionExpired, show])

  const resolution = snapshot.resolution
  const resolutionRef = useRef<HTMLDivElement>(null)
  const seenResolutionId = useRef(resolution?.id ?? null)

  useEffect(() => {
    const id = resolution?.id ?? null
    if (seenResolutionId.current !== id) {
      seenResolutionId.current = id
      resolutionRef.current?.focus()
    }
  }, [resolution])

  function openObligation(obligationId: string) {
    controller.dismissResolution()
    setSelectedId(obligationId)
  }

  function backToOverview() {
    controller.dismissResolution()
    setReturnFocusId(selectedId)
    setSelectedId(null)
  }

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-5">
      <PendingFinanceCommandPanel
        snapshot={snapshot}
        controller={controller}
        viewedObligationId={selectedId}
        onOpenObligation={openObligation}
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
          {resolution.obligationId && resolution.obligationId !== selectedId ? (
            <button
              type="button"
              onClick={() => openObligation(resolution.obligationId!)}
              className={SECONDARY_BUTTON}
            >
              Abrir obrigação
            </button>
          ) : null}
          <button type="button" onClick={controller.dismissResolution} className={SECONDARY_BUTTON}>
            Fechar aviso
          </button>
        </div>
      ) : null}

      {selectedId === null && <DocumentsSearch companyId={companyId} />}
      {selectedId === null && service.queryFiscalRevenue && service.manageFiscalSettings && (
        <FiscalRevenuePanel companyId={companyId} query={service.queryFiscalRevenue} controller={controller}
          locked={snapshot.marker !== null || snapshot.activity !== 'idle'} revision={snapshot.revision}
          focusOnMount={focusFiscalLimit || closingDestination?.target === 'mei_revenue'}
          initialYear={closingDestination?.target === 'mei_revenue' ? Number(closingDestination.month.slice(0, 4)) : undefined} />
      )}

      {selectedId ? (
        <ObligationDetailView
          key={selectedId}
          companyId={companyId}
          obligationId={selectedId}
          service={service}
          controller={controller}
          snapshot={snapshot}
          onBack={backToOverview}
          onOpenAcquisition={onOpenAcquisition}
          onOpenInventoryItem={onOpenInventoryItem}
        />
      ) : (
        <FinanceOverviewView
          companyId={companyId}
          companyName={companyName}
          service={service}
          accountantPackageDeps={accountantPackageDeps}
          controller={controller}
          snapshot={snapshot}
          revision={snapshot.revision}
          focusMeiObligations={focusMeiObligations}
          closingDestination={closingDestination}
          onClosingDestinationConsumed={onClosingDestinationConsumed}
          query={query}
          onQueryChange={setQuery}
          restoreFocusId={returnFocusId}
          onOpenObligation={openObligation}
          onOpenAcquisition={onOpenAcquisition}
          onOpenInventoryItem={onOpenInventoryItem}
          onOpenReservation={onOpenReservation}
          onOpenSale={onOpenSale}
          onOpenExchange={onOpenExchange}
        />
      )}

      {selectedId === null ? (
        <ManagerialResultPanel
          companyId={companyId}
          service={service}
          dateFrom={query.dateFrom}
          dateTo={query.dateTo}
          revision={snapshot.revision}
          onOpenSale={onOpenSale}
          onOpenInventoryItem={onOpenInventoryItem}
          onSessionExpired={controller.expireSession}
        />
      ) : null}
    </div>
  )
}
