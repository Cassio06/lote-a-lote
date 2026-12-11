import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { detectSheetProfile, type SheetLocalSelectionState } from '../../migration'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { TrashIcon } from '../Icons'
import { FilesStep, type ReadingState } from './FilesStep'
import { MappingStep } from './MappingStep'
import {
  advanceOccurrences,
  buildInitialSheetConfig,
  buildSessionContext,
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
import { PreviewStep } from './PreviewStep'
import type { SelectionSetter } from './SheetPreviewPanel'

export type { MigrationSectionProps, ParseBrowserMigrationBatch } from './migrationModel'

type Step = 'files' | 'mapping' | 'preview'

const STEPS: readonly { readonly id: Step; readonly label: string }[] = [
  { id: 'files', label: '1. Arquivos e abas' },
  { id: 'mapping', label: '2. Mapeamento' },
  { id: 'preview', label: '3. Prévia em memória' },
]

const STEP_TITLES: Readonly<Record<Step, string>> = {
  files: 'Selecionar arquivos e abas',
  mapping: 'Conferir o mapeamento e a competência',
  preview: 'Revisar a prévia em memória',
}

export function MigrationSection({ parseBrowserMigrationBatch, ...props }: MigrationSectionProps) {
  if (!parseBrowserMigrationBatch) {
    return (
      <p role="alert" className="hm-surface mx-auto max-w-5xl rounded-2xl p-6 text-sm">
        A leitura local de planilhas não está disponível neste ambiente.
      </p>
    )
  }
  // A troca de usuário ou de empresa descarta todo o estado da preparação.
  return (
    <MigrationWorkspace
      key={`${props.userId}:${props.companyId}`}
      parseBrowserMigrationBatch={parseBrowserMigrationBatch}
    />
  )
}

function MigrationWorkspace({
  parseBrowserMigrationBatch,
}: {
  readonly parseBrowserMigrationBatch: NonNullable<MigrationSectionProps['parseBrowserMigrationBatch']>
}) {
  const [step, setStep] = useState<Step>('files')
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

  const goToStep = useCallback((next: Step) => {
    setStep(next)
    // Leva o foco ao título da etapa para que teclado e leitor de tela acompanhem a troca.
    requestAnimationFrame(() => headingRef.current?.focus())
  }, [])

  const refs = useMemo(() => listSheetRefs(accepted, configs), [accepted, configs])
  const includedRefs = useMemo(() => refs.filter((ref) => ref.config.included), [refs])
  const duplicateGroups = useMemo(() => deriveDuplicateGroups(accepted), [accepted])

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
    // Descarte integral: ao contrário de "Cancelar leitura", nada do lote em andamento é mantido.
    const running = controllerRef.current
    if (running) {
      discardedRef.current.add(running)
      running.abort()
      controllerRef.current = null
    }
    setReading(null)
    setAccepted([])
    setRejected([])
    setNotices([])
    setConfigs({})
    setSelections({})
    occurrencesRef.current = {}
    setAnnouncement('Preparação limpa. Nenhum arquivo ou dado foi alterado.')
    goToStep('files')
  }, [goToStep])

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

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-5">
      <section aria-labelledby="migration-title" className="hm-surface min-w-0 rounded-2xl p-4 sm:p-6">
        <div className="flex min-w-0 flex-col items-start gap-3 sm:flex-row sm:justify-between">
          <div className="min-w-0 flex-1">
            <h1 id="migration-title" className="text-xl font-bold tracking-tight text-[var(--hm-text)] sm:text-2xl">
              Preparar planilhas para importação
            </h1>
            <p className="mt-1 text-sm leading-relaxed text-[var(--hm-text-secondary)]">
              Leia planilhas XLSX e CSV no navegador, confira o mapeamento e escolha as linhas para revisão. Nada é
              gravado nesta etapa.
            </p>
          </div>
          {hasContent || reading !== null ? (
            <button type="button" onClick={handleClearAll} className={SECONDARY_BUTTON}>
              <TrashIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              Limpar preparação
            </button>
          ) : null}
        </div>

        <div role="note" className="hm-badge-action mt-4 flex flex-col gap-1 rounded-xl p-3.5 text-xs leading-relaxed">
          <p className="font-semibold">Preparação local, somente leitura</p>
          <p>
            Os arquivos são lidos no navegador e permanecem intactos; fórmulas e macros nunca são executadas. Esta etapa
            não altera vendas, estoque, caixa nem indicadores, e a seleção de linhas não é efetivada.
          </p>
        </div>

        <nav aria-label="Etapas da preparação" className="mt-4">
          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {STEPS.map(({ id, label }) => {
              const current = id === step
              const disabled =
                (id !== 'files' && includedRefs.length === 0) || (id === 'preview' && mappingBlocked)
              return (
                <li key={id}>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-current={current ? 'step' : undefined}
                    onClick={() => goToStep(id)}
                    className={[
                      'flex min-h-11 w-full cursor-pointer items-center justify-center rounded-xl px-3 py-2 text-sm font-semibold disabled:cursor-default disabled:opacity-50',
                      current
                        ? 'bg-[var(--hm-action)] text-[var(--hm-action-text)]'
                        : 'border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text)] hover:border-[var(--hm-border-strong)]',
                    ].join(' ')}
                  >
                    {label}
                  </button>
                </li>
              )
            })}
          </ol>
        </nav>
      </section>

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <section aria-labelledby="migration-step-title" className="flex min-w-0 flex-col gap-4">
        <h2
          id="migration-step-title"
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-bold text-[var(--hm-text)] outline-offset-4 sm:text-lg"
        >
          {STEP_TITLES[step]}
        </h2>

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
            onNext={() => goToStep('mapping')}
          />
        ) : null}

        {step === 'mapping' ? (
          <MappingStep
            refs={includedRefs}
            onChange={handleChangeConfig}
            onBack={() => goToStep('files')}
            onNext={() => goToStep('preview')}
          />
        ) : null}

        {step === 'preview' ? (
          <PreviewStep
            refs={includedRefs}
            selections={selections}
            onChangeSelection={handleChangeSelection}
            onBackToMapping={() => goToStep('mapping')}
            onBackToFiles={() => goToStep('files')}
          />
        ) : null}
      </section>
    </div>
  )
}
