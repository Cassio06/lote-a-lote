import { formatBrlCents } from '../../domain/acquisitions'
import {
  formatCompetencePeriod,
  type ExistingLegacyRecordSummary,
  type IntraBatchSimilarRowSummary,
  type MigrationFieldValidationError,
  type MigrationRowConflictDetail,
  type MigrationRowConflictResolution,
} from '../../migration'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon } from '../Icons'
import { CONFLICT_KIND_LABELS, CONFLICT_SCOPE_LABELS } from './reviewLabels'
import { shortHash } from './migrationLabels'
import { buildSimilarityResolution } from './reviewModel'
import { Badge, FieldMessages } from './reviewUi'

type SimilarityAction = 'import_as_distinct_occurrence' | 'discard_as_same_record' | 'keep_in_review_decide_later'

const SIMILARITY_OPTIONS: readonly { readonly action: SimilarityAction; readonly label: string; readonly hint: string }[] = [
  {
    action: 'import_as_distinct_occurrence',
    label: 'É outra ocorrência legítima',
    hint: 'Esta linha entra como registro próprio, mesmo parecida com a mostrada acima.',
  },
  {
    action: 'discard_as_same_record',
    label: 'É o mesmo registro: descartar esta linha',
    hint: 'A linha é ignorada e o registro parecido permanece como está.',
  },
  {
    action: 'keep_in_review_decide_later',
    label: 'Não sei agora: manter em revisão',
    hint: 'A linha fica fora do histórico até você decidir depois.',
  },
]

function ExistingRecordCard({ record, title }: { readonly record: ExistingLegacyRecordSummary; readonly title: string }) {
  const quantity = record.quantity === null ? 'sem quantidade' : `${record.quantity} un.`
  const amounts =
    record.recordKind === 'legacy_expense'
      ? `valor ${formatBrlCents(record.expenseAmountCents, 'ausente')}`
      : `custo ${formatBrlCents(record.unitCostCents, 'ausente')} · preço ${formatBrlCents(record.unitSalePriceCents, 'ausente')}`
  return (
    <li className="hm-surface-subtle flex min-w-0 flex-col gap-0.5 rounded-lg p-2.5 text-[11px]">
      <p className="font-semibold text-[var(--hm-text)]">{title}</p>
      <p className="break-words text-[var(--hm-text)]">{record.productOrLabel}</p>
      <p className="text-[var(--hm-text-secondary)]">
        {formatCompetencePeriod(record.competence)} · {quantity} · {amounts}
      </p>
      <p className="break-words text-[var(--hm-text-muted)]">
        Origem: {record.provenance.fileName} · aba “{record.provenance.sheetName}” · linha {record.provenance.rowNumber} ·
        SHA-256 <span className="font-mono">{shortHash(record.provenance.contentSha256)}</span>
      </p>
    </li>
  )
}

function BatchRowCard({ row }: { readonly row: IntraBatchSimilarRowSummary }) {
  const quantity = row.quantity === null ? 'sem quantidade' : `${row.quantity} un.`
  const amounts =
    row.rowKind === 'expense'
      ? `valor ${formatBrlCents(row.expenseAmountCents, 'ausente')}`
      : `custo ${formatBrlCents(row.unitCostCents, 'ausente')} · preço ${formatBrlCents(row.unitSalePriceCents, 'ausente')}`
  return (
    <li className="hm-surface-subtle flex min-w-0 flex-col gap-0.5 rounded-lg p-2.5 text-[11px]">
      <p className="font-semibold text-[var(--hm-text)]">Outro arquivo selecionado neste lote</p>
      <p className="break-words text-[var(--hm-text)]">{row.productOrLabel}</p>
      <p className="text-[var(--hm-text-secondary)]">
        {formatCompetencePeriod(row.competence)} · {quantity} · {amounts}
      </p>
      <p className="break-words text-[var(--hm-text-muted)]">
        Origem: {row.provenance.fileName} · aba “{row.provenance.sheetName}” · linha {row.provenance.rowNumber} ·
        SHA-256 <span className="font-mono">{shortHash(row.provenance.contentSha256)}</span>
      </p>
    </li>
  )
}

interface ConflictPanelProps {
  readonly idBase: string
  readonly conflict: MigrationRowConflictDetail
  readonly resolution: MigrationRowConflictResolution | null | undefined
  /** Só a disposição "confirmar" exige decisão de similaridade. */
  readonly requiresDecision: boolean
  readonly serverErrors: readonly MigrationFieldValidationError[]
  readonly stale: boolean
  readonly onResolve: (resolution: MigrationRowConflictResolution | null) => void
}

/**
 * Conflito por linha: origem idêntica (mesmo conteúdo e posição) é tratada à parte da
 * similaridade entre arquivos diferentes, inclusive os selecionados no mesmo lote. A decisão
 * de similaridade reconhece exatamente os candidatos que o servidor mostrou nesta conferência.
 */
