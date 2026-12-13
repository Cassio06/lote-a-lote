import { useToast } from '../ui/Toast'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { InfoHint } from '../ui/InfoHint'
import {
  detectSheetProfile,
  type MigrationConfirmationService,
  type SheetLocalSelectionState,
} from '../../migration'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { PageHeader } from '../layout/PageHeader'
import { AlertTriangleIcon, CheckCircleIcon, TrashIcon } from '../Icons'
import { BatchHistoryPanel } from './BatchHistoryPanel'
import { FilesStep, type ReadingState } from './FilesStep'
import { MappingStep } from './MappingStep'
import { ConfirmationReport } from './ConfirmationReport'
import {
  advanceOccurrences,
  buildInitialSheetConfig,
  buildPreviewForSheet,
  buildSessionContext,
  createSafeInitialSelection,
  deriveDuplicateGroups,
  listBlockingProblems,
  listSheetRefs,
  makeSheetKey,
  toNoticeViews,
  type AcceptedFileEntry,
  type MigrationSectionProps,
  type NoticeView,
  type RejectedFileEntry,
  type SheetConfig,
} from './migrationModel'
import {
  getPendingMigrationController,
  type PendingMigrationController,
  type PendingMigrationSnapshot,
} from './pendingMigrationController'
import {
  getPendingOpeningController,
  type PendingOpeningController,
  type PendingOpeningSnapshot,
} from './pendingOpeningController'
import { OpeningConfirmationReport } from './OpeningConfirmationReport'
import { OpeningStep } from './OpeningStep'
import { PendingMigrationPanel } from './PendingMigrationPanel'
import { PendingOpeningPanel } from './PendingOpeningPanel'
import { PreviewStep, type PreviewResult } from './PreviewStep'
import { countExcludedStockSheets, listReviewSources } from './reviewModel'
import { ReviewStep } from './ReviewStep'
import { listOpeningStockSources } from './openingModel'
import type { SelectionSetter } from './SheetPreviewPanel'
import { isOpeningWriteService, useOpeningSession } from './useOpeningSession'
import { useReviewSession } from './useReviewSession'

export type { MigrationSectionProps, ParseBrowserMigrationBatch } from './migrationModel'

type Step = 'files' | 'mapping' | 'preview' | 'review' | 'opening'
type View = 'prepare' | 'history'

const VIEWS: readonly { readonly id: View; readonly label: string }[] = [
  { id: 'prepare', label: 'Preparar planilhas' },
  { id: 'history', label: 'Histórico de lotes' },
]

const STEPS: readonly { readonly id: Step; readonly label: string }[] = [
  { id: 'files', label: '1. Arquivos e abas' },
  { id: 'mapping', label: '2. Mapeamento' },
  { id: 'preview', label: '3. Prévia (não grava nada)' },
  { id: 'review', label: '4. Revisão e confirmação' },
  { id: 'opening', label: '5. Estoque e saldos iniciais (só prévia)' },
]

const STEP_TITLES: Readonly<Record<Step, string>> = {
  files: 'Selecionar arquivos e abas',
  mapping: 'Conferir o mapeamento e a competência',
  preview: 'Revisar a prévia, que não grava nada',
  review: 'Revisar, corrigir e confirmar o histórico',
  opening: 'Preparar o estoque e os saldos iniciais',
}

const IDLE_SNAPSHOT: PendingMigrationSnapshot = {
  marker: null,
  attempt: null,
  activity: 'idle',
  detail: null,
  attention: 0,
  resolution: null,
  confirmed: 0,
}
const IDLE_OPENING_SNAPSHOT: PendingOpeningSnapshot = {
  marker: null,
  attempt: null,
  activity: 'idle',
  detail: null,
  attention: 0,
  resolution: null,
  confirmed: 0,
}
const subscribeNothing = () => () => undefined
const getIdleSnapshot = () => IDLE_SNAPSHOT
const getIdleOpeningSnapshot = () => IDLE_OPENING_SNAPSHOT

