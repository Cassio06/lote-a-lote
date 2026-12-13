import { useEffect, useRef, useState } from 'react'
import { formatBrlCents, formatTimestampPtBr } from '../../domain/acquisitions'
import {
  formatCompetencePeriod,
  MIGRATION_REVERSAL_PENDING_STATE,
  type ConfirmMigrationBatchResult,
  type MigrationAuditProvenance,
  type MigrationFieldValidationError,
} from '../../migration'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { CheckCircleIcon } from '../Icons'
import { CompetenceTable, EffectStats, NonEffectsList, PendingPoliciesNote } from './EffectSummary'
import { shortHash } from './migrationLabels'
import { EXPENSE_OUTCOME_LABELS, SALES_OUTCOME_LABELS } from './reviewLabels'

const PAGE_SIZE = 25

interface ReportItem {
  readonly rowId: string
  readonly origin: string
  readonly label: string | null
  readonly status: string
  readonly competence: string
  readonly amounts: string
  readonly recordId: string | null
  readonly existingRecordId: string | null
  readonly reason: string
  readonly errors: readonly MigrationFieldValidationError[]
  readonly decision: string | null
}

function originText(provenance: MigrationAuditProvenance): string {
  return `${provenance.fileName} · aba “${provenance.sheetName}” · linha ${provenance.rowNumber}`
}

function decisionText(action: string | undefined, candidates: number | undefined): string | null {
  if (!action) {
    return null
  }
  const names: Record<string, string> = {
    keep_existing_history: 'manteve o histórico existente',
    import_as_distinct_occurrence: 'importou como ocorrência distinta',
    discard_as_same_record: 'descartou como mesmo registro',
    keep_in_review_decide_later: 'manteve em revisão para decidir depois',
  }
  const base = names[action] ?? action
  return candidates ? `Decisão: ${base} (${candidates} candidato(s) reconhecido(s))` : `Decisão: ${base}`
}

function buildItems(
  receipt: ConfirmMigrationBatchResult,
  labels: Readonly<Record<string, string>>,
): { readonly sales: readonly ReportItem[]; readonly expenses: readonly ReportItem[] } {
  const sales = receipt.rowOutcomes.map<ReportItem>((row) => ({
    rowId: row.rowId,
    origin: originText(row.provenance),
    label: labels[row.rowId] ?? null,
    status: SALES_OUTCOME_LABELS[row.outcomeStatus],
    competence: formatCompetencePeriod(row.competence),
    amounts: `custo ${
      row.outcomeStatus === 'confirmed_legacy_sale' && row.calculatedTotalCostCents === null
        ? 'desconhecido (não vale R$ 0,00)'
        : formatBrlCents(row.calculatedTotalCostCents, 'ausente')
    } · receita ${formatBrlCents(row.calculatedTotalRevenueCents, 'ausente')}`,
    recordId: row.createdLegacyRecordId,
    existingRecordId: row.existingRecordId,
    reason: row.reason,
    errors: row.fieldErrors,
    decision: decisionText(row.conflictDecision?.action, row.conflictDecision?.acknowledgedCandidateIds?.length),
  }))
  const expenses = receipt.expenseOutcomes.map<ReportItem>((row) => ({
    rowId: row.rowId,
    origin: originText(row.provenance),
    label: labels[row.rowId] ?? null,
    status: EXPENSE_OUTCOME_LABELS[row.outcomeStatus],
    competence: formatCompetencePeriod(row.competence),
    amounts: `valor ${formatBrlCents(row.resolvedAmountCents, 'ausente')} · não pago, sem caixa`,
    recordId: row.createdLegacyExpenseId,
    existingRecordId: row.existingRecordId,
    reason: row.reason,
    errors: row.fieldErrors,
    decision: decisionText(row.conflictDecision?.action, row.conflictDecision?.acknowledgedCandidateIds?.length),
  }))
  return { sales, expenses }
}

