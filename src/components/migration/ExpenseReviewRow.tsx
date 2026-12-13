import { memo, useId } from 'react'
import { formatBrlCents, formatCentsForInput } from '../../domain/acquisitions'
import {
  formatCompetencePeriod,
  formatPtBrPercent,
  type LegacyExpenseBaseKind,
  type LegacyExpenseInputMode,
  type MigrationRowConflictResolution,
  type ReviewedExpenseRowResult,
} from '../../migration'
import { FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ConflictPanel } from './ConflictPanel'
import { shortHash, sourceLabel } from './migrationLabels'
import { RECORD_CELL, RECORD_ROW, IssueList } from './migrationUi'
import {
  EXPENSE_BASE_LABELS,
  EXPENSE_DISPOSITION_LABELS,
  EXPENSE_MODE_LABELS,
  OFFERED_EXPENSE_BASES,
  REVIEW_STATE_LABELS,
} from './reviewLabels'
import {
  calculateExpenseAmount,
  errorsForField,
  restoreExpenseOriginal,
  setExpenseBaseKind,
  setExpenseConflictResolution,
  setExpenseDisposition,
  setExpenseFlag,
  setExpenseLabel,
  setExpenseMode,
  setExpenseSelected,
  setExpenseText,
  setExpenseZeroConfirmation,
  type ExpenseDraftRow,
  type ExpenseTextField,
} from './reviewModel'
import { Badge, CheckField, FieldMessages, SelectField, TextField } from './reviewUi'

export type ExpenseRowUpdater = (rowId: string, update: (row: ExpenseDraftRow) => ExpenseDraftRow) => void

interface ExpenseReviewRowProps {
  readonly row: ExpenseDraftRow
  readonly result: ReviewedExpenseRowResult | null
  readonly stale: boolean
  readonly highlighted: boolean
  readonly onUpdate: ExpenseRowUpdater
}

const MODES: readonly LegacyExpenseInputMode[] = [
  'fixed_amount',
  'percentage_of_base',
  'percentage_with_confirmed_override',
]

const MODE_HINTS: Readonly<Record<LegacyExpenseInputMode, string>> = {
  fixed_amount: 'Um único registro com o valor em R$ informado. Sem percentual nem base.',
  percentage_of_base: 'Um único registro calculado pelo percentual sobre a base escolhida.',
  percentage_with_confirmed_override:
    'Um único registro: a planilha traz percentual e valor, e o valor em R$ abaixo é o que vale.',
}

const BASE_OPTIONS = OFFERED_EXPENSE_BASES.map((value) => ({ value, label: EXPENSE_BASE_LABELS[value] }))
const DISPOSITION_OPTIONS = (
  Object.entries(EXPENSE_DISPOSITION_LABELS) as [keyof typeof EXPENSE_DISPOSITION_LABELS, string][]
).map(([value, label]) => ({ value, label }))

