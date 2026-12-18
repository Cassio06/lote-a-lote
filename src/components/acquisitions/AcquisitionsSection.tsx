import { useToast } from '../ui/Toast'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { formatBrlCents } from '../../domain/acquisitions'
import { InfoHint } from '../ui/InfoHint'
import { StatStrip } from '../ui/StatStrip'
import { useCallback, useEffect, useState } from 'react'
import {
  clearAllPendingCommandMarkers,
  clearPendingCommandMarker,
  loadPendingCommandMarker,
  type PendingCommandMarker,
} from '../../acquisitions/pendingCommandStorage'
import type {
  AcquisitionSummary,
  AcquisitionsService,
  CreateAcquisitionResult,
} from '../../acquisitions/types'
import type { Bi03AnalyticsService } from '../../analytics'
import type { FinanceService } from '../../finance/types'
import { useLotRecovery } from '../lot-profit/useLotRecovery'
import { AlertTriangleIcon, CheckCircleIcon, PlusIcon, RefreshIcon } from '../Icons'
import { AcquisitionCreateWizard } from './AcquisitionCreateWizard'
import { AcquisitionDetailView } from './AcquisitionDetailView'
import { PageHeader } from '../layout/PageHeader'
import { AcquisitionList } from './AcquisitionList'
import { SupplierPending, SuppliersPanel } from './SuppliersPanel'
import { useSupplierOperations, type SupplierUI } from './useSupplierOperations'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'

const LIST_UI_PAGE_SIZE = 50

interface AcquisitionsSectionProps {
  readonly userId: string
  readonly companyId: string
  readonly service: AcquisitionsService | null
  readonly financeService?: FinanceService | null
  readonly initialView?: 'list' | 'create'
  readonly initialDetail?: { readonly acquisitionId: string; readonly banner: string | null } | null
  readonly detailBackLabel?: string
  readonly onDetailBackOverride?: () => void
  readonly onOpenObligation?: (obligationId: string) => void
  readonly autoReconciling?: boolean
  readonly initialReconcileFeedback?: {
    readonly kind: 'status' | 'error'
    readonly message: string
  } | null
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
  /** Leitura do BI-03 para mostrar a recuperação dos lotes (D-28). Ausente: sem recuperação na tela. */
  readonly recoveryService?: Bi03AnalyticsService | null
  readonly recoveryServiceLoading?: boolean
}

type ViewMode =
  | { readonly kind: 'list' }
  | { readonly kind: 'suppliers'; readonly supplierId?: string }
  | { readonly kind: 'create'; readonly quick?: boolean }
  | { readonly kind: 'detail'; readonly acquisitionId: string; readonly banner?: string | null; readonly supplierBackId?: string }

type ListState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'loaded'
      readonly items: readonly AcquisitionSummary[]
      readonly totalCount: number
      readonly hasMore: boolean
      readonly loadingMore: boolean
    }

export function AcquisitionsSection(props: AcquisitionsSectionProps) {
  return <ScopedAcquisitions key={`${props.userId}:${props.companyId}`} {...props} />
}

function ScopedAcquisitions(props: AcquisitionsSectionProps) {
  const { service, userId, companyId, onSessionExpired } = props
  const operations = useSupplierOperations(service?.suppliers, userId, companyId, onSessionExpired)
  const supplierUI = service?.suppliers ? { companyId, service: service.suppliers, operations } : undefined
  return <div className="grid min-w-0 gap-4">
    {supplierUI && <SupplierPending operations={operations} />}
    <AcquisitionsContent {...props} supplierUI={supplierUI} />
  </div>
}

