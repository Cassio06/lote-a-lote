import { describeImportNote } from './migrationModel'
import { useEffect, useRef, useState } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  formatCompetencePeriod,
  type ExistingLegacyRecordSummary,
  type IntraBatchSimilarRowSummary,
  type MigrationFieldValidationError,
  type MigrationRowConflictResolution,
} from '../../migration'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon } from '../Icons'
import { CONFLICT_KIND_LABELS, CONFLICT_SCOPE_LABELS } from './reviewLabels'
import { shortHash } from './migrationLabels'
import {
  buildSimilarityResolution,
  describeConflictCoverage,
  isConflictActionAllowed,
  type ConflictCoverage,
  type ConflictWithCoverage,
} from './reviewModel'
import { Badge, FieldMessages } from './reviewUi'

type SimilarityAction = 'import_as_distinct_occurrence' | 'discard_as_same_record' | 'keep_in_review_decide_later'

const SIMILARITY_OPTIONS: readonly {
  readonly action: SimilarityAction
  readonly label: string
  readonly hint: string
}[] = [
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

const RECORD_KIND_LABELS: Readonly<Record<ExistingLegacyRecordSummary['recordKind'], string>> = {
  legacy_sale: 'Gravado como venda legada',
  legacy_expense: 'Gravado como despesa legada',
}

const ROW_KIND_BY_RECORD: Readonly<Record<ExistingLegacyRecordSummary['recordKind'], 'sales' | 'expense'>> = {
  legacy_sale: 'sales',
  legacy_expense: 'expense',
}

export type ConflictRowKind = 'sales' | 'expense'

function ExistingRecordCard({
  record,
  title,
  compared,
}: {
  readonly record: ExistingLegacyRecordSummary
  readonly title: string
  readonly compared?: boolean
}) {
  const quantity = record.quantity === null ? 'sem quantidade' : `${record.quantity} un.`
  const amounts =
    record.recordKind === 'legacy_expense'
      ? `valor ${formatBrlCents(record.expenseAmountCents, 'ausente')}`
      : `custo ${formatBrlCents(record.unitCostCents, 'ausente')} · preço ${formatBrlCents(record.unitSalePriceCents, 'ausente')}`
  return (
    <li
      tabIndex={compared ? -1 : undefined}
      data-compared={compared ? 'true' : undefined}
      className="hm-surface-subtle flex min-w-0 flex-col gap-0.5 rounded-lg p-2.5 text-[11px] outline-offset-2"
    >
      <p className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--hm-text)]">
        {title}
        <Badge tone="neutral">{RECORD_KIND_LABELS[record.recordKind]}</Badge>
      </p>
      <p className="break-words text-[var(--hm-text)]">{record.productOrLabel}</p>
      <p className="text-[var(--hm-text-secondary)]">
        {formatCompetencePeriod(record.competence)} · {quantity} · {amounts}
      </p>
      <p className="break-words text-[var(--hm-text-muted)]">
        Origem: {record.provenance.fileName} · aba “{record.provenance.sheetName}” · linha {record.provenance.rowNumber}{' '}
        · SHA-256 <span className="font-mono">{shortHash(record.provenance.contentSha256)}</span>
      </p>
    </li>
  )
}

function BatchRowCard({ row, compared }: { readonly row: IntraBatchSimilarRowSummary; readonly compared?: boolean }) {
  const quantity = row.quantity === null ? 'sem quantidade' : `${row.quantity} un.`
  const amounts =
    row.rowKind === 'expense'
      ? `valor ${formatBrlCents(row.expenseAmountCents, 'ausente')}`
      : `custo ${formatBrlCents(row.unitCostCents, 'ausente')} · preço ${formatBrlCents(row.unitSalePriceCents, 'ausente')}`
  return (
    <li
      tabIndex={compared ? -1 : undefined}
      data-compared={compared ? 'true' : undefined}
      className="hm-surface-subtle flex min-w-0 flex-col gap-0.5 rounded-lg p-2.5 text-[11px] outline-offset-2"
    >
      <p className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--hm-text)]">
        Outro arquivo selecionado neste lote
        <Badge tone="neutral">{row.rowKind === 'expense' ? 'Despesa em preparação' : 'Venda em preparação'}</Badge>
      </p>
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

/** Quantos registros comparados aparecem de início e quantos entram a cada "Mostrar mais". */
export const INITIAL_VISIBLE_CANDIDATES = 5
export const CANDIDATE_REVEAL_STEP = 25