export function ConflictPanel({
  idBase,
  conflict,
  resolution,
  requiresDecision,
  serverErrors,
  stale,
  onResolve,
}: ConflictPanelProps) {
  const isExact = conflict.kind === 'exact_origin_already_confirmed'
  const chosen = resolution?.action ?? null
  const candidateCount = conflict.candidateIds.length
  const headingId = `${idBase}-conflict-title`

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangleIcon className="h-4 w-4 shrink-0 text-[var(--hm-attention)]" aria-hidden="true" />
        <h5 id={headingId} className="text-sm font-bold text-[var(--hm-text)]">
          {CONFLICT_KIND_LABELS[conflict.kind]}
        </h5>
        <Badge tone="neutral">{CONFLICT_SCOPE_LABELS[conflict.sourceScope]}</Badge>
        <Badge tone="action">Decisão só para esta linha</Badge>
      </div>
      <p className="break-words text-xs leading-relaxed text-[var(--hm-text-secondary)]">{conflict.message}</p>

      <ul aria-label="Registros comparados" className="flex flex-col gap-1.5">
        {conflict.existingRecord ? (
          <ExistingRecordCard
            record={conflict.existingRecord}
            title={isExact ? 'Registro já importado desta mesma origem' : 'Registro existente'}
          />
        ) : null}
        {conflict.similarRecords.map((record) => (
          <ExistingRecordCard key={record.recordId} record={record} title="Registro parecido já confirmado" />
        ))}
        {conflict.intraBatchSimilarRows.map((row) => (
          <BatchRowCard key={row.candidateId} row={row} />
        ))}
      </ul>

      {conflict.fieldComparisons.length > 0 ? (
        <dl aria-label="Comparação campo a campo" className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
          {conflict.fieldComparisons.map((item) => (
            <div key={item.field} className="hm-surface-subtle min-w-0 rounded-lg p-2 text-[11px]">
              <dt className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--hm-text)]">
                {item.label}
                <Badge tone={item.comparison === 'equal' ? 'gain' : 'attention'}>
                  {item.comparison === 'equal' ? 'Igual' : 'Diferente'}
                </Badge>
              </dt>
              <dd className="break-words text-[var(--hm-text-secondary)]">Esta linha: {item.incomingDisplay}</dd>
              <dd className="break-words text-[var(--hm-text-secondary)]">Registro existente: {item.existingDisplay}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {isExact ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
            {conflict.revisionDiffersFromExisting
              ? 'Os valores revisados diferem do histórico já confirmado nesta origem. Alterar um registro confirmado aguarda D-11/D-18; por ora só é possível manter o histórico existente ou tirar a linha da seleção.'
              : 'O mesmo conteúdo na mesma posição já foi importado, mesmo com outro nome de arquivo ou outro mapeamento. Nada será duplicado.'}
          </p>
          <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-xs font-semibold text-[var(--hm-text)]">
            <input
              type="checkbox"
              checked={chosen === 'keep_existing_history'}
              onChange={(event) => onResolve(event.target.checked ? { action: 'keep_existing_history' } : null)}
              className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
            />
            <span className="min-w-0">Manter o histórico já confirmado (nenhum registro novo)</span>
          </label>
        </div>
      ) : (
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-xs font-semibold text-[var(--hm-text)]">
            Decisão para esta linha ({candidateCount} candidato(s) reconhecido(s))
          </legend>
          {!requiresDecision ? (
            <p className="text-[11px] text-[var(--hm-text-muted)]">
              Esta linha não será confirmada como histórico, então a decisão não é exigida agora.
            </p>
          ) : null}
          {SIMILARITY_OPTIONS.map((option) => {
            const optionId = `${idBase}-conflict-${option.action}`
            return (
              <div key={option.action} className="flex min-w-0 items-start gap-2.5">
                <input
                  id={optionId}
                  type="radio"
                  name={`${idBase}-conflict-decision`}
                  checked={chosen === option.action}
                  onChange={() => onResolve(buildSimilarityResolution(option.action, conflict))}
                  className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
                />
                <div className="min-w-0">
                  <label htmlFor={optionId} className="cursor-pointer text-xs font-semibold text-[var(--hm-text)]">
                    {option.label}
                  </label>
                  <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">{option.hint}</p>
                </div>
              </div>
            )
          })}
          <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
            Vincular ou mesclar com um registro existente não está disponível: aguarda as decisões D-11/D-18.
          </p>
        </fieldset>
      )}

      {chosen !== null ? (
        <div>
          <button type="button" onClick={() => onResolve(null)} className={SECONDARY_BUTTON}>
            Limpar decisão desta linha
          </button>
        </div>
      ) : null}
      <FieldMessages id={`${idBase}-conflict-errors`} serverErrors={serverErrors} stale={stale} />
    </section>
  )
}
