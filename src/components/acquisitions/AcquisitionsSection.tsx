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
import type { FinanceService } from '../../finance/types'
import {
  ACQUISITION_TYPE_LABELS,
  formatBrlCents,
  formatIsoDatePtBr,
} from '../../domain/acquisitions'
import { AlertTriangleIcon, CheckCircleIcon, PlusIcon, RefreshIcon } from '../Icons'
import { AcquisitionCreateWizard } from './AcquisitionCreateWizard'
import { AcquisitionDetailView } from './AcquisitionDetailView'
import { AllocationStatusBadge } from './AllocationStatusBadge'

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
}

type ViewMode =
  | { readonly kind: 'list' }
  | { readonly kind: 'create' }
  | { readonly kind: 'detail'; readonly acquisitionId: string; readonly banner?: string | null }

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

export function AcquisitionsSection({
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
}: AcquisitionsSectionProps) {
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
      clearPendingCommandMarker(userId, companyId)
      syncPendingMarker()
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
    syncPendingMarker()
    const banner =
      customBanner ??
      (result.replayed
        ? `Confirmação idempotente reaproveitada sem duplicar registros (${result.itemCount} ${result.itemCount === 1 ? 'unidade' : 'unidades'}).`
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
        userId={userId}
        companyId={companyId}
        service={service}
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
        financeService={financeService}
        initialBanner={view.banner ?? null}
        backLabel={onDetailBackOverride ? (detailBackLabel ?? 'Voltar ao item no estoque') : undefined}
        onBack={onDetailBackOverride ?? returnToList}
        onOpenObligation={onOpenObligation}
        onSessionExpired={onSessionExpired}
        onPendingMarkerChanged={syncPendingMarker}
      />
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <section className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--hm-text)]">Aquisições</h1>
            <p className="mt-1 text-sm leading-relaxed text-[var(--hm-text-secondary)]">
              Cadastre compras de PC completo, kit, lote ou peça avulsa, gere unidades físicas
              individuais e gerencie a alocação inicial de custo em centavos (D-04).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={triggerListReload}
              disabled={listState.status === 'loading'}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>Atualizar</span>
            </button>
            <button
              type="button"
              disabled={pendingMarker !== null}
              onClick={() => setView({ kind: 'create' })}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              <PlusIcon className="h-4 w-4 shrink-0" />
              <span>Nova aquisição</span>
            </button>
          </div>
        </div>
      </section>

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
                className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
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
              <button
                type="button"
                disabled={reconciling || abandoning || autoReconciling}
                onClick={() => void handleAbandonPendingCommand()}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-attention)] hover:opacity-90 disabled:opacity-60 cursor-pointer"
              >
                <span>
                  {abandoning
                    ? 'Cancelando no servidor...'
                    : 'Cancelar tentativa anterior no servidor'}
                </span>
              </button>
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
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        </section>
      ) : null}

      {listState.status === 'loaded' && listState.items.length === 0 ? (
        <section
          aria-labelledby="titulo-aquisicoes-vazio"
          className="hm-surface flex flex-col items-start gap-3 rounded-2xl p-6"
        >
          <h2
            id="titulo-aquisicoes-vazio"
            className="text-lg font-bold text-[var(--hm-text)]"
          >
            Nenhuma aquisição cadastrada ainda
          </h2>
          <p className="max-w-xl text-sm leading-relaxed text-[var(--hm-text-secondary)]">
            Registre sua primeira compra de PC, kit, lote ou peça avulsa para gerar as unidades
            físicas no estoque com rastreabilidade de origem e alocação de custo.
          </p>
          <button
            type="button"
            disabled={pendingMarker !== null}
            onClick={() => setView({ kind: 'create' })}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <PlusIcon className="h-4 w-4 shrink-0" />
            <span>Registrar primeira aquisição</span>
          </button>
        </section>
      ) : null}

      {listState.status === 'loaded' && listState.items.length > 0 ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs font-medium text-[var(--hm-text-secondary)]">
            <span>
              Exibindo <strong className="text-[var(--hm-text)]">{listState.items.length}</strong> de{' '}
              <strong className="text-[var(--hm-text)]">{listState.totalCount}</strong>{' '}
              {listState.totalCount === 1 ? 'aquisição' : 'aquisições'}
            </span>
          </div>

          <ul className="flex flex-col gap-3" aria-label="Lista de aquisições">
            {listState.items.map((summary) => (
              <li
                key={summary.acquisition.id}
                className="hm-surface flex flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="hm-badge-action inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold">
                      {ACQUISITION_TYPE_LABELS[summary.acquisition.acquisition_type]}
                    </span>
                    <AllocationStatusBadge status={summary.allocationStatus} />
                  </div>

                  <h2 className="mt-2 break-words text-base font-bold text-[var(--hm-text)] sm:text-lg">
                    {summary.acquisition.title}
                  </h2>

                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                    <span>Competência: {formatIsoDatePtBr(summary.acquisition.competence_date)}</span>
                    <span>
                      {summary.itemCount} {summary.itemCount === 1 ? 'unidade' : 'unidades'}
                    </span>
                    <span>
                      Contratado:{' '}
                      <strong className="text-[var(--hm-text)]">
                        {formatBrlCents(
                          summary.acquisition.contracted_amount_cents,
                          'Desconhecido (nulo)',
                        )}
                      </strong>
                    </span>
                    {summary.allocatedSumCents !== null ? (
                      <span>
                        Alocado:{' '}
                        <strong className="text-[var(--hm-text)]">
                          {formatBrlCents(summary.allocatedSumCents)}
                        </strong>
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex shrink-0 items-center">
                  <button
                    type="button"
                    onClick={() =>
                      setView({
                        kind: 'detail',
                        acquisitionId: summary.acquisition.id,
                      })
                    }
                    className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] sm:w-auto cursor-pointer"
                  >
                    Ver detalhe
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {listState.hasMore ? (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                disabled={listState.loadingMore}
                onClick={() => void handleLoadMore()}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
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