function ExpenseReviewRowView({ row, result, stale, highlighted, onUpdate }: ExpenseReviewRowProps) {
  const uid = useId()
  const { submission } = row
  const { original, revised, provenance } = submission
  const rowId = submission.rowId
  const serverErrors = result?.fieldErrors ?? []
  const state = result ? REVIEW_STATE_LABELS[result.reviewState] : null
  const selected = submission.selected
  const mode = revised.inputMode
  const usesPercent = mode !== 'fixed_amount'
  const usesFixed = mode !== 'percentage_of_base'
  const confirming = submission.disposition === 'confirm_legacy_expense'
  const calculated = calculateExpenseAmount(row)
  const resolved = usesFixed ? revised.fixedAmountCents : calculated
  const informed = original.informedAmountCents
  const divergentLocally = informed !== null && resolved !== null && informed !== resolved
  const serverDivergence = !stale && result?.divergenceCents != null && result.divergenceCents !== 0
  const showDivergenceConfirm = divergentLocally || serverDivergence
  const baseKindValue: LegacyExpenseBaseKind | '' = revised.baseKind ?? ''
  const revisedByUser =
    revised.label.trim() !== original.label.trim() ||
    revised.inputMode !== row.initial.revised.inputMode ||
    revised.percentBasisPoints !== row.initial.revised.percentBasisPoints ||
    revised.fixedAmountCents !== row.initial.revised.fixedAmountCents ||
    revised.baseKind !== row.initial.revised.baseKind

  const edit = (update: (current: ExpenseDraftRow) => ExpenseDraftRow) => onUpdate(rowId, update)
  const setText = (field: ExpenseTextField) => (text: string) => edit((current) => setExpenseText(current, field, text))
  const resolve = (resolution: MigrationRowConflictResolution | null) =>
    edit((current) => setExpenseConflictResolution(current, resolution))

  return (
    <tr role="row"
      id={`review-row-${rowId}`}
      tabIndex={-1}
      className={`${RECORD_ROW} outline-offset-2 ${
        highlighted ? 'ring-2 ring-[var(--hm-attention)]' : ''
      }`}
    >
      <td role="cell" className={RECORD_CELL}>
        <div className="flex min-w-0 items-start gap-3">
          <input
            type="checkbox"
            checked={selected}
            onChange={(event) => edit((current) => setExpenseSelected(current, event.target.checked))}
            aria-label={`Incluir despesa no lote: linha ${provenance.rowNumber} · ${row.label}`}
            className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
          />
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-semibold text-[var(--hm-text)]">{row.label}</p>
            <p className="text-[11px] text-[var(--hm-text-muted)]">
              Despesa · linha {provenance.rowNumber} · aba {provenance.sheetName}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {!selected ? <Badge tone="neutral">Fora do lote</Badge> : null}
              {revisedByUser ? <Badge tone="action">Valores revisados</Badge> : null}
              {state && !stale ? <Badge tone={state.tone}>{state.label}</Badge> : null}
              {state && stale ? <Badge tone="neutral">Conferência desatualizada</Badge> : null}
            </div>
          </div>
        </div>
      </td>
      <td role="cell" className={RECORD_CELL}>
        <div className="flex min-w-0 flex-col gap-3">
          {selected ? (
            <>
              <dl
                aria-label={`Conferência da despesa da linha ${provenance.rowNumber}`}
                className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3"
              >
                <div className="min-w-0">
                  <dt className="text-[11px] text-[var(--hm-text-muted)]">Percentual na planilha</dt>
                  <dd className="text-sm font-semibold tabular-nums text-[var(--hm-text)]">
                    {original.percentBasisPoints === null ? 'Sem dado' : formatPtBrPercent(original.percentBasisPoints)}
                  </dd>
                  <dd className="text-[11px] text-[var(--hm-text-muted)]">
                    original: {original.rawPercentText ? `“${original.rawPercentText}”` : 'vazio'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] text-[var(--hm-text-muted)]">Valor informado na planilha</dt>
                  <dd className="text-sm font-semibold tabular-nums text-[var(--hm-text)]">
                    {informed === null ? 'Sem dado' : formatBrlCents(informed)}
                  </dd>
                  <dd className="text-[11px] text-[var(--hm-text-muted)]">
                    {sourceLabel(original.informedAmountSource)}
                    {original.hasFormula ? ' · fórmula, a conferir' : ''}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] text-[var(--hm-text-muted)]">Valor que será registrado</dt>
                  <dd className="text-sm font-semibold tabular-nums text-[var(--hm-text)]">
                    {resolved === null ? 'Indisponível' : formatBrlCents(resolved)}
                  </dd>
                  <dd className="text-[11px] text-[var(--hm-text-muted)]">
                    {usesPercent && !usesFixed
                      ? `calculado: ${calculated === null ? 'indisponível' : formatBrlCents(calculated)}`
                      : 'um único registro'}
                    {divergentLocally ? ' · diverge do informado' : ''}
                  </dd>
                </div>
              </dl>

              <TextField
                id={`${uid}-label`}
                label="Descrição da despesa"
                value={revised.label}
                onChange={(value) => edit((current) => setExpenseLabel(current, value))}
                original={original.label ? `“${original.label}”` : 'vazio'}
                serverErrors={errorsForField(serverErrors, 'label')}
                stale={stale}
              />

              <fieldset className="flex min-w-0 flex-col gap-2">
                <legend className={FIELD_LABEL}>Como registrar o valor (um único registro)</legend>
                {MODES.map((option) => {
                  const optionId = `${uid}-mode-${option}`
                  return (
                    <div key={option} className="flex min-w-0 items-start gap-2.5">
                      <input
                        id={optionId}
                        type="radio"
                        name={`${uid}-mode`}
                        checked={mode === option}
                        onChange={() => edit((current) => setExpenseMode(current, option))}
                        className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
                      />
                      <div className="min-w-0">
                        <label htmlFor={optionId} className="cursor-pointer text-xs font-semibold text-[var(--hm-text)]">
                          {EXPENSE_MODE_LABELS[option]}
                        </label>
                        <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">{MODE_HINTS[option]}</p>
                      </div>
                    </div>
                  )
                })}
                <FieldMessages
                  id={`${uid}-mode-errors`}
                  serverErrors={errorsForField(serverErrors, 'inputMode')}
                  stale={stale}
                />
              </fieldset>

              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                {usesPercent ? (
                  <TextField
                    id={`${uid}-percent`}
                    label="Percentual"
                    value={row.texts.percent}
                    onChange={setText('percent')}
                    inputMode="decimal"
                    original={original.rawPercentText ? `“${original.rawPercentText}”` : 'vazio'}
                    localMessage={row.textErrors.percent}
                    serverErrors={errorsForField(serverErrors, 'percentBasisPoints')}
                    stale={stale}
                    placeholder="Ex.: 5,5"
                  >
                    {revised.percentBasisPoints === 0 ? (
                      <CheckField
                        id={`${uid}-percent-zero`}
                        checked={revised.zeroConfirmations.percentZeroConfirmed}
                        onChange={(value) =>
                          edit((current) => setExpenseZeroConfirmation(current, 'percentZeroConfirmed', value))
                        }
                        hint="Vale só para este percentual, nesta despesa. Mudar o valor desfaz a confirmação."
                      >
                        Confirmo que o percentual é 0,00% nesta despesa
                      </CheckField>
                    ) : null}
                  </TextField>
                ) : null}

                {usesPercent ? (
                  <div className="flex min-w-0 flex-col gap-2">
                    <SelectField
                      id={`${uid}-base`}
                      label="Base de cálculo (escolha explícita)"
                      value={baseKindValue}
                      onChange={(value) =>
                        edit((current) => setExpenseBaseKind(current, (value || null) as LegacyExpenseBaseKind | null))
                      }
                      options={BASE_OPTIONS}
                      placeholder="Escolha a base"
                      original={
                        original.baseCents === null
                          ? 'sem base na planilha'
                          : `${formatBrlCents(original.baseCents)}`
                      }
                      serverErrors={[
                        ...errorsForField(serverErrors, 'baseKind'),
                        ...errorsForField(serverErrors, 'baseCents'),
                      ]}
                      stale={stale}
                      hint={`Valor-base atual: ${revised.baseCents === null ? 'não definido' : formatBrlCents(revised.baseCents)}. Não há base padrão silenciosa.`}
                    />
                    {revised.baseKind === 'manual_confirmed_base' ? (
                      <TextField
                        id={`${uid}-base-amount`}
                        label="Valor-base digitado"
                        value={row.texts.baseAmount}
                        onChange={setText('baseAmount')}
                        inputMode="decimal"
                        original="não existe na planilha"
                        localMessage={row.textErrors.baseAmount}
                        stale={stale}
                      />
                    ) : null}
                  </div>
                ) : null}

                {usesFixed ? (
                  <TextField
                    id={`${uid}-fixed`}
                    label="Valor em R$"
                    value={row.texts.fixedAmount}
                    onChange={setText('fixedAmount')}
                    inputMode="decimal"
                    original={informed === null ? 'vazio' : formatBrlCents(informed)}
                    localMessage={row.textErrors.fixedAmount}
                    serverErrors={errorsForField(serverErrors, 'fixedAmountCents')}
                    stale={stale}
                    placeholder="Vazio = ausente"
                  >
                    {informed !== null && row.texts.fixedAmount.trim() === '' ? (
                      <button
                        type="button"
                        onClick={() =>
                          edit((current) => setExpenseText(current, 'fixedAmount', formatCentsForInput(informed)))
                        }
                        className={SECONDARY_BUTTON}
                      >
                        Usar o valor informado na planilha
                      </button>
                    ) : null}
                    {revised.fixedAmountCents === 0 ? (
                      <CheckField
                        id={`${uid}-fixed-zero`}
                        checked={revised.zeroConfirmations.fixedAmountZeroConfirmed}
                        onChange={(value) =>
                          edit((current) => setExpenseZeroConfirmation(current, 'fixedAmountZeroConfirmed', value))
                        }
                        hint="Vale só para este valor, nesta despesa. Mudar o valor desfaz a confirmação."
                      >
                        Confirmo que o valor é R$ 0,00 nesta despesa
                      </CheckField>
                    ) : null}
                  </TextField>
                ) : null}

                <TextField
                  id={`${uid}-competence`}
                  label="Competência (mês e ano)"
                  type="month"
                  value={row.texts.competence}
                  onChange={setText('competence')}
                  original={formatCompetencePeriod(row.initial.revised.competence)}
                  localMessage={row.textErrors.competence}
                  serverErrors={errorsForField(serverErrors, 'competence')}
                  stale={stale}
                />
              </div>

              <p className="hm-surface rounded-lg p-2.5 text-[11px] leading-snug text-[var(--hm-text-secondary)]">
                <strong>Escopo:</strong> registro único no histórico legado do período, sem pagamento nem saída de caixa.
                A despesa geral reduz o resultado do mês no consolidado e preserva o lucro das peças.
              </p>

              {showDivergenceConfirm ? (
                <CheckField
                  id={`${uid}-divergence`}
                  checked={revised.divergenceConfirmed}
                  onChange={(value) => edit((current) => setExpenseFlag(current, 'divergenceConfirmed', value))}
                  hint="O valor que será registrado difere do informado ou em cache na planilha."
                >
                  Confirmo a divergência de valor desta despesa
                </CheckField>
              ) : null}

              <div className="flex flex-col gap-1">
                <CheckField
                  id={`${uid}-accepted`}
                  checked={revised.acceptedByUser}
                  onChange={(value) => edit((current) => setExpenseFlag(current, 'acceptedByUser', value))}
                  hint="O aceite vale para os valores mostrados acima e cai se você alterá-los."
                >
                  Conferi esta despesa e aceito os valores mostrados
                </CheckField>
                <FieldMessages
                  id={`${uid}-acceptance-errors`}
                  serverErrors={errorsForField(serverErrors, 'acceptance')}
                  stale={stale}
                />
              </div>

              <SelectField
                id={`${uid}-disposition`}
                label="O que fazer com esta despesa"
                value={submission.disposition}
                onChange={(value) =>
                  edit((current) => setExpenseDisposition(current, value as keyof typeof EXPENSE_DISPOSITION_LABELS))
                }
                options={DISPOSITION_OPTIONS}
                serverErrors={[...errorsForField(serverErrors, 'disposition'), ...errorsForField(serverErrors, 'scope')]}
                stale={stale}
              />

              {result?.conflict ? (
                <ConflictPanel
                  idBase={`${uid}-expense`}
                  conflict={result.conflict}
                  rowKind="expense"
                  resolution={submission.conflictResolution}
                  requiresDecision={confirming}
                  serverErrors={errorsForField(serverErrors, 'conflictResolution')}
                  stale={stale}
                  onResolve={resolve}
                />
              ) : null}

              <IssueList issues={original.originalIssues} label={`Pendências originais da despesa da linha ${provenance.rowNumber}`} />
            </>
          ) : null}

          <p className="break-words text-[11px] text-[var(--hm-text-muted)]">
            Fonte: {provenance.fileName} · aba “{provenance.sheetName}” · linha {provenance.rowNumber} · SHA-256{' '}
            <span className="font-mono">{shortHash(provenance.contentSha256)}</span> · mapeamento {provenance.mappingVersion}
          </p>

          {revisedByUser || Object.keys(row.textErrors).length > 0 ? (
            <div>
              <button type="button" onClick={() => edit(restoreExpenseOriginal)} className={SECONDARY_BUTTON}>
                Restaurar valores originais da despesa da linha {provenance.rowNumber}
              </button>
            </div>
          ) : null}
        </div>
      </td>
    </tr>
  )
}

export const ExpenseReviewRow = memo(ExpenseReviewRowView)