function OutcomeList({ title, items }: { readonly title: string; readonly items: readonly ReportItem[] }) {
  const [page, setPage] = useState(0)
  if (items.length === 0) {
    return null
  }
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const visible = items.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <h4 className="text-sm font-bold text-[var(--hm-text)]">
        {title} ({items.length})
      </h4>
      <ul className="flex min-w-0 flex-col gap-2">
        {visible.map((item) => (
          <li key={item.rowId} className="hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3 text-xs">
            <p className="break-words text-sm font-semibold text-[var(--hm-text)]">{item.label ?? item.origin}</p>
            {item.label ? <p className="break-words text-[11px] text-[var(--hm-text-muted)]">{item.origin}</p> : null}
            <p className="font-semibold text-[var(--hm-text)]">{item.status}</p>
            <p className="text-[var(--hm-text-secondary)]">
              {item.competence} · {item.amounts}
            </p>
            {item.recordId ? (
              <p className="break-words text-[11px] text-[var(--hm-text-muted)]">
                Registro criado: <span className="font-mono">{item.recordId}</span>
              </p>
            ) : null}
            {item.existingRecordId ? (
              <p className="break-words text-[11px] text-[var(--hm-text-muted)]">
                Registro já existente: <span className="font-mono">{item.existingRecordId}</span>
              </p>
            ) : null}
            {item.decision ? <p className="text-[11px] text-[var(--hm-text-secondary)]">{item.decision}</p> : null}
            <p className="break-words text-[11px] text-[var(--hm-text-secondary)]">{item.reason}</p>
            {item.errors.length > 0 ? (
              <ul className="flex flex-col gap-0.5 text-[11px] text-[var(--hm-attention)]">
                {item.errors.map((error, index) => (
                  <li key={`${error.code}-${index}`}>{error.message}</li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      {pageCount > 1 ? (
        <nav aria-label={`Paginação: ${title}`} className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} className={SECONDARY_BUTTON}>
            Anterior
          </button>
          <span className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
            Página {safePage + 1} de {pageCount}
          </span>
          <button
            type="button"
            disabled={safePage >= pageCount - 1}
            onClick={() => setPage(safePage + 1)}
            className={SECONDARY_BUTTON}
          >
            Próxima
          </button>
        </nav>
      ) : null}
    </section>
  )
}

/**
 * Corpo do recibo imutável do servidor: identificação, proveniência por arquivo, efeito, competências
 * e resultado por linha. Serve ao relatório logo após a confirmação e ao detalhe do histórico.
 */
export function BatchReceiptBody({
  receipt,
  labels,
  showReplay = true,
}: {
  readonly receipt: ConfirmMigrationBatchResult
  readonly labels: Readonly<Record<string, string>>
  /** Só faz sentido logo após enviar: no histórico, "recibo recuperado" não descreve o lote. */
  readonly showReplay?: boolean
}) {
  const items = buildItems(receipt, labels)
  return (
    <>
    <dl className="grid min-w-0 grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
      <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
        <dt className="text-[11px] text-[var(--hm-text-muted)]">Lote</dt>
        <dd className="break-words font-mono text-[11px] font-semibold text-[var(--hm-text)]">{receipt.batchId}</dd>
      </div>
      <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
        <dt className="text-[11px] text-[var(--hm-text-muted)]">Confirmado em</dt>
        <dd className="font-semibold text-[var(--hm-text)]">{formatTimestampPtBr(receipt.confirmedAt)}</dd>
        <dd className="break-words font-mono text-[11px] text-[var(--hm-text-muted)]">
          por {receipt.confirmedByUserId}
        </dd>
      </div>
      <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
        <dt className="text-[11px] text-[var(--hm-text-muted)]">Execução e chave</dt>
        <dd className="break-words font-mono text-[11px] font-semibold text-[var(--hm-text)]">{receipt.executionId}</dd>
        <dd className="break-words font-mono text-[11px] text-[var(--hm-text-muted)]">
          chave {receipt.idempotencyKey.slice(0, 8)}
          {showReplay ? ` · ${receipt.replayed ? 'recibo recuperado' : 'primeira gravação'}` : null}
        </dd>
      </div>
      <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5 sm:col-span-2 lg:col-span-3">
        <dt className="text-[11px] text-[var(--hm-text-muted)]">Versões da revisão</dt>
        <dd className="break-all font-mono text-[11px] text-[var(--hm-text)]">
          conteúdo {shortHash(receipt.contentHash)} · contexto {shortHash(receipt.reviewContextHash)}
        </dd>
      </div>
    </dl>

    <section aria-label="Arquivos de origem" className="flex min-w-0 flex-col gap-2">
      <h4 className="text-sm font-bold text-[var(--hm-text)]">Arquivos de origem ({receipt.auditFiles.length})</h4>
      <ul className="flex flex-col gap-1.5">
        {receipt.auditFiles.map((file) => (
          <li
            key={`${file.contentSha256}-${file.sheetIndex}-${file.fileName}`}
            className="hm-surface-subtle min-w-0 rounded-lg p-2.5 text-[11px] text-[var(--hm-text-secondary)]"
          >
            <span className="font-semibold text-[var(--hm-text)]">{file.fileName}</span> · aba “{file.sheetName}” ·
            SHA-256 <span className="font-mono">{shortHash(file.contentSha256)}</span> · mapeamento{' '}
            {file.mappingVersion} · preparado em {formatTimestampPtBr(file.preparedAt)}
          </li>
        ))}
      </ul>
    </section>

    <EffectStats summary={receipt.summary} settled />
    <CompetenceTable items={receipt.summary.byCompetence} />
    <NonEffectsList />

    <OutcomeList title="Resultado por venda" items={items.sales} />
    <OutcomeList title="Resultado por despesa" items={items.expenses} />

    <p className="hm-surface-subtle rounded-xl p-3 text-xs leading-relaxed text-[var(--hm-text-secondary)]">
      <strong>Desfazer este lote:</strong> {MIGRATION_REVERSAL_PENDING_STATE.reason} Nenhuma reversão é oferecida
      nesta tela. Exportar o relatório aguarda decisão de produto; os arquivos originais continuam com você.
    </p>
    <PendingPoliciesNote />
    </>
  )
}

interface ConfirmationReportProps {
  readonly receipt: ConfirmMigrationBatchResult
  readonly message: string
  readonly labels: Readonly<Record<string, string>>
  readonly onDismiss: () => void
  readonly onContinueToOpening?: () => void
  readonly onNewPreparation: () => void
}

/** Relatório auditável do lote: recibo imutável do servidor, por linha, despesa e arquivo. */
export function ConfirmationReport({ receipt, message, labels, onDismiss, onNewPreparation, onContinueToOpening }: ConfirmationReportProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus()
  }, [receipt.executionId])

  return (
    <section
      aria-labelledby="titulo-relatorio-lote"
      className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl border border-[var(--hm-gain)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <CheckCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-gain)]" aria-hidden="true" />
        <div className="min-w-0">
          <h3
            id="titulo-relatorio-lote"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)] outline-offset-4"
          >
            Relatório do lote confirmado
          </h3>
          <p role="status" className="mt-0.5 text-sm leading-relaxed text-[var(--hm-text-secondary)]">
            {message}
          </p>
        </div>
      </div>

      <BatchReceiptBody receipt={receipt} labels={labels} />

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {onContinueToOpening ? (
          <button type="button" onClick={onContinueToOpening} className={PRIMARY_BUTTON}>
            Ir para 5. Abertura
          </button>
        ) : null}
        <button type="button" onClick={onNewPreparation} className={onContinueToOpening ? SECONDARY_BUTTON : PRIMARY_BUTTON}>
          Preparar outro lote
        </button>
        <button type="button" onClick={onDismiss} className={SECONDARY_BUTTON}>
          Fechar relatório
        </button>
      </div>
    </section>
  )
}
