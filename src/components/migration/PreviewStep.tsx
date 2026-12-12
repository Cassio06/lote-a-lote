import { useMemo, useState } from 'react'
import { summarizeSheetSelection, type SheetLocalSelectionState } from '../../migration'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import {
  createSafeInitialSelection,
  type PreviewOutcome,
  type SheetRef,
} from './migrationModel'
import { Notice, SheetTabs, Stat } from './migrationUi'
import { SheetPreviewPanel, type SelectionSetter } from './SheetPreviewPanel'

export interface PreviewResult {
  readonly ref: SheetRef
  readonly outcome: PreviewOutcome
}

interface PreviewStepProps {
  /** Prévias já calculadas em memória pela sessão; falha de uma aba não derruba as demais. */
  readonly results: readonly PreviewResult[]
  readonly selections: Readonly<Record<string, SheetLocalSelectionState>>
  readonly onChangeSelection: SelectionSetter
  readonly onBackToMapping: () => void
  readonly onBackToFiles: () => void
  /** Presente só quando o ambiente oferece a revisão e a confirmação do histórico (MIG-02). */
  readonly onContinueToReview?: () => void
}

export function PreviewStep({
  results,
  selections,
  onChangeSelection,
  onBackToMapping,
  onBackToFiles,
  onContinueToReview,
}: PreviewStepProps) {
  const [requestedKey, setRequestedKey] = useState<string | null>(null)

  const selectedKey = results.some((item) => item.ref.sheetKey === requestedKey)
    ? requestedKey!
    : (results[0]?.ref.sheetKey ?? '')
  const current = results.find((item) => item.ref.sheetKey === selectedKey)

  const totals = useMemo(() => {
    let candidates = 0
    let included = 0
    let includedPending = 0
    let pendingOut = 0
    let failed = 0
    for (const { ref, outcome } of results) {
      if (!outcome.ok) {
        failed += 1
        continue
      }
      const selection = selections[ref.sheetKey] ?? createSafeInitialSelection(outcome.preview)
      const summary = summarizeSheetSelection(outcome.preview, selection)
      candidates += summary.totalCandidateRows
      included += summary.selectedRowsCount
      includedPending += summary.selectedPendingRowsCount
      pendingOut += summary.unselectedPendingRowsCount
    }
    return { candidates, included, includedPending, pendingOut, failed }
  }, [results, selections])

  if (!current) {
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="hm-surface-subtle rounded-2xl p-5 text-center text-sm text-[var(--hm-text-secondary)]">
          Nenhuma aba para mostrar. Volte e escolha ao menos uma aba.
        </p>
        <div>
          <button type="button" onClick={onBackToFiles} className={SECONDARY_BUTTON}>
            Voltar aos arquivos
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5">
        <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
          Revise o que foi reconhecido e escolha as linhas que seguem na revisão. Linhas com pendência partem fora da
          seleção e só entram por uma ação sua. Esta etapa é só preparação local: nada é gravado aqui.
        </p>
        <dl aria-label="Resumo da prévia" className="grid min-w-0 grid-cols-2 gap-2.5 lg:grid-cols-5">
          <Stat label="Abas na prévia" value={results.length} />
          <Stat label="Linhas candidatas" value={totals.candidates} />
          <Stat label="Incluídas na revisão" value={totals.included} />
          <Stat label="Pendentes incluídas por você" value={totals.includedPending} tone="attention" />
          <Stat label="Pendentes fora da revisão" value={totals.pendingOut} tone="attention" />
        </dl>
      </div>

      <SheetTabs
        idPrefix="migration-preview"
        ariaLabel="Abas da prévia"
        tabs={results.map(({ ref, outcome }) => ({
          key: ref.sheetKey,
          label: `${ref.file.fileName} · ${ref.sheet.name}`,
          detail: outcome.ok
            ? `${outcome.preview.pendingRowsCount} pendente(s) · ${outcome.preview.completeRowsCount} pronta(s)`
            : 'Falha na prévia',
        }))}
        selectedKey={selectedKey}
        onSelect={setRequestedKey}
      >
        {current.outcome.ok ? (
          <SheetPreviewPanel
            key={current.ref.sheetKey}
            preview={current.outcome.preview}
            selection={selections[current.ref.sheetKey] ?? createSafeInitialSelection(current.outcome.preview)}
            onChangeSelection={onChangeSelection}
          />
        ) : (
          <div role="alert" className="flex flex-col gap-2">
            <Notice severity="error">{current.outcome.message}</Notice>
            <div>
              <button type="button" onClick={onBackToMapping} className={SECONDARY_BUTTON}>
                Ajustar mapeamento
              </button>
            </div>
          </div>
        )}
      </SheetTabs>

      <div className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
          <strong>Limite desta etapa:</strong> a prévia existe só em memória. Nenhuma venda, unidade, lançamento de
          caixa ou indicador é alterado, e o arquivo original permanece intacto.{' '}
          {onContinueToReview
            ? 'Correção de valores, conflitos e confirmação ficam na etapa de revisão.'
            : 'Correção de valores, conflitos e confirmação dependem do serviço de confirmação, indisponível neste ambiente.'}
        </p>
        <div className="flex flex-wrap gap-2">
          {onContinueToReview ? (
            <button type="button" onClick={onContinueToReview} className={PRIMARY_BUTTON}>
              Continuar para a revisão
            </button>
          ) : null}
          <button type="button" onClick={onBackToMapping} className={SECONDARY_BUTTON}>
            Ajustar mapeamento
          </button>
          <button type="button" onClick={onBackToFiles} className={SECONDARY_BUTTON}>
            Adicionar ou remover arquivos
          </button>
        </div>
      </div>
    </div>
  )
}
