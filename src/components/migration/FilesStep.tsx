import { useState, type ChangeEvent } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { InfoHint } from '../ui/InfoHint'
import {
  DEFAULT_MIGRATION_LIMITS,
  formatBytesHuman,
  formatCompetencePeriod,
  type DuplicateContentGroup,
} from '../../migration'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, CheckCircleIcon, TrashIcon } from '../Icons'
import {
  ERROR_CODE_LABELS,
  LAYOUT_KIND_LABELS,
  shortHash,
} from './migrationLabels'
import {
  describeImportNote,
  makeSheetKey,
  type AcceptedFileEntry,
  type NoticeView,
  type RejectedFileEntry,
  type SheetConfig,
} from './migrationModel'
import { IssueList, Notice } from './migrationUi'

export interface ReadingState {
  readonly fileNames: readonly string[]
}

interface FilesStepProps {
  readonly accepted: readonly AcceptedFileEntry[]
  readonly rejected: readonly RejectedFileEntry[]
  readonly notices: readonly NoticeView[]
  readonly duplicateGroups: readonly DuplicateContentGroup[]
  readonly configs: Readonly<Record<string, SheetConfig>>
  readonly reading: ReadingState | null
  readonly includedSheetCount: number
  readonly onSelectFiles: (files: readonly File[]) => void
  readonly onCancelReading: () => void
  readonly onRemoveAccepted: (fileId: string) => void
  readonly onDismissRejected: (entryId: string) => void
  readonly onToggleSheet: (sheetKey: string, included: boolean) => void
  readonly onNext: () => void
}

