import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { downloadBinaryFile } from '../../app/downloadFile'
import {
  buildAccountantPackage,
  resolveAccountantPeriod,
  type AccountantPackageDeps,
  type AccountantPackagePeriod,
  type AccountantPackageProgress,
  type AccountantPackageResult,
  type AccountantStepState,
} from '../../finance/accountantPackage'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import '../ui/ui.css'

export interface AccountantPackageDialogProps {
  readonly open: boolean
  readonly companyId: string
  readonly companyName: string
  readonly businessDate: string
  readonly initialMonth?: string
  readonly deps: AccountantPackageDeps
  readonly onClose: () => void
  readonly onSessionExpired: () => void
}

type PeriodMode = AccountantPackagePeriod['mode']

type RunState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'running'; readonly progress: AccountantPackageProgress }
  | {
      readonly phase: 'done'
      readonly result: Extract<AccountantPackageResult, { readonly status: 'done' }>
      readonly downloadError: string | null
    }
  | { readonly phase: 'cancelled'; readonly steps: readonly AccountantStepState[] }

const MODE_OPTIONS: readonly { readonly value: PeriodMode; readonly label: string }[] = [
  { value: 'month', label: 'Mês' },
  { value: 'year', label: 'Ano' },
  { value: 'range', label: 'Intervalo de meses' },
]

function stepStatusLabel(step: AccountantStepState): string {
  switch (step.status) {
    case 'pending':
      return 'Aguardando'
    case 'running':
      return step.detail ?? 'Consultando...'
    case 'done':
      if (step.id === 'zip') return `${step.rowCount ?? 0} arquivo(s)`
      return step.rowCount !== undefined ? `Incluído (${step.rowCount})` : 'Incluído'
    case 'skipped':
      return 'Não incluído (opção desmarcada)'
    case 'error':
      return 'Erro'
    case 'cancelled':
      return 'Cancelado'
  }
}

function stepBadgeClass(status: AccountantStepState['status']): string {
  switch (status) {
    case 'done':
      return 'hm-badge-gain'
    case 'running':
      return 'hm-badge-action'
    case 'error':
      return 'hm-badge-attention'
    default:
      return 'border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text-secondary)]'
  }
}

