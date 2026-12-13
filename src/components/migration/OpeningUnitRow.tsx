import { RECORD_CELL, RECORD_ROW } from './migrationUi'
import { memo, useId, type ReactNode } from 'react'
import type { OpeningStockDisposition, OpeningUnitEvaluation } from '../../migration'
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'
import {
  CONDITION_OPTIONS,
  COVERAGE_LABELS,
  DISPOSITION_LABELS,
  STATUS_OPTIONS,
  SUGGESTION_BASIS_LABELS,
  UNIT_STATE_LABELS,
  domId,
  formatCount,
  shortId,
} from './openingLabels'
import { unitTextErrors, type CostMode, type EntryMode, type OpeningUnitDraft } from './openingModel'
import { Fieldset, OpeningMessages, RadioOption } from './openingUi'
import { Badge, CheckField } from './reviewUi'

interface OpeningUnitRowProps {
  readonly unit: OpeningUnitDraft
  readonly evaluation: OpeningUnitEvaluation | null
  /** A conferência exibida não vale mais para o conteúdo atual (ou não existe). */
  readonly stale: boolean
  readonly onPatch: (unitKey: string, update: (unit: OpeningUnitDraft) => OpeningUnitDraft) => void
}

function Field({
  id,
  label,
  children,
  hint,
}: {
  readonly id: string
  readonly label: string
  readonly children: ReactNode
  readonly hint?: ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      {children}
      {hint ? <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">{hint}</p> : null}
    </div>
  )
}

function OpeningUnitRowView({ unit, evaluation, stale, onPatch }: OpeningUnitRowProps) {
  const uid = useId()
  const base = domId(uid, unit.unitKey)
  const errors = unitTextErrors(unit)
  const patch = (update: (current: OpeningUnitDraft) => OpeningUnitDraft) => onPatch(unit.unitKey, update)
  const editable = unit.selected && (unit.disposition === 'create_physical_unit' || unit.disposition === 'link_existing_unit')
  const suggestions = evaluation?.suggestions ?? []
  const coverage = evaluation?.suggestionCoverage ?? null
  const coverageIncomplete = coverage !== null && coverage !== 'complete'
  const state = evaluation ? UNIT_STATE_LABELS[evaluation.state] : null
  const allSuggested = suggestions.map((s) => s.existingItemId)
  const acknowledged =
    suggestions.length > 0 &&
    unit.acknowledgedSuggestionItemIds.length === allSuggested.length &&
    allSuggested.every((id) => unit.acknowledgedSuggestionItemIds.includes(id))
  const quantityLabel = unit.declaredRowQuantity === null ? 'quantidade ausente' : `de ${unit.declaredRowQuantity}`
  const heading = `${unit.title || unit.original.rawProductName || 'Sem nome'} · unidade ${unit.unitOrdinal} ${quantityLabel}`

  const dispositionOptions: readonly OpeningStockDisposition[] = [
    'create_physical_unit',
    'link_existing_unit',
    'keep_in_review',
    'ignore',
  ]

  return (
    <tr role="row"
      id={`opening-unit-${domId('', unit.unitKey)}`}
      tabIndex={-1}
      className={`${RECORD_ROW} outline-offset-2 ${
        unit.selected ? '' : 'opacity-80'
      }`}
    >
      <td role="cell" className={RECORD_CELL}>
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <CheckField
            id={`${base}-selected`}
            checked={unit.selected}
            onChange={(checked) => patch((current) => ({ ...current, selected: checked }))}
            hint={`${unit.sheetLabel} · linha ${unit.prepared.rowNumber}`}
          >
            <span className="break-words">Incluir na abertura: {heading}</span>
          </CheckField>
          {state && !stale ? (
            <Badge tone={state.tone}>{state.label}</Badge>
          ) : (
            <Badge tone="neutral">{evaluation ? 'Conferência anterior' : 'Ainda não conferida'}</Badge>
          )}
        </div>
      </td>
      <td role="cell" className={RECORD_CELL}>
        <div className="flex min-w-0 flex-col gap-3">
          <p className="break-words text-[11px] text-[var(--hm-text-muted)]">
            <span className="font-semibold">Original da planilha:</span> produto “{unit.original.rawProductName ?? 'ausente'}”,
            quantidade “{unit.original.rawQuantity ?? 'ausente'}”, custo “{unit.original.rawUnitCost ?? 'ausente'}”, entrada “
            {unit.original.rawEntryDate ?? 'ausente'}”.
          </p>

          {unit.selected ? (
            <Field id={`${base}-disposition`} label="O que fazer com esta unidade">
              <select
                id={`${base}-disposition`}
                value={unit.disposition}
                onChange={(event) => {
                  const disposition = event.target.value as OpeningStockDisposition
                  patch((current) => ({ ...current, disposition }))
                }}
                className={FIELD}
              >
                {dispositionOptions.map((option) => (
                  <option
                    key={option}
                    value={option}
                    disabled={
                      (option === 'create_physical_unit' && coverageIncomplete && unit.disposition !== option) ||
                      (option === 'link_existing_unit' && suggestions.length === 0 && unit.disposition !== option)
                    }
                  >
                    {DISPOSITION_LABELS[option]}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <p className="text-[11px] text-[var(--hm-text-muted)]">
              Fora da abertura: esta unidade não entra no estoque novo nem no vínculo.
            </p>
          )}

          {unit.selected && (suggestions.length > 0 || coverageIncomplete) ? (
            <section
              aria-label={`Unidades já registradas parecidas com ${heading}`}
              className="flex min-w-0 flex-col gap-2 rounded-lg bg-[var(--hm-surface-subtle)] p-3"
            >
              <p className="text-xs font-semibold text-[var(--hm-text)]">
                Já registradas e parecidas:{' '}
                {evaluation ? formatCount(evaluation.suggestionTotalCount, evaluation.suggestionCountKind) : suggestions.length}
                {evaluation &&
                (evaluation.suggestionCountKind === 'lower_bound' || evaluation.suggestionTotalCount > suggestions.length)
                  ? ` (mostrando ${suggestions.length})`
                  : ''}
                {coverage ? ` · ${COVERAGE_LABELS[coverage]}` : ''}
              </p>
              {coverageIncomplete ? (
                <p className="text-[11px] leading-snug text-[var(--hm-attention)]">
                  A busca não cobriu tudo. Criar como estoque novo fica indisponível: vincule a uma unidade conhecida ou
                  mantenha em revisão.
                </p>
              ) : null}
              {suggestions.length > 0 ? (
                <ul aria-label="Unidades parecidas" className="flex min-w-0 flex-col gap-1 text-[11px] text-[var(--hm-text-secondary)]">
                  {suggestions.map((suggestion) => (
                    <li key={suggestion.existingItemId} className="break-words">
                      Unidade <span className="font-mono">{shortId(suggestion.existingItemId)}</span> ·{' '}
                      {SUGGESTION_BASIS_LABELS[suggestion.basis]}
                    </li>
                  ))}
                </ul>
              ) : null}
              {suggestions.length > 0 ? (
                <CheckField
                  id={`${base}-ack`}
                  checked={acknowledged}
                  onChange={(checked) =>
                    patch((current) => ({ ...current, acknowledgedSuggestionItemIds: checked ? allSuggested : [] }))
                  }
                  hint="Sugerir nunca vincula. A ciência vale só para estas candidatas."
                >
                  Conferi as {suggestions.length} unidade(s) parecida(s)
                </CheckField>
              ) : null}
              {unit.disposition === 'link_existing_unit' ? (
                <Field
                  id={`${base}-link`}
                  label="Vincular a qual unidade já registrada"
                  hint="O vínculo só registra a origem da abertura. Não aplica custo, situação nem data da planilha."
                >
                  <select
                    id={`${base}-link`}
                    value={unit.linkTargetItemId}
                    aria-invalid={errors.link ? true : undefined}
                    onChange={(event) => patch((current) => ({ ...current, linkTargetItemId: event.target.value }))}
                    className={FIELD}
                  >
                    <option value="">Escolha a unidade</option>
                    {suggestions.map((suggestion) => (
                      <option key={suggestion.existingItemId} value={suggestion.existingItemId}>
                        {shortId(suggestion.existingItemId)} · {SUGGESTION_BASIS_LABELS[suggestion.basis]}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
            </section>
          ) : null}
          {unit.selected && unit.disposition === 'link_existing_unit' && suggestions.length === 0 ? (
            <OpeningMessages errors={[]} stale={false} localMessage={errors.link ?? 'Confira primeiro para ver as unidades parecidas.'} />
          ) : null}

          {editable ? (
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <Field id={`${base}-title`} label="Identificação da unidade">
                <input
                  id={`${base}-title`}
                  value={unit.title}
                  autoComplete="off"
                  onChange={(event) => patch((current) => ({ ...current, title: event.target.value }))}
                  className={FIELD}
                />
              </Field>
              <Field id={`${base}-category`} label="Categoria">
                <input
                  id={`${base}-category`}
                  value={unit.category}
                  autoComplete="off"
                  onChange={(event) => patch((current) => ({ ...current, category: event.target.value }))}
                  className={FIELD}
                />
              </Field>
              <Field
                id={`${base}-condition`}
                label="Condição"
                hint={unit.original.rawCondition ? `Original da planilha: “${unit.original.rawCondition}”.` : undefined}
              >
                <select
                  id={`${base}-condition`}
                  value={unit.condition}
                  onChange={(event) =>
                    patch((current) => ({ ...current, condition: event.target.value as OpeningUnitDraft['condition'] }))
                  }
                  className={FIELD}
                >
                  {CONDITION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                id={`${base}-status`}
                label="Situação"
                hint={unit.original.rawStatus ? `Original da planilha: “${unit.original.rawStatus}”.` : 'A planilha não trouxe situação.'}
              >
                <select
                  id={`${base}-status`}
                  value={unit.status ?? ''}
                  aria-invalid={errors.status ? true : undefined}
                  aria-describedby={errors.status ? `${base}-status-error` : undefined}
                  onChange={(event) =>
                    patch((current) => ({ ...current, status: (event.target.value || null) as OpeningUnitDraft['status'] }))
                  }
                  className={FIELD}
                >
                  <option value="">Escolha a situação</option>
                  {STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <OpeningMessages id={`${base}-status-error`} errors={[]} stale={false} localMessage={errors.status} />
              </Field>
              <Field id={`${base}-serial`} label="Número de série (só se informado)" hint="Nunca inventado para quantidade maior que 1.">
                <input
                  id={`${base}-serial`}
                  value={unit.serialNumber}
                  autoComplete="off"
                  onChange={(event) => patch((current) => ({ ...current, serialNumber: event.target.value }))}
                  className={FIELD}
                />
              </Field>
              <Field id={`${base}-listed`} label="Preço anunciado (opcional)">
                <input
                  id={`${base}-listed`}
                  value={unit.listedPriceText}
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errors.listedPrice ? true : undefined}
                  aria-describedby={errors.listedPrice ? `${base}-listed-error` : undefined}
                  onChange={(event) => patch((current) => ({ ...current, listedPriceText: event.target.value }))}
                  className={FIELD}
                />
                <OpeningMessages id={`${base}-listed-error`} errors={[]} stale={false} localMessage={errors.listedPrice} />
              </Field>

              <Fieldset legend="Custo unitário" className="sm:col-span-1">
                <RadioOption
                  name={`${base}-cost`}
                  id={`${base}-cost-declared`}
                  value="declared"
                  checked={unit.costMode === 'declared'}
                  onChange={(value) => patch((current) => ({ ...current, costMode: value as CostMode }))}
                >
                  Custo conhecido
                </RadioOption>
                {unit.costMode === 'declared' ? (
                  <div className="flex min-w-0 flex-col gap-1 pl-7">
                    <label htmlFor={`${base}-cost-text`} className={FIELD_LABEL}>
                      Valor do custo
                    </label>
                    <input
                      id={`${base}-cost-text`}
                      value={unit.costText}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="1.200,00"
                      aria-invalid={errors.cost ? true : undefined}
                      aria-describedby={`${base}-cost-error`}
                      onChange={(event) => patch((current) => ({ ...current, costText: event.target.value }))}
                      className={FIELD}
                    />
                  </div>
                ) : null}
                <RadioOption
                  name={`${base}-cost`}
                  id={`${base}-cost-zero`}
                  value="zero"
                  checked={unit.costMode === 'zero'}
                  onChange={(value) => patch((current) => ({ ...current, costMode: value as CostMode }))}
                >
                  Custo zero
                </RadioOption>
                {unit.costMode === 'zero' ? (
                  <div className="pl-7">
                    <CheckField
                      id={`${base}-cost-zero-confirmed`}
                      checked={unit.costZeroConfirmed}
                      onChange={(checked) => patch((current) => ({ ...current, costZeroConfirmed: checked }))}
                    >
                      Confirmo que o custo desta unidade é zero
                    </CheckField>
                  </div>
                ) : null}
                <RadioOption
                  name={`${base}-cost`}
                  id={`${base}-cost-unknown`}
                  value="unknown"
                  checked={unit.costMode === 'unknown'}
                  onChange={(value) => patch((current) => ({ ...current, costMode: value as CostMode }))}
                >
                  Custo desconhecido
                </RadioOption>
                <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
                  Desconhecido não é zero e não entra na soma. Fica como pendência visível.
                </p>
                <OpeningMessages id={`${base}-cost-error`} errors={[]} stale={false} localMessage={errors.cost} />
              </Fieldset>

              <Fieldset legend="Data de entrada">
                <RadioOption
                  name={`${base}-entry`}
                  id={`${base}-entry-exact`}
                  value="exact"
                  checked={unit.entryMode === 'exact'}
                  onChange={(value) => patch((current) => ({ ...current, entryMode: value as EntryMode }))}
                >
                  Data exata
                </RadioOption>
                {unit.entryMode === 'exact' ? (
                  <div className="flex min-w-0 flex-col gap-1 pl-7">
                    <label htmlFor={`${base}-entry-date`} className={FIELD_LABEL}>
                      Dia da entrada
                    </label>
                    <input
                      id={`${base}-entry-date`}
                      type="date"
                      value={unit.entryDateText}
                      aria-invalid={errors.entry ? true : undefined}
                      aria-describedby={`${base}-entry-error`}
                      onChange={(event) => patch((current) => ({ ...current, entryDateText: event.target.value }))}
                      className={FIELD}
                    />
                  </div>
                ) : null}
                <RadioOption
                  name={`${base}-entry`}
                  id={`${base}-entry-month`}
                  value="month"
                  checked={unit.entryMode === 'month'}
                  onChange={(value) => patch((current) => ({ ...current, entryMode: value as EntryMode }))}
                >
                  Só o mês
                </RadioOption>
                {unit.entryMode === 'month' ? (
                  <div className="flex min-w-0 flex-col gap-1 pl-7">
                    <label htmlFor={`${base}-entry-month-value`} className={FIELD_LABEL}>
                      Mês da entrada
                    </label>
                    <input
                      id={`${base}-entry-month-value`}
                      type="month"
                      value={unit.entryMonthText}
                      aria-invalid={errors.entry ? true : undefined}
                      aria-describedby={`${base}-entry-error`}
                      onChange={(event) => patch((current) => ({ ...current, entryMonthText: event.target.value }))}
                      className={FIELD}
                    />
                  </div>
                ) : null}
                <RadioOption
                  name={`${base}-entry`}
                  id={`${base}-entry-unknown`}
                  value="unknown"
                  checked={unit.entryMode === 'unknown'}
                  onChange={(value) => patch((current) => ({ ...current, entryMode: value as EntryMode }))}
                >
                  Não sei a data
                </RadioOption>
                <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
                  Só o mês ou data desconhecida fica fora de idade e giro. Nenhum dia é deduzido.
                </p>
                <OpeningMessages id={`${base}-entry-error`} errors={[]} stale={false} localMessage={errors.entry} />
              </Fieldset>
            </div>
          ) : null}

          {evaluation && evaluation.errors.length > 0 ? (
            <OpeningMessages id={`${base}-server-errors`} errors={evaluation.errors} stale={stale} />
          ) : null}
        </div>
      </td>
    </tr>
  )
}

export const OpeningUnitRow = memo(OpeningUnitRowView)