function AcquisitionsContent({
  userId,
  companyId,
  service,
  financeService = null,
  initialView = 'list',
  initialDetail = null,
  detailBackLabel,
  onDetailBackOverride,
  onOpenObligation,
  autoReconciling = false,
  initialReconcileFeedback = null,
  onSessionExpired,
  onPendingMarkerChanged,
  recoveryService,
  recoveryServiceLoading = false,
  supplierUI,
}: AcquisitionsSectionProps & { supplierUI?: SupplierUI }) {
  const { show } = useToast()
  const { state: recovery, refresh: refreshRecovery } = useLotRecovery(recoveryService, recoveryServiceLoading, companyId)
  const [confirmation, setConfirmation] = useState<boolean>(false)
  const [pendingMarker, setPendingMarker] = useState<PendingCommandMarker | null>(() =>
    loadPendingCommandMarker(userId, companyId),
  )
  const [view, setView] = useState<ViewMode>(() => {
    if (initialDetail) {
      return {
        kind: 'detail',
        acquisitionId: initialDetail.acquisitionId,
        banner: initialDetail.banner,
      }
    }
    // Se houver confirmação pendente de reconciliação, abre lista para reconciliar antes de nova compra.
    if (initialView === 'create' && !loadPendingCommandMarker(userId, companyId)) {
      return { kind: 'create' }
    }
    return { kind: 'list' }
  })
  const [listState, setListState] = useState<ListState>(() =>
    service
      ? { status: 'loading' }
      : { status: 'error', message: 'Serviço de aquisições não está disponível neste ambiente.' },
  )
  const [reloadToken, setReloadToken] = useState(0)
  const [reconciling, setReconciling] = useState(false)
  const [abandoning, setAbandoning] = useState(false)
  const [reconcileMessage, setReconcileMessage] = useState<string | null>(() =>
    initialReconcileFeedback?.kind === 'status' ? initialReconcileFeedback.message : null,
  )
  const [reconcileError, setReconcileError] = useState<string | null>(() =>
    initialReconcileFeedback?.kind === 'error' ? initialReconcileFeedback.message : null,
  )

  const syncPendingMarker = useCallback(() => {
    setPendingMarker(loadPendingCommandMarker(userId, companyId))
    onPendingMarkerChanged?.()
  }, [companyId, onPendingMarkerChanged, userId])

  const triggerListReload = useCallback(() => {
    if (!service) {
      setListState({
        status: 'error',
        message: 'Serviço de aquisições não está disponível neste ambiente.',
      })
      return
    }
    setListState({ status: 'loading' })
    setReloadToken((prev) => prev + 1)
  }, [service])

  useEffect(() => {
    if (view.kind !== 'list' || !service) {
      return
    }

    let active = true
    async function fetchFirstPage() {
      if (service!.listAcquisitionsPage) {
        const result = await service!.listAcquisitionsPage(companyId, {
          limit: LIST_UI_PAGE_SIZE,
          offset: 0,
        })
        if (!active) return
        if (!result.ok) {
          if (result.code === 'session_expired') {
            clearAllPendingCommandMarkers()
            onSessionExpired()
            return
          }
          setListState({ status: 'error', message: result.message })
          return
        }
        setListState({
          status: 'loaded',
          items: result.data.items,
          totalCount: result.data.totalCount,
          hasMore: result.data.hasMore,
          loadingMore: false,
        })
        return
      }

      const result = await service!.listAcquisitions(companyId)
      if (!active) return
      if (!result.ok) {
        if (result.code === 'session_expired') {
          clearAllPendingCommandMarkers()
          onSessionExpired()
          return
        }
        setListState({ status: 'error', message: result.message })
        return
      }
      setListState({
        status: 'loaded',
        items: result.data,
        totalCount: result.data.length,
        hasMore: false,
        loadingMore: false,
      })
    }

    void fetchFirstPage()
    return () => {
      active = false
    }
  }, [companyId, onSessionExpired, reloadToken, service, view.kind])

  async function handleLoadMore() {
    if (
      !service?.listAcquisitionsPage ||
      listState.status !== 'loaded' ||
      !listState.hasMore ||
      listState.loadingMore
    ) {
      return
    }

    const currentItems = listState.items
    setListState({ ...listState, loadingMore: true })

    const result = await service.listAcquisitionsPage(companyId, {
      limit: LIST_UI_PAGE_SIZE,
      offset: currentItems.length,
    })

    if (!result.ok) {
      if (result.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        onSessionExpired()
        return
      }
      setListState({ status: 'error', message: result.message })
      return
    }

    const existingIds = new Set(currentItems.map((entry) => entry.acquisition.id))
    const merged = [
      ...currentItems,
      ...result.data.items.filter((entry) => !existingIds.has(entry.acquisition.id)),
    ]
    setListState({
      status: 'loaded',
      items: merged,
      totalCount: result.data.totalCount,
      hasMore: result.data.hasMore,
      loadingMore: false,
    })
  }

  async function handleVerifyPendingCommand() {
    if (!pendingMarker || !service?.checkIdempotentCommandResult) {
      return
    }

    setReconciling(true)
    setReconcileError(null)
    setReconcileMessage(null)

    const res = await service.checkIdempotentCommandResult(
      companyId,
      pendingMarker.commandType,
      pendingMarker.idempotencyKey,
    )

    setReconciling(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setReconcileError(res.message)
      return
    }

    if (res.data.status === 'completed') {
      refreshRecovery()
      clearPendingCommandMarker(userId, companyId)
      syncPendingMarker()
      show(res.data.commandType === 'create_acquisition_with_items' ? 'Aquisição salva.' : 'Distribuição de custo salva.', 'success')
      const targetId = res.data.result.acquisitionId
      const banner =
        res.data.commandType === 'create_acquisition_with_items'
          ? 'Confirmação anterior recuperada com segurança: a aquisição já estava gravada no banco (sem duplicação).'
          : 'Alocação inicial anterior recuperada com segurança: já estava confirmada no banco.'
      setView({
        kind: 'detail',
        acquisitionId: targetId,
        banner,
      })
      return
    }

    if (res.data.status === 'abandoned') {
      clearPendingCommandMarker(userId, companyId)
      syncPendingMarker()
      setReconcileMessage(
        'A tentativa anterior já estava cancelada definitivamente no servidor. Você pode iniciar uma nova operação com segurança.',
      )
      triggerListReload()
      return
    }

    if (res.data.status === 'in_progress') {
      // Transação em andamento no servidor: mantém marcador e trava!
      setReconcileError(
        'A confirmação anterior ainda está em processamento no servidor. Aguarde instantes e clique novamente em "Verificar confirmação pendente".',
      )
      return
    }

    // Recibo ausente ('not_found') mantém marcador e trava até recuperar ou cancelar definitivamente no servidor.
    setReconcileError(
      'Nenhum recibo confirmado até o momento — a tentativa anterior pode estar atrasada. Verifique novamente ou cancele definitivamente a tentativa anterior no servidor para liberar novas operações.',
    )
  }

  async function handleAbandonPendingCommand() {
    if (!pendingMarker || !service?.abandonIdempotentCommand) {
      return
    }

    setAbandoning(true)
    setReconcileError(null)
    setReconcileMessage(null)

    const res = await service.abandonIdempotentCommand(
      companyId,
      pendingMarker.commandType,
      pendingMarker.idempotencyKey,
    )

    setAbandoning(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setReconcileError(res.message)
      return
    }

    clearPendingCommandMarker(userId, companyId)
    syncPendingMarker()

    if (res.data.outcome === 'completed') {
      refreshRecovery()
      show(res.data.commandType === 'create_acquisition_with_items' ? 'Aquisição salva.' : 'Distribuição de custo salva.', 'success')
      const targetId = res.data.result.acquisitionId
      const banner =
        res.data.commandType === 'create_acquisition_with_items'
          ? 'A confirmação anterior concluiu no servidor antes do cancelamento — aquisição recuperada sem duplicação.'
          : 'A alocação anterior concluiu no servidor antes do cancelamento — recuperada com segurança.'
      setView({
        kind: 'detail',
        acquisitionId: targetId,
        banner,
      })
      return
    }

    setReconcileMessage(
      'Tentativa anterior cancelada definitivamente no servidor (chegadas atrasadas serão bloqueadas). Você já pode iniciar uma nova operação.',
    )
    triggerListReload()
  }

  function returnToList() {
    syncPendingMarker()
    setListState(
      service
        ? { status: 'loading' }
        : { status: 'error', message: 'Serviço de aquisições não está disponível neste ambiente.' },
    )
    setView({ kind: 'list' })
    setReloadToken((prev) => prev + 1)
  }

  function handleCreated(result: CreateAcquisitionResult, customBanner?: string) {
    refreshRecovery()
    show('Aquisição salva.', 'success')
    syncPendingMarker()
    const banner =
      customBanner ??
      (result.replayed
        ? `Confirmação anterior recuperada sem duplicar registros (${result.itemCount} ${result.itemCount === 1 ? 'unidade' : 'unidades'}).`
        : `Aquisição confirmada com ${result.itemCount} ${result.itemCount === 1 ? 'unidade física' : 'unidades físicas'} e ${result.itemCount} ${result.itemCount === 1 ? 'evento de entrada' : 'eventos de entrada'}.`)
    setView({
      kind: 'detail',
      acquisitionId: result.acquisitionId,
      banner,
    })
  }

  if (view.kind === 'create') {
    if (!service) {
      return (
        <section role="alert" className="hm-surface mx-auto max-w-3xl rounded-2xl p-6">
          <h1 className="text-lg font-bold text-[var(--hm-text)]">Serviço indisponível</h1>
          <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">
            Não é possível cadastrar aquisições sem conexão ao banco autorizado.
          </p>
        </section>
      )
    }

    return (
      <AcquisitionCreateWizard
        quick={view.quick}
        userId={userId}
        companyId={companyId}
        service={service}
        supplierUI={supplierUI}
        onCancel={returnToList}
        onCreated={handleCreated}
        onSessionExpired={onSessionExpired}
        onPendingMarkerChanged={syncPendingMarker}
      />
    )
  }

  if (view.kind === 'detail') {
    if (!service) {
      return null
    }
    return (
      <AcquisitionDetailView
        userId={userId}
        companyId={companyId}
        acquisitionId={view.acquisitionId}
        service={service}
        supplierUI={supplierUI}
        financeService={financeService}
        initialBanner={view.banner ?? null}
        backLabel={view.supplierBackId ? 'Voltar ao fornecedor' : onDetailBackOverride ? (detailBackLabel ?? 'Voltar ao item no estoque') : undefined}
        onBack={view.supplierBackId ? () => setView({ kind: 'suppliers', supplierId: view.supplierBackId }) : (onDetailBackOverride ?? returnToList)}
        onOpenObligation={onOpenObligation}
        onSessionExpired={onSessionExpired}
        onPendingMarkerChanged={syncPendingMarker}
        onAllocationCompleted={refreshRecovery}
        recovery={recovery}
      />
    )
  }

  const supplierTab = view.kind === 'suppliers'
  const tabs = supplierUI && <nav className="flex flex-wrap gap-2" aria-label="Compras">
    <button aria-pressed={!supplierTab} className={supplierTab ? SECONDARY_BUTTON : PRIMARY_BUTTON}
      onClick={returnToList}>Compras</button>
    <button aria-pressed={supplierTab} className={supplierTab ? PRIMARY_BUTTON : SECONDARY_BUTTON}
      onClick={() => setView({ kind: 'suppliers' })}>Fornecedores</button>
  </nav>

  if (supplierTab && supplierUI) return <div className="mx-auto grid w-full min-w-0 gap-4">
    <PageHeader title="Aquisições" />
    {tabs}
    <SuppliersPanel key={supplierUI.operations.recovered} ui={supplierUI} initialSupplierId={view.supplierId}
      onOpenAcquisition={(acquisitionId, supplierBackId) => setView({ kind: 'detail', acquisitionId, supplierBackId })} />
  </div>

  const loaded = listState.status === 'loaded' ? listState : null
  const items = loaded?.items ?? []
  const partialNote = loaded && items.length < loaded.totalCount ? 'Aquisições carregadas' : undefined
  const contracted = items.every(({ acquisition }) => acquisition.contracted_amount_cents !== null)
    ? items.reduce((sum, { acquisition }) => sum + BigInt(acquisition.contracted_amount_cents ?? 0), 0n)
    : null
  const allocated = items.every(({ allocatedSumCents }) => allocatedSumCents !== null)
    ? items.reduce((sum, { allocatedSumCents }) => sum + BigInt(allocatedSumCents ?? 0), 0n)
    : null

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title="Aquisições"
        hint={<InfoHint label="Sobre aquisições">Compras, unidades físicas e alocação de custo.</InfoHint>}
        actions={
          <>
            <button
              type="button"
              onClick={triggerListReload}
              disabled={listState.status === 'loading'}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>Atualizar</span>
            </button>
            <button type="button" className={SECONDARY_BUTTON} disabled={pendingMarker !== null || !service}
              onClick={() => setView({ kind: 'create', quick: true })}>
              Compra rápida
            </button>
            <button
              type="button"
              disabled={pendingMarker !== null}
              onClick={() => setView({ kind: 'create' })}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              <PlusIcon className="h-4 w-4 shrink-0" />
              <span>Nova compra</span>
            </button>
          </>
        }
      />

      {tabs}

      {pendingMarker ? (
        <section
          role="alert"
          aria-labelledby="titulo-reconciliacao-pendente"
          className="hm-badge-attention flex flex-col gap-3 rounded-2xl p-4 sm:p-5"
        >
          <div className="flex items-start gap-2.5 text-sm leading-relaxed">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <h2 id="titulo-reconciliacao-pendente" className="font-bold">
                Confirmação anterior com resultado incerto
              </h2>
              <p className="mt-1 text-xs sm:text-sm">
                Uma confirmação anterior perdeu a resposta do servidor nesta sessão. Verifique no
                banco ou cancele definitivamente a chave anterior no servidor antes de iniciar uma
                nova aquisição, evitando duplicação.
              </p>
              {autoReconciling ? (
                <p role="status" className="mt-1.5 text-xs font-semibold">
                  Verificando automaticamente a confirmação pendente no servidor...
                </p>
              ) : null}
              {reconcileError ? (
                <p className="mt-1.5 text-xs font-semibold">{reconcileError}</p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {service?.checkIdempotentCommandResult ? (
              <button
                type="button"
                disabled={reconciling || abandoning || autoReconciling}
                onClick={() => void handleVerifyPendingCommand()}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] disabled:opacity-60 cursor-pointer"
              >
                <RefreshIcon className="h-4 w-4 shrink-0" />
                <span>
                  {reconciling || autoReconciling
                    ? 'Verificando no servidor...'
                    : 'Verificar confirmação pendente'}
                </span>
              </button>
            ) : null}

            {service?.abandonIdempotentCommand ? (
              <>
                <button
                  type="button"
                  disabled={reconciling || abandoning || autoReconciling}
                  onClick={() => setConfirmation(true)}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:bg-[var(--hm-surface-elevated)] disabled:opacity-60 cursor-pointer"
                >
                  <span>
                    {abandoning
                      ? 'Cancelando no servidor...'
                      : 'Cancelar tentativa anterior no servidor'}
                  </span>
                </button>
                <ConfirmDialog
                  open={confirmation}
                  title="Cancelar esta tentativa?"
                  description="Se ainda estiver pendente, a tentativa será cancelada de forma definitiva. Uma gravação já concluída será preservada."
                  confirmLabel="Confirmar cancelamento"
                  cancelLabel="Voltar"
                  tone="danger"
                  onConfirm={() => {
                    setConfirmation(false)
                    void handleAbandonPendingCommand()
                  }}
                  onCancel={() => setConfirmation(false)}
                />
              </>
            ) : null}
          </div>
        </section>
      ) : null}

      {reconcileMessage ? (
        <div
          role="status"
          className="hm-badge-action flex items-start gap-2.5 rounded-xl p-3.5 text-sm"
        >
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{reconcileMessage}</span>
        </div>
      ) : null}

      {listState.status === 'loading' ? (
        <section
          role="status"
          aria-live="polite"
          className="hm-surface flex flex-col gap-2 rounded-2xl p-6"
        >
          <p className="text-base font-semibold text-[var(--hm-text)]">
            Carregando aquisições...
          </p>
          <p className="text-sm text-[var(--hm-text-secondary)]">
            Consultando registros autorizados da empresa.
          </p>
        </section>
      ) : null}

      {listState.status === 'error' ? (
        <section
          role="alert"
          className="hm-surface flex flex-col gap-4 rounded-2xl p-6"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
            <div>
              <h2 className="text-base font-bold text-[var(--hm-text)]">
                Erro ao carregar aquisições
              </h2>
              <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">{listState.message}</p>
            </div>
          </div>
          <div>
            <button
              type="button"
              onClick={triggerListReload}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        </section>
      ) : null}

      {loaded && <StatStrip items={[
        { label: 'Aquisições registradas', value: loaded.totalCount,
          note: partialNote ? `Exibindo ${items.length} de ${loaded.totalCount}` : undefined },
        { label: 'Total contratado', value: formatBrlCents(contracted, 'Sem dado'), note: partialNote },
        { label: 'Total alocado', value: formatBrlCents(allocated, 'Sem dado'), note: partialNote },
        { label: 'Unidades', value: items.reduce((sum, item) => sum + item.itemCount, 0), note: partialNote },
      ]} />}

      {loaded && items.length === 0 && (
        <div className="flex items-center gap-2">
          <h2 className="font-semibold">Nenhuma aquisição cadastrada ainda</h2>
          <InfoHint label="Sobre a primeira aquisição">
            Registre sua primeira compra de PC, kit, lote ou peça avulsa para gerar as unidades
            físicas no estoque com rastreabilidade de origem e alocação de custo.
          </InfoHint>
        </div>
      )}

      {listState.status === 'loaded' && listState.items.length > 0 ? (
        <>
          <AcquisitionList
            items={listState.items}
            onOpen={(acquisitionId) => setView({ kind: 'detail', acquisitionId })}
            recovery={recovery}
          />

          {listState.hasMore ? (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                disabled={listState.loadingMore}
                onClick={() => void handleLoadMore()}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
              >
                {listState.loadingMore ? 'Carregando mais...' : 'Carregar mais aquisições'}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