function CoverageNotice({
  coverage,
  distinctAllowed,
  isExact,
}: {
  readonly coverage: ConflictCoverage
  readonly distinctAllowed: boolean
  readonly isExact: boolean
}) {
  if (isExact || (coverage.coverage === 'complete' && coverage.seen <= 1)) {
    return null
  }
  if (coverage.coverage === 'complete') {
    return (
      <p role="status" className="hm-badge-gain rounded-lg p-2 text-[11px] leading-snug">
        <strong>Cobertura completa:</strong> o servidor comparou {coverage.seen} candidato(s) e todos estão reconhecidos
        nesta decisão. Nenhum ficou de fora.
      </p>
    )
  }
  const countText =
    coverage.omitted > 0
      ? `Você está vendo ${coverage.seen} de ${coverage.total} candidato(s) semelhantes; ${coverage.omitted} ficaram fora da lista e não foram comparados.`
      : `Você está vendo ${coverage.seen} candidato(s) semelhantes, mas o servidor limitou a lista e não informou quantos ficaram de fora.`
  return (
    <div
      role="alert"
      className="hm-badge-attention flex min-w-0 flex-col gap-1 rounded-lg p-2.5 text-[11px] leading-snug"
    >
      <p>
        <strong>Cobertura parcial dos candidatos.</strong> {countText}
      </p>
      <p>
        {distinctAllowed
          ? 'Confira com atenção antes de decidir: a decisão vale só para os candidatos mostrados.'
          : 'Por isso “É outra ocorrência legítima” não é oferecida: não dá para afirmar que a linha é diferente de candidatos que não foram comparados. Descarte ou mantenha em revisão.'}
      </p>
    </div>
  )
}