export function MigrationSection({ parseBrowserMigrationBatch, ...props }: MigrationSectionProps) {
  if (!parseBrowserMigrationBatch) {
    return (
      <div className="mx-auto flex w-full min-w-0 flex-col gap-6">
        <PageHeader title="Preparar planilhas para importação" />
        <p role="alert" className="hm-surface rounded-2xl p-6 text-sm">
          A leitura local de planilhas não está disponível neste ambiente.
        </p>
        {/* A consulta do histórico não depende da leitura local: lotes já confirmados continuam acessíveis. */}
        {props.confirmationService ? (
          <div className="hm-surface min-w-0 rounded-2xl p-4 sm:p-6">
            <BatchHistoryPanel
              key={`${props.userId}:${props.companyId}`}
              service={props.confirmationService}
              companyId={props.companyId}
              refreshKey={0}
              onSessionExpired={props.onSessionExpired}
            />
          </div>
        ) : null}
      </div>
    )
  }
  // A etapa inicial é usada na montagem. A preparação pertence à sessão de usuário e empresa.
  const resolvedInitialStep: Step = props.initialStep === 'opening' && props.openingService ? 'opening' : 'files'
  return (
    <MigrationWorkspace
      key={`${props.userId}:${props.companyId}`}
      userId={props.userId}
      companyId={props.companyId}
      parseBrowserMigrationBatch={parseBrowserMigrationBatch}
      confirmationService={props.confirmationService}
      openingService={props.openingService}
      initialStep={resolvedInitialStep}
      onSessionExpired={props.onSessionExpired}
      onPendingMarkerChanged={props.onPendingMarkerChanged}
    />
  )
}