export function FilesStep({
  accepted,
  rejected,
  notices,
  duplicateGroups,
  configs,
  reading,
  includedSheetCount,
  onSelectFiles,
  onCancelReading,
  onRemoveAccepted,
  onDismissRejected,
  onToggleSheet,
  onNext,
}: FilesStepProps) {
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null)
  const limits = DEFAULT_MIGRATION_LIMITS
  const duplicateIds = new Set(duplicateGroups.flatMap((group) => group.fileIds))

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const files = Array.from(input.files ?? [])
    // Permite escolher o mesmo arquivo de novo depois de removê-lo.
    input.value = ''
    onSelectFiles(files)
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <ConfirmDialog
        open={removing !== null}
        title="Remover este arquivo?"
        description={removing ? "As escolhas feitas para " + removing.name + " serão descartadas." : ""}
        confirmLabel="Remover arquivo"
        cancelLabel="Voltar"
        tone="danger"
        onConfirm={() => {
          if (removing) onRemoveAccepted(removing.id)
          setRemoving(null)
        }}
        onCancel={() => setRemoving(null)}
      />
      <div className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-5">
        <div className="relative flex min-w-0 flex-col gap-2">
          <input
            id="migration-file-input"
            type="file"
            multiple
            accept=".xlsx,.csv"
            disabled={reading !== null}
            onChange={handleChange}
            className="peer sr-only"
          />
          <label
            htmlFor="migration-file-input"
            className={[
              'inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold sm:w-fit',
              'bg-[var(--hm-action)] text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)]',
              'peer-focus-visible:outline peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--hm-focus-ring)]',
              'peer-disabled:cursor-default peer-disabled:opacity-50',
            ].join(' ')}
          >
            Selecionar arquivos XLSX ou CSV
          </label>
          <p className="text-xs text-[var(--hm-text-muted)]">
            Limites padrão: até {limits.maxFilesPerSelection} arquivos na sessão,{' '}
            {formatBytesHuman(limits.maxFileSizeBytes)} por arquivo e{' '}
            {formatBytesHuman(limits.maxTotalSelectionBytes)} no total. Macros, vínculos externos e
            conteúdo ativo são recusados.
          </p>
        </div>

        <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
          Escolha um ou mais arquivos <code>.xlsx</code> ou <code>.csv</code>. Um arquivo recusado não
          derruba os demais, e nada é gravado: a leitura acontece no navegador e o arquivo original
          permanece intacto.
        </p>

        {reading ? (
          <div role="status" aria-live="polite" className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-3 text-xs">
            <p className="font-semibold text-[var(--hm-text)]">
              Lendo {reading.fileNames.length} arquivo(s) no navegador…
            </p>
            <progress aria-label="Leitura em andamento" className="h-2 w-full" />
            <p className="break-words text-[var(--hm-text-secondary)]">{reading.fileNames.join(', ')}</p>
            <p className="text-[var(--hm-text-muted)]">
              O avanço por arquivo não é informado pelo leitor; cancelar mantém os arquivos já lidos.
            </p>
            <button type="button" onClick={onCancelReading} className={`${SECONDARY_BUTTON} w-fit`}>
              Cancelar leitura
            </button>
          </div>
        ) : null}
      </div>

      {notices.length > 0 ? (
        <div role="alert" className="flex flex-col gap-2">
          {notices.map((notice, index) => (
            <Notice key={`${notice.message}-${index}`} severity={notice.severity}>
              {describeImportNote(notice.message)}
            </Notice>
          ))}
        </div>
      ) : null}

      {duplicateGroups.length > 0 ? (
        <section aria-label="Arquivos com conteúdo idêntico" className="flex flex-col gap-2">
          {duplicateGroups.map((group) => (
            <Notice key={group.contentSha256} severity="info">
              <InfoHint label="Como os arquivos foram comparados">Código do conteúdo (SHA-256) {shortHash(group.contentSha256)}…</InfoHint>
              Conteúdo idêntico em {group.fileNames.join(' e ')}.
              Nenhum foi descartado: remova o que não deve ser preparado. Linhas repetidas dentro de um
              mesmo arquivo continuam sendo registros distintos.
            </Notice>
          ))}
        </section>
      ) : null}

      {rejected.length > 0 ? (
        <section aria-label="Arquivos recusados" className="flex flex-col gap-2.5">
          {rejected.map((entry) => (
            <article
              key={entry.entryId}
              className="hm-badge-attention flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-2xl p-4 text-xs"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <h3 className="break-words text-sm font-semibold">Arquivo recusado: {entry.fileName}</h3>
                  <p className="mt-0.5 break-words">{describeImportNote(entry.error.message)}</p>
                  {entry.error.detail ? <InfoHint label="Detalhe da falha de leitura">{entry.error.detail}</InfoHint> : null}
                  <p className="mt-1 text-[11px]">
                    {ERROR_CODE_LABELS[entry.error.code]} · {formatBytesHuman(entry.sizeBytes)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onDismissRejected(entry.entryId)}
                aria-label={`Dispensar aviso do arquivo ${entry.fileName}`}
                className={SECONDARY_BUTTON}
              >
                Dispensar
              </button>
            </article>
          ))}
        </section>
      ) : null}

      {accepted.length > 0 ? (
        <section aria-label="Arquivos lidos" className="flex flex-col gap-3">
          {accepted.map((entry) => {
            const { file } = entry
            return (
              <article key={file.fileId} className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <h3 className="flex items-start gap-2 break-words text-sm font-bold text-[var(--hm-text)] sm:text-base">
                      <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hm-gain)]" aria-hidden="true" />
                      <span className="min-w-0">{file.fileName}</span>
                    </h3>
                    <p className="mt-1 break-words text-[11px] text-[var(--hm-text-muted)]">
                      <InfoHint label="Detalhes da leitura do arquivo">
                        SHA-256{' '}
                        <span className="font-mono">{shortHash(file.contentSha256)}…</span> · ID da sessão{' '}
                        <span className="font-mono">{file.fileId}</span>
                        {file.extension === '.csv'
                          ? ` · separador ${file.detectedDelimiter === '\t' ? 'tabulação' : (file.detectedDelimiter ?? 'não detectado')} · codificação ${file.detectedEncoding ?? 'não detectada'}`
                          : ''}
                      </InfoHint>
                      {formatBytesHuman(file.sizeBytes)} · {file.sheets.length} aba(s)
                    </p>
                    {duplicateIds.has(file.fileId) ? (
                      <p className="hm-badge-action mt-1.5 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold">
                        Conteúdo idêntico a outro arquivo da sessão
                      </p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    disabled={reading !== null}
                    onClick={() => setRemoving({ id: file.fileId, name: file.fileName })}
                    aria-label={`Remover arquivo ${file.fileName} (${file.fileId})`}
                    className={SECONDARY_BUTTON}
                  >
                    <TrashIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    Remover
                  </button>
                </div>

                {file.fileWarnings.length > 0 ? (
                  <IssueList issues={file.fileWarnings} label={`Avisos do arquivo ${file.fileName}`} />
                ) : null}

                <fieldset className="flex min-w-0 flex-col gap-2">
                  <legend className="mb-1 text-xs font-semibold text-[var(--hm-text-secondary)]">
                    Abas de {file.fileName} que entram na preparação
                  </legend>
                  {file.sheets.map((sheet, index) => {
                    const profile = entry.profiles[index]
                    if (!profile) {
                      return null
                    }
                    const sheetKey = makeSheetKey(file.fileId, sheet.sheetIndex)
                    const included = configs[sheetKey]?.included ?? false
                    return (
                      <label
                        key={sheetKey}
                        className="hm-surface-subtle flex min-w-0 cursor-pointer items-start gap-3 rounded-xl p-3"
                      >
                        <input
                          type="checkbox"
                          checked={included}
                          onChange={(event) => onToggleSheet(sheetKey, event.target.checked)}
                          className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--hm-action)]"
                        />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="break-words text-sm font-semibold text-[var(--hm-text)]">{sheet.name}</span>
                            <span className="hm-badge-action rounded-full px-2 py-0.5 text-[11px] font-semibold">
                              {LAYOUT_KIND_LABELS[profile.layoutKind]}
                            </span>
                            {sheet.isHidden ? (
                              <span className="hm-badge-attention rounded-full px-2 py-0.5 text-[11px] font-semibold">
                                Aba oculta
                              </span>
                            ) : null}
                          </span>
                          <span className="break-words text-xs text-[var(--hm-text-secondary)]">{profile.layoutReason}</span>
                          <span className="text-[11px] text-[var(--hm-text-muted)]">
                            {sheet.rowCount} linha(s) · período sugerido:{' '}
                            {formatCompetencePeriod(profile.suggestedCompetence)}
                          </span>
                        </span>
                      </label>
                    )
                  })}
                </fieldset>
              </article>
            )
          })}
        </section>
      ) : rejected.length === 0 && reading === null ? (
        <p role="status" className="hm-surface-subtle rounded-2xl p-5 text-center text-sm text-[var(--hm-text-secondary)]">
          Nenhum arquivo na sessão ainda. Selecione planilhas <code>.xlsx</code> ou <code>.csv</code> para
          começar a preparação.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" disabled={includedSheetCount === 0} onClick={onNext} className={PRIMARY_BUTTON}>
          Avançar para o mapeamento ({includedSheetCount} aba(s))
        </button>
      </div>
    </div>
  )
}