interface ConflictPanelProps {
  readonly idBase: string
  readonly conflict: ConflictWithCoverage
  /** Tipo da linha em edição. Permite avisar quando o registro comparado foi gravado como outro tipo. */
  readonly rowKind?: ConflictRowKind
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
  rowKind,
  resolution,
  requiresDecision,
  serverErrors,
  stale,
  onResolve,
}: ConflictPanelProps) {
  const isExact = conflict.kind === 'exact_origin_already_confirmed'
  const chosen = resolution?.action ?? null
  const coverage = describeConflictCoverage(conflict)
  const headingId = `${idBase}-conflict-title`
  const compared = [
    ...conflict.similarRecords.map((record) => ({ key: `r-${record.recordId}`, record, row: null })),
    ...conflict.intraBatchSimilarRows.map((row) => ({ key: `b-${row.candidateId}`, record: null, row })),
  ]
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_CANDIDATES)
  const revealStartRef = useRef<number | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)
  const shown = Math.min(visibleCount, compared.length)
  const hidden = compared.length - shown
  const options = SIMILARITY_OPTIONS.filter((option) => isConflictActionAllowed(conflict, option.action))
  const distinctAllowed = isConflictActionAllowed(conflict, 'import_as_distinct_occurrence')
  const keepExistingAllowed = isConflictActionAllowed(conflict, 'keep_existing_history')
  // O tipo vem do próprio registro comparado, nunca da proveniência (arquivo, aba ou linha).
  const mismatchedKinds = rowKind
    ? [
        ...new Set(
          [conflict.existingRecord, ...conflict.similarRecords]
            .filter((record): record is ExistingLegacyRecordSummary => record !== null)
            .filter((record) => ROW_KIND_BY_RECORD[record.recordKind] !== rowKind)
            .map((record) => record.recordKind),
        ),
      ]
    : []

  // Depois de "Mostrar mais", o foco vai ao primeiro registro novo (ou à lista, se não houver).
  useEffect(() => {
    const start = revealStartRef.current
    if (start === null) {
      return
    }
    revealStartRef.current = null
    const items = listRef.current?.querySelectorAll<HTMLElement>('li[data-compared="true"]')
    ;(items?.[start] ?? listRef.current)?.focus()
  }, [visibleCount])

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
      <p className="break-words text-xs leading-relaxed text-[var(--hm-text-secondary)]">{describeImportNote(conflict.message)}</p>

      {mismatchedKinds.length > 0 ? (
        <p role="note" className="hm-badge-attention rounded-lg p-2 text-[11px] leading-snug">
          <strong>Tipo diferente do desta linha.</strong>{' '}
          {mismatchedKinds
            .map((kind) => RECORD_KIND_LABELS[kind].replace('Gravado como', 'Há registro gravado como'))
            .join('; ')}
          , mas esta linha está sendo editada como {rowKind === 'expense' ? 'despesa' : 'venda'}. O tipo gravado
          prevalece e não é reclassificado aqui; os valores mostrados são os do registro original.
        </p>
      ) : null}

      <CoverageNotice coverage={coverage} distinctAllowed={distinctAllowed} isExact={isExact} />

      <ul
        ref={listRef}
        tabIndex={-1}
        aria-label="Registros comparados"
        className="flex flex-col gap-1.5 outline-offset-2"
      >
        {conflict.existingRecord ? (
          <ExistingRecordCard
            record={conflict.existingRecord}
            title={isExact ? 'Registro já importado desta mesma origem' : 'Registro existente'}
          />
        ) : null}
        {compared
          .slice(0, shown)
          .map((item) =>
            item.record ? (
              <ExistingRecordCard
                key={item.key}
                record={item.record}
                title="Registro parecido já confirmado"
                compared
              />
            ) : (
              <BatchRowCard key={item.key} row={item.row} compared />
            ),
          )}
      </ul>
      {compared.length > INITIAL_VISIBLE_CANDIDATES ? (
        <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
          <p role="status" className="text-[11px] text-[var(--hm-text-secondary)]">
            Mostrando {shown} de {compared.length} registro(s) comparado(s) recebidos
            {coverage.omitted > 0 ? `; mais ${coverage.omitted} ficaram fora da lista do servidor` : ''}.
          </p>
          {hidden > 0 ? (
            <button
              type="button"
              onClick={() => {
                revealStartRef.current = shown
                setVisibleCount(shown + CANDIDATE_REVEAL_STEP)
              }}
              className={SECONDARY_BUTTON}
            >
              Mostrar mais {Math.min(CANDIDATE_REVEAL_STEP, hidden)}
            </button>
          ) : null}
        </div>
      ) : null}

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
              <dd className="break-words text-[var(--hm-text-secondary)]">
                Registro existente: {item.existingDisplay}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {isExact ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
            {conflict.revisionDiffersFromExisting
              ? 'Os valores revisados diferem do histórico já confirmado nesta origem. Nesta etapa só é possível manter o histórico existente ou tirar a linha da seleção.'
              : 'O mesmo conteúdo na mesma posição já foi importado, mesmo com outro nome de arquivo ou outro mapeamento. Nada será duplicado.'}
          </p>
          {keepExistingAllowed ? (
            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-xs font-semibold text-[var(--hm-text)]">
              <input
                type="checkbox"
                checked={chosen === 'keep_existing_history'}
                onChange={(event) => onResolve(event.target.checked ? { action: 'keep_existing_history' } : null)}
                className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
              />
              <span className="min-w-0">Manter o histórico já confirmado (nenhum registro novo)</span>
            </label>
          ) : (
            <p role="status" className="text-[11px] text-[var(--hm-text-muted)]">
              O servidor não autorizou nenhuma decisão para esta linha agora. Refaça a conferência ou tire a linha da
              seleção.
            </p>
          )}
        </div>
      ) : (
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-xs font-semibold text-[var(--hm-text)]">
            Decisão para esta linha (
            {coverage.coverage === 'partial_bounded' && coverage.omitted > 0
              ? `${coverage.seen} de ${coverage.total} candidato(s) reconhecido(s); ${coverage.omitted} fora da lista`
              : `${coverage.seen} candidato(s) reconhecido(s)`}
            )
          </legend>
          {!requiresDecision ? (
            <p className="text-[11px] text-[var(--hm-text-muted)]">
              Esta linha não será confirmada como histórico, então a decisão não é exigida agora.
            </p>
          ) : null}
          {options.length === 0 ? (
            <p role="status" className="text-[11px] text-[var(--hm-text-muted)]">
              O servidor não autorizou nenhuma decisão para esta linha agora. Refaça a conferência ou tire a linha da
              seleção.
            </p>
          ) : null}
          {options.map((option) => {
            const optionId = `${idBase}-conflict-${option.action}`
            return (
              <div key={option.action} className="relative flex min-h-11 min-w-0 items-start gap-2.5 py-1">
                <input
                  id={optionId}
                  type="radio"
                  name={`${idBase}-conflict-decision`}
                  checked={chosen === option.action}
                  onChange={() => onResolve(buildSimilarityResolution(option.action, conflict))}
                  className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
                />
                <div className="min-w-0">
                  <label htmlFor={optionId} className="cursor-pointer text-xs font-semibold text-[var(--hm-text)] after:absolute after:inset-0">
                    {option.label}
                  </label>
                  <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">{option.hint}</p>
                </div>
              </div>
            )
          })}
          <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
            Vincular ou mesclar com um registro existente não está disponível.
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