function MigrationWorkspace({
  userId,
  companyId,
  parseBrowserMigrationBatch,
  confirmationService,
  openingService,
  initialStep,
  onSessionExpired,
  onPendingMarkerChanged,
}: {
  readonly userId: string
  readonly companyId: string
  readonly parseBrowserMigrationBatch: NonNullable<MigrationSectionProps['parseBrowserMigrationBatch']>
  readonly confirmationService?: MigrationConfirmationService
  readonly openingService?: NonNullable<MigrationSectionProps['openingService']>
  readonly initialStep: Step
  readonly onSessionExpired?: () => void
  readonly onPendingMarkerChanged?: () => void
}) {
  const { show } = useToast()
  const [confirmation, setConfirmation] = useState<boolean>(false)
  const [step, setStep] = useState<Step>(initialStep)
  const [completedSteps, setCompletedSteps] = useState<readonly Step[]>([])
  const [view, setView] = useState<View>('prepare')
  const [stepFocusTick, setStepFocusTick] = useState(0)
  const [accepted, setAccepted] = useState<readonly AcceptedFileEntry[]>([])
  const [rejected, setRejected] = useState<readonly RejectedFileEntry[]>([])
  const [notices, setNotices] = useState<readonly NoticeView[]>([])
  const [configs, setConfigs] = useState<Readonly<Record<string, SheetConfig>>>({})
  const [selections, setSelections] = useState<Readonly<Record<string, SheetLocalSelectionState>>>({})
  const [reading, setReading] = useState<ReadingState | null>(null)
  const [announcement, setAnnouncement] = useState('')

  const occurrencesRef = useRef<Readonly<Record<string, number>>>({})
  const batchCounterRef = useRef(0)
  const controllerRef = useRef<AbortController | null>(null)
  // Leituras descartadas por "Limpar preparação": o resultado tardio delas é ignorado por inteiro.
  const discardedRef = useRef(new WeakSet<AbortController>())
  const mountedRef = useRef(true)
  const headingRef = useRef<HTMLHeadingElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (stepFocusTick > 0) {
      headingRef.current?.focus()
    }
  }, [stepFocusTick])

  const markStepComplete = useCallback((completed: Step) => {
    setCompletedSteps((current) => current.includes(completed) ? current : [...current, completed])
  }, [])

  const goToStep = useCallback((next: Step, completed?: Step) => {
    if (completed) markStepComplete(completed)
    setStep(next)
    // Leva o foco ao título da etapa logo após o commit, sem corrida tardia de requestAnimationFrame.
    setStepFocusTick((current) => current + 1)
  }, [markStepComplete])

  const refs = useMemo(() => listSheetRefs(accepted, configs), [accepted, configs])
  const includedRefs = useMemo(() => refs.filter((ref) => ref.config.included), [refs])
  const duplicateGroups = useMemo(() => deriveDuplicateGroups(accepted), [accepted])

  // O marcador pendente é lido já na primeira renderização, antes de qualquer ação possível.
  const controller: PendingMigrationController | null = useMemo(
    () => (confirmationService ? getPendingMigrationController(confirmationService, userId, companyId) : null),
    [companyId, confirmationService, userId],
  )
  const pendingSnapshot = useSyncExternalStore(
    controller?.subscribe ?? subscribeNothing,
    controller?.getSnapshot ?? getIdleSnapshot,
  )
  useEffect(() => {
    controller?.setHandlers({ onSessionExpired: onSessionExpired ?? (() => undefined), onPendingMarkerChanged, onSaved: (message) => show(message, 'success') })
  }, [controller, onPendingMarkerChanged, onSessionExpired, show])

  const openingWriteService = isOpeningWriteService(openingService) ? openingService : null
  const openingController: PendingOpeningController | null = useMemo(
    () => (openingWriteService ? getPendingOpeningController(openingWriteService, userId, companyId) : null),
    [companyId, openingWriteService, userId],
  )
  const pendingOpeningSnapshot = useSyncExternalStore(
    openingController?.subscribe ?? subscribeNothing,
    openingController?.getSnapshot ?? getIdleOpeningSnapshot,
  )
  useEffect(() => {
    openingController?.setHandlers({
      onSessionExpired: onSessionExpired ?? (() => undefined),
      onPendingMarkerChanged,
      onSaved: (message) => show(message, 'success'),
    })
  }, [openingController, onPendingMarkerChanged, onSessionExpired, show])

  // A prévia é calculada só quando a pessoa chega a ela e fica toda em memória.
  const previewsNeeded = step === 'preview' || step === 'review' || step === 'opening'
  const previewResults = useMemo<readonly PreviewResult[] | null>(
    () => (previewsNeeded ? includedRefs.map((ref) => ({ ref, outcome: buildPreviewForSheet(ref) })) : null),
    [includedRefs, previewsNeeded],
  )
  const reviewSources = useMemo(
    () =>
      step === 'review' && previewResults
        ? listReviewSources(
            previewResults.map(({ ref, outcome }) => ({
              sheetKey: ref.sheetKey,
              preview: outcome.ok ? outcome.preview : null,
              selection:
                selections[ref.sheetKey] ?? (outcome.ok ? createSafeInitialSelection(outcome.preview) : emptySelection(ref.sheetKey)),
            })),
          )
        : null,
    [previewResults, selections, step],
  )
  const excludedStockSheets = useMemo(
    () => countExcludedStockSheets((previewResults ?? []).map(({ outcome }) => ({ preview: outcome.ok ? outcome.preview : null }))),
    [previewResults],
  )
  const session = useReviewSession({
    service: confirmationService ?? null,
    controller,
    companyId,
    sources: reviewSources,
    resolution: pendingSnapshot.resolution,
    hasPendingMarker: pendingSnapshot.marker !== null,
    onSessionExpired,
  })
  const resetReviewSession = session.reset
  const openingSources = useMemo(
    () =>
      step === 'opening' && previewResults
        ? listOpeningStockSources(
            previewResults.map(({ ref, outcome }) => ({
              sheetKey: ref.sheetKey,
              preview: outcome.ok ? outcome.preview : null,
              selection:
                selections[ref.sheetKey] ?? (outcome.ok ? createSafeInitialSelection(outcome.preview) : emptySelection(ref.sheetKey)),
            })),
          )
        : EMPTY_OPENING_SOURCES,
    [previewResults, selections, step],
  )
  const openingSession = useOpeningSession({
    service: openingService ?? null,
    controller: openingController,
    resolution: pendingOpeningSnapshot.resolution,
    hasPendingMarker: pendingOpeningSnapshot.marker !== null,
    companyId,
    sources: openingSources,
    active: step === 'opening',
    onSessionExpired,
  })
  const resetOpeningSession = openingSession.reset

  const handleSelectFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0 || controllerRef.current) {
        return
      }
      const controller = new AbortController()
      controllerRef.current = controller
      batchCounterRef.current += 1
      const batchNumber = batchCounterRef.current
      setReading({ fileNames: files.map((file) => file.name) })
      setNotices([])
      setAnnouncement(`Lendo ${files.length} arquivo(s).`)

      try {
        const result = await parseBrowserMigrationBatch(files, {
          signal: controller.signal,
          idPrefix: `mig-b${batchNumber}`,
          sessionContext: buildSessionContext(accepted, occurrencesRef.current),
        })
        if (!mountedRef.current || discardedRef.current.has(controller)) {
          return
        }

        occurrencesRef.current = advanceOccurrences(occurrencesRef.current, result.outcomes)

        const knownIds = new Set(accepted.map((entry) => entry.file.fileId))
        const newAccepted: AcceptedFileEntry[] = []
        const newRejected: RejectedFileEntry[] = []
        const newConfigs: Record<string, SheetConfig> = {}

        result.outcomes.forEach((outcome, index) => {
          if (!outcome.ok) {
            newRejected.push({
              kind: 'rejected',
              entryId: `b${batchNumber}-${index}`,
              fileId: outcome.fileId,
              fileName: outcome.fileName,
              sizeBytes: outcome.sizeBytes,
              contentSha256: outcome.contentSha256,
              error: outcome.error,
            })
            return
          }
          if (knownIds.has(outcome.file.fileId)) {
            // Defesa: o leitor não deve repetir a identidade de sessão; se repetir, nada é sobrescrito.
            newRejected.push({
              kind: 'rejected',
              entryId: `b${batchNumber}-${index}`,
              fileId: outcome.file.fileId,
              fileName: outcome.file.fileName,
              sizeBytes: outcome.file.sizeBytes,
              contentSha256: outcome.file.contentSha256,
              error: {
                code: 'corrupted_file',
                message: 'A identidade deste arquivo na sessão já existe. Nada foi sobrescrito.',
              },
            })
            return
          }
          knownIds.add(outcome.file.fileId)
          const profiles = outcome.file.sheets.map((sheet) => detectSheetProfile(outcome.file, sheet))
          newAccepted.push({ kind: 'accepted', file: outcome.file, profiles })
          outcome.file.sheets.forEach((sheet, sheetPosition) => {
            const profile = profiles[sheetPosition]
            if (profile) {
              newConfigs[makeSheetKey(outcome.file.fileId, sheet.sheetIndex)] = buildInitialSheetConfig(profile)
            }
          })
        })

        const unread = files.slice(result.outcomes.length).map((file) => file.name)
        const views = [...toNoticeViews(result.batchErrors)]
        if (unread.length > 0) {
          views.push({
            severity: 'warning',
            message: `${unread.length} arquivo(s) não foram lidos: ${unread.join(', ')}. Selecione-os de novo para tentar outra vez.`,
          })
        }

        setAccepted((current) => [...current, ...newAccepted])
        setRejected((current) => [...current, ...newRejected])
        setConfigs((current) => ({ ...current, ...newConfigs }))
        setNotices(views)
        setAnnouncement(
          `Leitura concluída: ${newAccepted.length} arquivo(s) lido(s), ${newRejected.length} recusado(s).`,
        )
      } catch (error) {
        if (!mountedRef.current || discardedRef.current.has(controller)) {
          return
        }
        const cancelled = controller.signal.aborted
        setNotices([
          {
            severity: 'warning',
            message: cancelled
              ? 'Leitura cancelada. Nenhum arquivo deste lote foi adicionado.'
              : `Não foi possível ler este lote${error instanceof Error && error.message ? `: ${error.message}` : '.'} Os arquivos já lidos foram mantidos.`,
          },
        ])
        setAnnouncement(cancelled ? 'Leitura cancelada.' : 'Falha ao ler o lote.')
      } finally {
        // Só a leitura vigente encerra o estado de leitura; uma descartada ou substituída não toca nele.
        if (mountedRef.current && controllerRef.current === controller) {
          controllerRef.current = null
          setReading(null)
        }
      }
    },
    [accepted, parseBrowserMigrationBatch],
  )

  const handleCancelReading = useCallback(() => {
    controllerRef.current?.abort()
    setAnnouncement('Cancelando a leitura…')
  }, [])

  const dropSheetState = useCallback((fileId: string) => {
    const prefix = `${fileId}::`
    const keep = <T,>(source: Readonly<Record<string, T>>): Record<string, T> =>
      Object.fromEntries(Object.entries(source).filter(([key]) => !key.startsWith(prefix)))
    setConfigs((current) => keep(current))
    setSelections((current) => keep(current))
  }, [])

  const handleRemoveAccepted = useCallback(
    (fileId: string) => {
      setAccepted((current) => current.filter((entry) => entry.file.fileId !== fileId))
      dropSheetState(fileId)
      setAnnouncement('Arquivo removido da preparação. O original não foi alterado.')
    },
    [dropSheetState],
  )

  const handleDismissRejected = useCallback((entryId: string) => {
    setRejected((current) => current.filter((entry) => entry.entryId !== entryId))
  }, [])

  const handleClearAll = useCallback(() => {
    // Descarte integral da preparação local: qualquer confirmação já enviada segue reconciliável pela mesma chave.
    const running = controllerRef.current
    if (running) {
      discardedRef.current.add(running)
      running.abort()
      controllerRef.current = null
    }
    const hasPendingSentConfirmation = Boolean(
      controller?.getSnapshot().marker || openingController?.getSnapshot().marker,
    )
    setReading(null)
    setAccepted([])
    setRejected([])
    setNotices(
      hasPendingSentConfirmation
        ? [
            {
              severity: 'info',
              message:
                'Preparação local limpa. A confirmação já enviada ao servidor ainda precisa ser verificada.',
            },
          ]
        : [],
    )
    setConfigs({})
    setSelections({})
    occurrencesRef.current = {}
    resetReviewSession()
    resetOpeningSession()
    controller?.dismissResolution()
    openingController?.dismissResolution()
    setAnnouncement(
      hasPendingSentConfirmation
        ? 'Preparação local limpa. A confirmação já enviada ainda precisa ser verificada.'
        : 'Preparação limpa. Nenhum arquivo ou dado foi alterado.',
    )
    setCompletedSteps([])
    goToStep('files')
  }, [controller, goToStep, openingController, resetOpeningSession, resetReviewSession])

  const handleToggleSheet = useCallback((sheetKey: string, included: boolean) => {
    setConfigs((current) => {
      const base = current[sheetKey]
      return base ? { ...current, [sheetKey]: { ...base, included } } : current
    })
  }, [])

  const handleChangeConfig = useCallback(
    (sheetKey: string, next: SheetConfig, options: { readonly resetSelection: boolean }) => {
      setConfigs((current) => ({ ...current, [sheetKey]: next }))
      if (options.resetSelection) {
        // Mapeamento novo gera linhas novas: a seleção volta ao padrão seguro, sem herdar confirmações.
        setSelections((current) => {
          if (!(sheetKey in current)) {
            return current
          }
          const { [sheetKey]: _discarded, ...rest } = current
          void _discarded
          return rest
        })
      }
    },
    [],
  )

  const handleChangeSelection: SelectionSetter = useCallback((sheetKey, next) => {
    setSelections((current) => ({ ...current, [sheetKey]: next }))
  }, [])

  const hasContent = accepted.length > 0 || rejected.length > 0
  const mappingBlocked = includedRefs.some((ref) => listBlockingProblems(ref.profile, ref.config).length > 0)
  const isStepUnavailable = (id: Step) => (id === 'review' && !confirmationService) || (id === 'opening' && !openingService)
  const isStepDisabled = (id: Step) => isStepUnavailable(id) ||
    (id !== 'files' && id !== step && includedRefs.length === 0) ||
    ((id === 'preview' || id === 'review' || id === 'opening') && mappingBlocked)
  const steps = STEPS.map(
    (item) => (item.id === 'opening' && openingWriteService ? { ...item, label: '5. Estoque e saldos iniciais' } : item),
  )
  const resolution = pendingSnapshot.resolution
  const openingResolution = pendingOpeningSnapshot.resolution
  const openingPersisted =
    openingSession.state.status === 'ready' ? openingSession.state.snapshot.persisted : null
  const openingPendingItems =
    openingSession.state.status === 'ready' ? openingSession.state.snapshot.pendingItems : []

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title="Preparar planilhas para importação"
        context="Selecione planilhas do Excel (.xlsx) ou arquivos CSV. Confira as colunas e escolha as linhas que quer revisar."
        actions={hasContent || reading !== null ? (
          <button type="button" onClick={() => setConfirmation(true)} className={SECONDARY_BUTTON}>
            <TrashIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            Limpar preparação
          </button>
        ) : undefined}
      />
      <ConfirmDialog
        open={confirmation}
        title="Limpar a preparação da importação?"
        description="Os arquivos e as escolhas desta preparação serão removidos. Importações já gravadas e confirmações pendentes serão preservadas."
        confirmLabel="Descartar preparação"
        cancelLabel="Voltar"
        tone="danger"
        onConfirm={() => {
          setConfirmation(false)
          handleClearAll()
        }}
        onCancel={() => setConfirmation(false)}
      />

      <div className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6">
        {confirmationService ? (
          <nav aria-label="Áreas da importação">
            <ul className="grid grid-cols-2 gap-2">
              {VIEWS.map(({ id, label }) => (
                <li key={id}>
                  <button
                    type="button"
                    aria-current={id === view ? 'page' : undefined}
                    onClick={() => setView(id)}
                    className={[
                      'flex min-h-11 w-full cursor-pointer items-center justify-center rounded-xl px-3 py-2 text-sm font-semibold',
                      id === view
                        ? 'border border-[var(--hm-action)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text)]'
                        : 'border border-[var(--hm-control-border)] bg-transparent text-[var(--hm-text-secondary)] hover:border-[var(--hm-action)]',
                    ].join(' ')}
                  >
                    {label}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}

        <div hidden={view !== 'prepare'}>
          <nav aria-label="Etapas da preparação">
            <ol className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3 xl:grid-cols-5">
              {steps.map(({ id, label }) => {
                const current = id === step
                const completed = completedSteps.includes(id) ||
                  (id === 'review' && !!resolution?.receipt) ||
                  (id === 'opening' && !!openingResolution?.receipt)
                const unavailable = isStepUnavailable(id)
                const clickable = !unavailable && !current && !isStepDisabled(id)
                const bar = current
                  ? 'border-[var(--hm-action)]'
                  : completed
                    ? 'border-[var(--hm-gain)]'
                    : 'border-[var(--hm-border)]'
                const rowClass = [
                  'flex min-h-11 w-full min-w-0 items-center gap-2 border-b-2 px-1 py-2 text-left text-sm',
                  bar,
                ].join(' ')
                const marker = completed && !current ? (
                  <CheckCircleIcon className="h-4 w-4 shrink-0 text-[var(--hm-gain)]" aria-hidden="true" />
                ) : (
                  <span
                    aria-hidden="true"
                    className={[
                      'size-2.5 shrink-0 rounded-full border',
                      current
                        ? 'border-[var(--hm-action)] bg-[var(--hm-action)]'
                        : 'border-[var(--hm-text-muted)]',
                    ].join(' ')}
                  />
                )
                return (
                  <li key={id} aria-current={current ? 'step' : undefined}>
                    {clickable ? (
                      <button
                        type="button"
                        aria-description={completed ? 'Etapa concluída' : undefined}
                        onClick={() => goToStep(id)}
                        className={`${rowClass} cursor-pointer font-medium text-[var(--hm-text)] hover:text-[var(--hm-action)]`}
                      >
                        {marker}
                        <span className="min-w-0">{label}</span>
                      </button>
                    ) : (
                      <span
                        className={[
                          rowClass,
                          current
                            ? 'font-semibold text-[var(--hm-text)]'
                            : 'text-[var(--hm-text-muted)]',
                        ].join(' ')}
                      >
                        {marker}
                        <span className="min-w-0">
                          {label}
                          {current ? <span className="sr-only"> · Etapa atual</span> : null}
                          {completed && !current ? <span className="sr-only"> · Etapa concluída</span> : null}
                          {unavailable ? <span className="sr-only"> · Indisponível</span> : null}
                          {!unavailable && !current && !clickable ? (
                            <span className="sr-only"> · Ainda não disponível</span>
                          ) : null}
                        </span>
                      </span>
                    )}
                  </li>
                )
              })}
            </ol>
          </nav>
        </div>
      </div>

      {controller ? <PendingMigrationPanel snapshot={pendingSnapshot} controller={controller} /> : null}
      {openingController ? <PendingOpeningPanel snapshot={pendingOpeningSnapshot} controller={openingController} /> : null}

      {openingResolution && openingResolution.receipt ? (
        <OpeningConfirmationReport
          receipt={openingResolution.receipt}
          persisted={openingPersisted}
          pendingItems={openingPendingItems}
          message={openingResolution.message}
          onDismiss={() => {
            markStepComplete('opening')
            openingController?.dismissResolution()
          }}
        />
      ) : openingResolution ? (
        <div
          role={openingResolution.tone === 'error' ? 'alert' : 'status'}
          className={`flex flex-wrap items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed ${
            openingResolution.tone === 'info' ? 'hm-badge-action' : 'hm-badge-attention'
          }`}
        >
          {openingResolution.tone === 'success' ? (
            <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 basis-48 break-words">{openingResolution.message}</span>
          <button type="button" onClick={() => openingController?.dismissResolution()} className={SECONDARY_BUTTON}>
            Dispensar aviso
          </button>
        </div>
      ) : null}

      {resolution && resolution.receipt ? (
        <ConfirmationReport
          receipt={resolution.receipt}
          message={resolution.message}
          labels={resolution.labels}
          onDismiss={() => {
            markStepComplete('review')
            controller?.dismissResolution()
          }}
          onNewPreparation={() => setConfirmation(true)}
          onContinueToOpening={step === 'review' && view === 'prepare' && excludedStockSheets > 0 && !isStepDisabled('opening')
            ? () => goToStep('opening', 'review')
            : undefined}
        />
      ) : resolution ? (
        <div
          role={resolution.tone === 'error' ? 'alert' : 'status'}
          className={`flex flex-wrap items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed ${
            resolution.tone === 'info' ? 'hm-badge-action' : 'hm-badge-attention'
          }`}
        >
          {resolution.tone === 'success' ? (
            <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 basis-48 break-words">{resolution.message}</span>
          <button type="button" onClick={() => controller?.dismissResolution()} className={SECONDARY_BUTTON}>
            Dispensar aviso
          </button>
        </div>
      ) : null}

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <div hidden={view !== 'prepare'}>
        <section aria-labelledby="migration-step-title" className="hm-surface flex min-w-0 flex-col gap-6 rounded-2xl p-4 sm:p-6">
          <div className="flex items-center gap-1">
            <h2
              id="migration-step-title"
              ref={headingRef}
              tabIndex={-1}
              className="font-title text-xl font-semibold text-[var(--hm-text)] outline-offset-4"
            >
              {STEP_TITLES[step]}
            </h2>
            <InfoHint label="Sobre a preparação local">
              <strong>{confirmationService ? 'Preparação local até a etapa de confirmação' : 'Preparação local, somente leitura'}</strong>{' '}
              Os arquivos são lidos no navegador e permanecem intactos; fórmulas e macros nunca são executadas.{' '}
              {confirmationService
                ? 'As etapas 1 a 3 não gravam nada. A etapa 4 só grava histórico legado depois da sua confirmação explícita e nunca altera caixa, estoque, vendas operacionais, garantias nem o lucro operacional.'
                : 'Esta etapa não altera vendas, estoque, caixa nem indicadores, e a seleção de linhas não é efetivada.'}
            </InfoHint>
          </div>

          {step === 'files' ? (
            <FilesStep
              accepted={accepted}
              rejected={rejected}
              notices={notices}
              duplicateGroups={duplicateGroups}
              configs={configs}
              reading={reading}
              includedSheetCount={includedRefs.length}
              onSelectFiles={(files) => void handleSelectFiles(files)}
              onCancelReading={handleCancelReading}
              onRemoveAccepted={handleRemoveAccepted}
              onDismissRejected={handleDismissRejected}
              onToggleSheet={handleToggleSheet}
              onNext={() => goToStep('mapping', 'files')}
            />
          ) : null}

          {step === 'mapping' ? (
            <MappingStep
              refs={includedRefs}
              onChange={handleChangeConfig}
              onBack={() => goToStep('files')}
              onNext={() => goToStep('preview', 'mapping')}
            />
          ) : null}

          {step === 'preview' ? (
            <PreviewStep
              results={previewResults ?? []}
              allRefs={refs}
              rejectedFiles={rejected}
              selections={selections}
              onChangeSelection={handleChangeSelection}
              onBackToMapping={() => goToStep('mapping')}
              onBackToFiles={() => goToStep('files')}
              onContinueToReview={confirmationService ? () => goToStep('review', 'preview') : undefined}
            />
          ) : null}

          {step === 'opening' && openingService ? (
            <OpeningStep
              session={openingSession}
              sources={openingSources}
              pendingSnapshot={pendingOpeningSnapshot}
              onBackToPreview={() => goToStep('preview')}
              onBackToFiles={includedRefs.length === 0 ? () => goToStep('files') : undefined}
            />
          ) : null}

          {step === 'review' && confirmationService && reviewSources ? (
            <ReviewStep
              session={session}
              sources={reviewSources}
              excludedStockSheets={excludedStockSheets}
              snapshot={pendingSnapshot}
              onBackToPreview={() => goToStep('preview')}
            />
          ) : null}
        </section>
      </div>

      {confirmationService && view === 'history' ? (
        <div className="hm-surface min-w-0 rounded-2xl p-4 sm:p-6">
          <BatchHistoryPanel
            service={confirmationService}
            companyId={companyId}
            refreshKey={pendingSnapshot.confirmed}
            onSessionExpired={onSessionExpired}
            onStartPreparation={() => setView('prepare')}
          />
        </div>
      ) : null}
    </div>
  )
}

const EMPTY_OPENING_SOURCES: ReturnType<typeof listOpeningStockSources> = []

function emptySelection(sheetKey: string): SheetLocalSelectionState {
  return { sheetKey, selectedRowIds: [], confirmedPendingRowIds: [] }
}
