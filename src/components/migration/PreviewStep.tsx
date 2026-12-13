import { useMemo, useState } from 'react'
import { downloadFile } from '../../app/downloadFile'
import {
  buildMigrationPreviewReportFile,
  summarizeSheetSelection,
  type MigrationPreviewReportSheet,
  type SheetLocalSelectionState,
} from '../../migration'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import {
  createSafeInitialSelection,
  type PreviewOutcome,
  type RejectedFileEntry,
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
  /** Todas as abas dos arquivos aceitos, na ordem da sessão, incluindo as que ficaram fora da prévia. */
  readonly allRefs?: readonly SheetRef[]
  /** Arquivos recusados na leitura; entram no relatório local só com nome, hash e código do motivo. */
  readonly rejectedFiles?: readonly RejectedFileEntry[]
  readonly selections: Readonly<Record<string, SheetLocalSelectionState>>
  readonly onChangeSelection: SelectionSetter
  readonly onBackToMapping: () => void
  readonly onBackToFiles: () => void
  /** Presente só quando o ambiente oferece a revisão e a confirmação do histórico (MIG-02). */
  readonly onContinueToReview?: () => void
}

const FAILED_SHEET_REASON = 'Prévia não preparada com o mapeamento atual.'

function describeSkippedSheet(ref: SheetRef): string {
  if (ref.profile.isHidden) {
    return 'Aba oculta; fora da prévia por padrão.'
  }
  if (ref.profile.layoutKind === 'empty_sheet') {
    return 'Aba vazia ou modelo sem registros preenchidos; fora da prévia por padrão.'
  }
  if (ref.profile.layoutKind === 'patrimony_optional') {
    return 'Aba patrimonial opcional; fora desta preparação.'
  }
  return 'Aba desmarcada na etapa de arquivos.'
}

/**
 * Monta as abas do relatório com a MESMA seleção mostrada na tela. Abas fora da prévia ficam como
 * `skipped` e só a falha ao calcular a prévia vira `failed`.
 */
function buildReportSheets(
  allRefs: readonly SheetRef[],
  results: readonly PreviewResult[],
  selections: Readonly<Record<string, SheetLocalSelectionState>>,
): readonly MigrationPreviewReportSheet[] {
  const outcomes = new Map(results.map(({ ref, outcome }) => [ref.sheetKey, outcome]))
  return allRefs.map((ref): MigrationPreviewReportSheet => {
    const identity = {
      fileName: ref.file.fileName,
      contentSha256: ref.file.contentSha256,
      sheetName: ref.sheet.name,
      sheetIndex: ref.sheet.sheetIndex,
      layoutKind: ref.profile.layoutKind,
    }
    const outcome = outcomes.get(ref.sheetKey)
    if (!outcome) {
      return { status: 'skipped', ...identity, reason: describeSkippedSheet(ref) }
    }
    if (!outcome.ok) {
      // Rótulo fixo: a mensagem da falha não entra no arquivo para não carregar descrição de exceção.
      return { status: 'failed', ...identity, reason: FAILED_SHEET_REASON }
    }
    return {
      status: 'prepared',
      preview: outcome.preview,
      selection: selections[ref.sheetKey] ?? createSafeInitialSelection(outcome.preview),
    }
  })
}

function PreviewReportDownload({
  allRefs,
  results,
  selections,
  rejectedFiles,
}: {
  readonly allRefs: readonly SheetRef[]
  readonly results: readonly PreviewResult[]
  readonly selections: Readonly<Record<string, SheetLocalSelectionState>>
  readonly rejectedFiles: readonly RejectedFileEntry[]
}) {
  const [status, setStatus] = useState<'idle' | 'done' | 'failed'>('idle')

  function handleDownload() {
    try {
      const file = buildMigrationPreviewReportFile({
        sheets: buildReportSheets(allRefs, results, selections),
        rejectedFiles: rejectedFiles.map((entry) => ({
          fileName: entry.fileName,
          contentSha256: entry.contentSha256,
          reasonCode: entry.error.code,
        })),
      })
      downloadFile(file)
      setStatus('done')
    } catch {
      setStatus('failed')
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
          O relatório JSON é gerado neste aparelho, sem envio. Confira o conteúdo localmente antes de compartilhar.
        </p>
        <div>
          <button type="button" onClick={handleDownload} className={SECONDARY_BUTTON}>
            Baixar relatório da prévia (JSON)
          </button>
        </div>
      </div>
      <div role="status" aria-live="polite">
        {status === 'failed' ? (
          <Notice severity="info">
            Não foi possível baixar o relatório agora. A prévia e a seleção continuam como estavam; tente de novo.
          </Notice>
        ) : status === 'done' ? (
          <p className="text-xs text-[var(--hm-text-muted)]">Relatório gerado neste aparelho.</p>
        ) : null}
      </div>
    </div>
  )
}

export function PreviewStep({
  results,
  allRefs,
  rejectedFiles,
  selections,
  onChangeSelection,
  onBackToMapping,
  onBackToFiles,
  onContinueToReview,
}: PreviewStepProps) {
  const [requestedKey, setRequestedKey] = useState<string | null>(null)
  const reportRefs = allRefs ?? results.map(({ ref }) => ref)
  const reportRejected = rejectedFiles ?? []
  const hasReportContent = reportRefs.length > 0 || reportRejected.length > 0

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
        {hasReportContent ? (
          <div className="hm-surface rounded-2xl p-4">
            <PreviewReportDownload
              allRefs={reportRefs}
              results={results}
              selections={selections}
              rejectedFiles={reportRejected}
            />
          </div>
        ) : null}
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

      {hasReportContent ? (
        <div className="hm-surface min-w-0 rounded-2xl p-4">
          <PreviewReportDownload
            allRefs={reportRefs}
            results={results}
            selections={selections}
            rejectedFiles={reportRejected}
          />
        </div>
      ) : null}
    </div>
  )
}