export function AccountantPackageDialog({
  open,
  companyId,
  companyName,
  businessDate,
  initialMonth,
  deps,
  onClose,
  onSessionExpired,
}: AccountantPackageDialogProps) {
  const titleId = useId()
  const descriptionId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const activeRunIdRef = useRef(0)

  const currentMonth = /^\d{4}-\d{2}/.test(businessDate) ? businessDate.slice(0, 7) : '2026-12'
  const currentYear = currentMonth.slice(0, 4)

  const [mode, setMode] = useState<PeriodMode>('month')
  const [month, setMonth] = useState(initialMonth ?? currentMonth)
  const [year, setYear] = useState(currentYear)
  const [fromMonth, setFromMonth] = useState(`${currentYear}-01`)
  const [toMonth, setToMonth] = useState(currentMonth)
  const [includeDocuments, setIncludeDocuments] = useState(true)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [runState, setRunState] = useState<RunState>({ phase: 'idle' })

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    const trigger = document.activeElement
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal()
    } else {
      dialog.setAttribute('open', '')
    }
    headingRef.current?.focus()
    return () => {
      if (typeof dialog.close === 'function') {
        if (dialog.open) dialog.close()
      } else {
        dialog.removeAttribute('open')
      }
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus()
      }
    }
  }, [open])

  useEffect(() => {
    return () => {
      activeRunIdRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [companyId])

  const running = runState.phase === 'running'

  function buildPeriodSelection(): AccountantPackagePeriod {
    if (mode === 'month') return { mode: 'month', month }
    if (mode === 'year') return { mode: 'year', year: Number(year) }
    return { mode: 'range', fromMonth, toMonth }
  }

  function handleClose() {
    if (running) return
    setValidationError(null)
    setRunState({ phase: 'idle' })
    onClose()
  }

  function handleCancelGeneration() {
    abortRef.current?.abort()
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (running) return

    const selection = buildPeriodSelection()
    try {
      resolveAccountantPeriod(selection)
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Verifique o período escolhido.')
      return
    }

    setValidationError(null)
    const controller = new AbortController()
    abortRef.current = controller
    const runId = activeRunIdRef.current + 1
    activeRunIdRef.current = runId

    const result = await buildAccountantPackage({
      companyId,
      companyName,
      period: selection,
      includeDocuments,
      generatedAt: businessDate,
      deps,
      signal: controller.signal,
      onProgress: (progress) => {
        if (activeRunIdRef.current !== runId) return
        setRunState({ phase: 'running', progress })
      },
    })

    if (activeRunIdRef.current !== runId) return
    abortRef.current = null

    if (result.status === 'session_expired') {
      setRunState({ phase: 'idle' })
      onClose()
      onSessionExpired()
      return
    }

    if (result.status === 'cancelled') {
      setRunState({ phase: 'cancelled', steps: result.steps })
      return
    }

    let downloadError: string | null = null
    try {
      downloadBinaryFile({
        filename: result.filename,
        mimeType: 'application/zip',
        content: result.bytes,
      })
    } catch {
      downloadError = 'O pacote foi montado, mas o navegador não conseguiu iniciar o download.'
    }

    setRunState({ phase: 'done', result, downloadError })
  }

  function handleDownloadAgain() {
    if (runState.phase !== 'done') return
    try {
      downloadBinaryFile({
        filename: runState.result.filename,
        mimeType: 'application/zip',
        content: runState.result.bytes,
      })
      setRunState({ ...runState, downloadError: null })
    } catch {
      setRunState({
        ...runState,
        downloadError: 'Não foi possível iniciar o download novamente.',
      })
    }
  }

  const stepsToShow =
    runState.phase === 'running'
      ? runState.progress.steps
      : runState.phase === 'done'
        ? runState.result.steps
        : runState.phase === 'cancelled'
          ? runState.steps
          : null

  const activeStep =
    runState.phase === 'running'
      ? runState.progress.steps.find((step) => step.id === runState.progress.currentStepId) ?? null
      : null

  if (!open) return null

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={running || undefined}
      className="hm-package-dialog"
      onCancel={(event) => {
        event.preventDefault()
        if (!running) handleClose()
      }}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id={titleId}
              ref={headingRef}
              tabIndex={-1}
              className="text-lg font-bold text-[var(--hm-text)] focus:outline-none"
            >
              Pacote do contador
            </h2>
            <p id={descriptionId} className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
              Reúne resumo do mês, movimentos, estoque atual, obrigações do MEI e documentos em um único arquivo ZIP pronto para abrir no Excel.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={running}
            aria-label="Fechar diálogo do pacote do contador"
            className={`${SECONDARY_BUTTON} min-w-11 shrink-0 px-3`}
          >
            Fechar
          </button>
        </div>

        <form noValidate onSubmit={(event) => void handleSubmit(event)} className="flex min-w-0 flex-col gap-4">
          <fieldset disabled={running} className="flex min-w-0 flex-col gap-3">
            <legend className={FIELD_LABEL}>Período do pacote</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {MODE_OPTIONS.map((option) => {
                const selected = mode === option.value
                return (
                  <label
                    key={option.value}
                    className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium ${
                      selected
                        ? 'border-[var(--hm-action)] bg-[var(--hm-surface-elevated)] text-[var(--hm-text)]'
                        : 'border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text-secondary)]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="accountant-period-mode"
                      value={option.value}
                      checked={selected}
                      onChange={() => {
                        setMode(option.value)
                        setValidationError(null)
                      }}
                      className="h-4 w-4 accent-[var(--hm-action)]"
                    />
                    <span className="min-w-0 break-words">{option.label}</span>
                  </label>
                )
              })}
            </div>

            {mode === 'month' ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="pkg-month" className={FIELD_LABEL}>
                  Mês de referência
                </label>
                <input
                  id="pkg-month"
                  type="month"
                  min="1970-01"
                  max="2100-12"
                  value={month}
                  onChange={(event) => {
                    setMonth(event.target.value)
                    setValidationError(null)
                  }}
                  className={FIELD}
                />
              </div>
            ) : mode === 'year' ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="pkg-year" className={FIELD_LABEL}>
                  Ano de referência
                </label>
                <input
                  id="pkg-year"
                  type="number"
                  inputMode="numeric"
                  min={1970}
                  max={2100}
                  value={year}
                  onChange={(event) => {
                    setYear(event.target.value)
                    setValidationError(null)
                  }}
                  className={FIELD}
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor="pkg-from-month" className={FIELD_LABEL}>
                    Mês inicial
                  </label>
                  <input
                    id="pkg-from-month"
                    type="month"
                    min="1970-01"
                    max="2100-12"
                    value={fromMonth}
                    onChange={(event) => {
                      setFromMonth(event.target.value)
                      setValidationError(null)
                    }}
                    className={FIELD}
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor="pkg-to-month" className={FIELD_LABEL}>
                    Mês final
                  </label>
                  <input
                    id="pkg-to-month"
                    type="month"
                    min="1970-01"
                    max="2100-12"
                    value={toMonth}
                    onChange={(event) => {
                      setToMonth(event.target.value)
                      setValidationError(null)
                    }}
                    className={FIELD}
                  />
                </div>
              </div>
            )}

            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] p-3 text-sm text-[var(--hm-text)]">
              <input
                type="checkbox"
                checked={includeDocuments}
                onChange={(event) => setIncludeDocuments(event.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--hm-action)]"
              />
              <span className="min-w-0">
                <span className="block font-semibold">Incluir documentos anexados</span>
                <span className="block text-xs text-[var(--hm-text-secondary)]">
                  Baixa notas, recibos e comprovantes do período e gera o índice com os vínculos.
                </span>
              </span>
            </label>
          </fieldset>

          {validationError ? (
            <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
              {validationError}
            </p>
          ) : null}

          {runState.phase === 'running' ? (
            <div className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3" aria-live="polite">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[var(--hm-text)]">
                <span>
                  {activeStep
                    ? `${activeStep.label}${activeStep.detail ? ` · ${activeStep.detail}` : ''}`
                    : 'Preparando pacote...'}
                </span>
                <span className="tabular-nums text-[var(--hm-text-secondary)]">
                  {runState.progress.completedSteps} de {runState.progress.totalSteps}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Progresso da geração do pacote"
                aria-valuemin={0}
                aria-valuemax={runState.progress.totalSteps}
                aria-valuenow={runState.progress.completedSteps}
                className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--hm-border)]"
              >
                <div
                  className="h-full rounded-full bg-[var(--hm-action)] transition-all"
                  style={{
                    width: `${Math.round(
                      (runState.progress.completedSteps / Math.max(1, runState.progress.totalSteps)) * 100,
                    )}%`,
                  }}
                />
              </div>
            </div>
          ) : null}

          {runState.phase === 'cancelled' ? (
            <p role="status" className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
              Geração cancelada. Nenhum arquivo foi baixado.
            </p>
          ) : null}

          {runState.phase === 'done' ? (
            <div className="flex min-w-0 flex-col gap-2">
              <p
                role="status"
                className={`rounded-xl p-3 text-sm ${
                  runState.result.errors.length === 0 ? 'hm-badge-gain' : 'hm-badge-attention'
                }`}
              >
                {runState.result.errors.length === 0
                  ? `Pacote pronto: ${runState.result.filename} (${runState.result.filePaths.length} arquivos).`
                  : `Pacote gerado com avisos: ${runState.result.filename}. ${runState.result.errors.length} ${
                      runState.result.errors.length === 1 ? 'parte falhou e foi registrada' : 'partes falharam e foram registradas'
                    } no LEIA-ME sem perder as demais.`}
              </p>
              {runState.downloadError ? (
                <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
                  {runState.downloadError}
                </p>
              ) : null}
              {runState.result.errors.length > 0 ? (
                <div role="alert" className="hm-badge-attention flex flex-col gap-1 rounded-xl p-3 text-xs sm:text-sm">
                  <strong className="font-semibold">Partes não incluídas:</strong>
                  <ul className="list-disc pl-5">
                    {runState.result.errors.map((item, idx) => (
                      <li key={`${item.stepId}-${idx}`}>
                        {item.label}: {item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          {stepsToShow ? (
            <ul
              aria-label="Etapas do pacote do contador"
              className="divide-y divide-[var(--hm-border)] rounded-xl border border-[var(--hm-border)] px-3 text-xs sm:text-sm"
            >
              {stepsToShow.map((step) => (
                <li key={step.id} className="flex min-w-0 flex-col gap-1 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 font-medium text-[var(--hm-text)]">{step.label}</span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${stepBadgeClass(step.status)}`}
                    >
                      {stepStatusLabel(step)}
                    </span>
                  </div>
                  {step.error ? (
                    <p className="text-xs text-[var(--hm-attention)]">Não incluído: {step.error}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--hm-border)] pt-3">
            {running ? (
              <button
                type="button"
                onClick={handleCancelGeneration}
                className={SECONDARY_BUTTON}
              >
                Cancelar geração
              </button>
            ) : (
              <>
                {runState.phase === 'done' ? (
                  <button
                    type="button"
                    onClick={handleDownloadAgain}
                    className={SECONDARY_BUTTON}
                  >
                    Baixar novamente
                  </button>
                ) : null}
                <button type="submit" className={PRIMARY_BUTTON}>
                  {runState.phase === 'done' ? 'Gerar outro pacote' : 'Gerar pacote ZIP'}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </dialog>
  )
}
