/**
 * SIM-01: simulador de crescimento da tela de Análises. Compara até 3 cenários (MEI ou
 * Microempresa no Simples) em estimativa gerencial. Não consulta nem grava no servidor: os
 * cenários ficam no `localStorage` do navegador.
 */
import { useEffect, useId, useMemo, useState } from 'react'
import { formatBrlCents } from '../../../domain/acquisitions'
import { SECONDARY_BUTTON, FIELD, FIELD_LABEL } from '../../finance/financeStyles'
import { simulateScenario, type MonthFigures, type ScenarioResult } from './growthSimulator'
import type { RecentMonthsSummary } from './recentMonths'
import {
  MAX_SCENARIOS,
  browserStorage,
  createBlankScenario,
  createExampleState,
  loadSimulatorState,
  parseLimitField,
  parseScenarioDraft,
  saveSimulatorState,
  type DraftErrors,
  type DraftField,
  type ScenarioDraft,
  type SimulatorState,
} from './simulatorDraft'

export interface GrowthSimulatorPanelProps {
  /** Média dos últimos meses já carregada na tela de Análises; sem ela o botão não aparece. */
  readonly recentSummary?: RecentMonthsSummary | null
  /** Armazenamento dos cenários. Padrão: `localStorage` do navegador. */
  readonly storage?: Storage | null
}

const DISCLAIMER = 'Estimativa gerencial. Impostos e enquadramento reais dependem do contador.'
const RESERVE_NOTE = 'A reserva separa dinheiro do caixa; não é gasto.'

function centsToFieldText(cents: bigint): string {
  return formatBrlCents(cents).replace(/^R\$\u00A0/, '')
}

function basisPointsToFieldText(bp: number): string {
  const negative = bp < 0
  const abs = Math.abs(bp)
  const whole = Math.trunc(abs / 100)
  const frac = String(abs % 100).padStart(2, '0').replace(/0$/, '')
  return `${negative ? '-' : ''}${whole}${frac ? `,${frac}` : ''}`
}

function describeRecent(summary: RecentMonthsSummary): string {
  const months = summary.monthCount === 1 ? 'do último mês completo' : `dos últimos ${summary.monthCount} meses completos`
  return `Preenche faturamento e margem com a média ${months}.`
}

function Field({
  label,
  hint,
  error,
  value,
  onChange,
  id,
}: {
  readonly label: string
  readonly hint?: string
  readonly error?: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly id: string
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className={FIELD}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-erro` : hint ? `${id}-dica` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <p id={`${id}-erro`} className="text-xs break-words text-[var(--hm-attention)]">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-dica`} className="text-xs break-words text-[var(--hm-text-secondary)]">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

function FigureRow({
  label,
  month1,
  year,
  strong = false,
  negativeAlert = false,
}: {
  readonly label: string
  readonly month1: bigint
  readonly year: bigint
  readonly strong?: boolean
  readonly negativeAlert?: boolean
}) {
  const valueClass = (cents: bigint) =>
    `min-w-0 text-sm break-words tabular-nums ${strong ? 'font-semibold' : ''} ${
      negativeAlert && cents < 0n ? 'text-[var(--hm-attention)]' : 'text-[var(--hm-text)]'
    }`
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-t border-[var(--hm-border)] pt-2 first:border-t-0 first:pt-0">
      <dt className={`text-xs ${strong ? 'font-semibold text-[var(--hm-text)]' : 'text-[var(--hm-text-secondary)]'}`}>
        {label}
      </dt>
      <dd className="grid min-w-0 grid-cols-2 gap-2">
        <span className={valueClass(month1)}>{formatBrlCents(month1)}</span>
        <span className={valueClass(year)}>{formatBrlCents(year)}</span>
      </dd>
    </div>
  )
}

function ScenarioResultView({
  scenarioName,
  result,
  taxLabel,
  showFee,
}: {
  readonly scenarioName: string
  readonly result: ScenarioResult
  readonly taxLabel: string
  readonly showFee: boolean
}) {
  const { month1, year, meiLimit } = result
  const pick = (select: (figures: MonthFigures) => bigint) => ({ month1: select(month1), year: select(year) })
  return (
    <div className="flex min-w-0 flex-col gap-3" role="group" aria-label={`Resultado de ${scenarioName}`}>
      <div className="grid min-w-0 grid-cols-2 gap-2 text-xs font-semibold text-[var(--hm-text-secondary)]">
        <span>Mês 1</span>
        <span>12 meses</span>
      </div>
      <dl className="flex min-w-0 flex-col gap-2">
        <FigureRow label="Faturamento" {...pick((m) => m.revenueCents)} />
        <FigureRow label="Lucro bruto" {...pick((m) => m.grossProfitCents)} negativeAlert />
        <FigureRow label={taxLabel} {...pick((m) => m.taxCents)} />
        {showFee ? <FigureRow label="Honorários do contador" {...pick((m) => m.accountantFeeCents)} /> : null}
        <FigureRow label="Despesas fixas" {...pick((m) => m.fixedExpensesCents)} />
        <FigureRow label="Resultado antes da retirada" {...pick((m) => m.resultBeforeWithdrawalCents)} strong negativeAlert />
        <FigureRow label="Retirada pessoal" {...pick((m) => m.withdrawalCents)} />
        <FigureRow label="Disponível para reinvestir" {...pick((m) => m.availableToReinvestCents)} strong negativeAlert />
      </dl>
      <div className="hm-surface-subtle flex min-w-0 flex-col gap-1.5 rounded-xl p-3">
        <p className="text-xs font-semibold text-[var(--hm-text)]">Reserva de imposto (à parte)</p>
        <div className="grid min-w-0 grid-cols-2 gap-2 text-sm tabular-nums text-[var(--hm-text)]">
          <span className="min-w-0 break-words">{formatBrlCents(month1.taxReserveCents)}</span>
          <span className="min-w-0 break-words">{formatBrlCents(year.taxReserveCents)}</span>
        </div>
        <p className="text-xs text-[var(--hm-text-secondary)]">{RESERVE_NOTE}</p>
      </div>
      {meiLimit ? (
        <div className="hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3">
          <p className="text-xs font-semibold text-[var(--hm-text)]">Faturamento em 12 meses contra o limite</p>
          <p className="text-sm break-words tabular-nums text-[var(--hm-text)]">
            {formatBrlCents(meiLimit.revenue12Cents)} de {formatBrlCents(meiLimit.limitCents)} (
            {basisPointsToFieldText(meiLimit.usedBp)}%)
          </p>
          {meiLimit.exceeded ? (
            <p role="alert" className="text-sm font-semibold break-words text-[var(--hm-attention)]">
              Neste cenário o faturamento passa do limite do MEI.
            </p>
          ) : (
            <p className="text-xs text-[var(--hm-text-secondary)]">
              Ainda cabem {formatBrlCents(meiLimit.remainingCents)} até o limite.
            </p>
          )}
        </div>
      ) : null}
    </div>
  )
}

function ScenarioCard({
  draft,
  index,
  limitCents,
  canRemove,
  recentNote,
  onChange,
  onRemove,
  onUseRecent,
}: {
  readonly draft: ScenarioDraft
  readonly index: number
  readonly limitCents: bigint | null
  readonly canRemove: boolean
  /** Texto sobre a média oferecida; sem ele o botão não aparece. */
  readonly recentNote: string | null
  readonly onChange: (patch: Partial<ScenarioDraft>) => void
  readonly onRemove: () => void
  readonly onUseRecent: () => void
}) {
  const uid = useId()
  const parsed = useMemo(() => parseScenarioDraft(draft), [draft])
  const result = useMemo(
    () => (parsed.ok ? simulateScenario(parsed.inputs, limitCents) : null),
    [parsed, limitCents],
  )
  const errors: DraftErrors = parsed.ok ? {} : parsed.errors
  const fieldId = (name: string) => `${uid}-${name}`
  const text = (field: DraftField, label: string, hint?: string) => (
    <Field
      id={fieldId(field)}
      label={label}
      hint={hint}
      error={errors[field]}
      value={draft[field]}
      onChange={(value) => onChange({ [field]: value })}
    />
  )
  const mei = draft.regime === 'mei'
  const title = draft.name.trim() === '' ? `Cenário ${index + 1}` : draft.name

  return (
    <section
      aria-label={`Cenário ${index + 1}: ${title}`}
      className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4"
    >
      <div className="flex min-w-0 items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor={fieldId('name')} className={FIELD_LABEL}>
            Nome do cenário
          </label>
          <input
            id={fieldId('name')}
            type="text"
            maxLength={40}
            className={FIELD}
            value={draft.name}
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </div>
        {canRemove ? (
          <button type="button" className={SECONDARY_BUTTON} onClick={onRemove} aria-label={`Remover ${title}`}>
            Remover
          </button>
        ) : null}
      </div>

      {recentNote ? (
        <div className="flex min-w-0 flex-col gap-1">
          <button type="button" className={SECONDARY_BUTTON} onClick={onUseRecent}>
            Usar meus últimos 3 meses
          </button>
          <p className="text-xs break-words text-[var(--hm-text-secondary)]">{recentNote}</p>
        </div>
      ) : null}

      <div className="grid min-w-0 grid-cols-2 gap-3">
        {text('revenue', 'Faturamento mensal (R$)')}
        {text('growth', 'Crescimento por mês (%)', 'Opcional. Sem crescimento: 0.')}
        {text('margin', 'Margem bruta (%)', 'Sobre o faturamento.')}
        {text('fixedExpenses', 'Despesas fixas por mês (R$)')}
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={fieldId('regime')} className={FIELD_LABEL}>
          Regime
        </label>
        <select
          id={fieldId('regime')}
          className={FIELD}
          value={draft.regime}
          onChange={(event) => onChange({ regime: event.target.value === 'simples' ? 'simples' : 'mei' })}
        >
          <option value="mei">MEI</option>
          <option value="simples">Microempresa (Simples)</option>
        </select>
      </div>

      {mei ? (
        <div className="grid min-w-0 grid-cols-1 gap-3">{text('das', 'DAS por mês (R$)')}</div>
      ) : (
        <div className="grid min-w-0 grid-cols-2 gap-3">
          {text('simplesRate', 'Alíquota efetiva estimada (%)', 'Sobre o faturamento.')}
          {text('accountantFee', 'Honorários do contador por mês (R$)')}
        </div>
      )}

      <div className="grid min-w-0 grid-cols-2 gap-3">
        {text('taxReserve', 'Reserva de imposto (%)', 'Só informativa.')}
        {text('withdrawal', 'Retirada pessoal por mês (R$)')}
      </div>

      {result ? (
        <ScenarioResultView
          scenarioName={title}
          result={result}
          taxLabel={mei ? 'DAS' : 'Impostos estimados'}
          showFee={!mei}
        />
      ) : (
        <p role="status" className="text-sm text-[var(--hm-attention)]">
          Corrija os campos destacados para ver o resultado.
        </p>
      )}
      {mei && result && !result.meiLimit ? (
        <p className="text-xs text-[var(--hm-text-secondary)]">Informe o limite anual para comparar com o faturamento.</p>
      ) : null}
    </section>
  )
}

export function GrowthSimulatorPanel({ recentSummary = null, storage }: GrowthSimulatorPanelProps) {
  const effectiveStorage = storage === undefined ? browserStorage() : storage
  const [state, setState] = useState<SimulatorState>(() => loadSimulatorState(effectiveStorage))
  const limitId = useId()
  const exampleNoteId = useId()

  useEffect(() => {
    saveSimulatorState(effectiveStorage, state)
  }, [effectiveStorage, state])

  const limit = parseLimitField(state.limit)
  const limitCents = limit.ok ? limit.value : null

  function updateScenario(id: string, patch: Partial<ScenarioDraft>) {
    setState((previous) => ({
      ...previous,
      scenarios: previous.scenarios.map((scenario) => (scenario.id === id ? { ...scenario, ...patch } : scenario)),
    }))
  }

  function useRecent() {
    if (!recentSummary) return
    const firstId = state.scenarios[0]?.id
    if (!firstId) return
    updateScenario(firstId, {
      revenue: centsToFieldText(recentSummary.averageRevenueCents),
      margin: basisPointsToFieldText(recentSummary.marginBp),
    })
  }

  return (
    <section aria-labelledby="simulador-titulo" className="mx-auto flex w-full min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-col gap-1">
        <h2 id="simulador-titulo" className="text-xl leading-tight font-semibold text-[var(--hm-text)]">
          Simulador de crescimento
        </h2>
        <p className="text-sm text-[var(--hm-text-secondary)]">
          Compare até {MAX_SCENARIOS} cenários e veja o efeito de passar de MEI para microempresa.
        </p>
        <p id={exampleNoteId} className="text-xs font-semibold text-[var(--hm-text-secondary)]">
          Valores de exemplo: troque pelos seus números.
        </p>
      </header>

      <div className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4">
        <div className="max-w-sm">
          <Field
            id={limitId}
            label="Limite anual do MEI usado na simulação"
            hint="Valor de exemplo. Confira o limite vigente com o contador."
            error={limit.ok ? undefined : limit.error}
            value={state.limit}
            onChange={(value) => setState((previous) => ({ ...previous, limit: value }))}
          />
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={state.scenarios.length >= MAX_SCENARIOS}
            onClick={() =>
              setState((previous) =>
                previous.scenarios.length >= MAX_SCENARIOS
                  ? previous
                  : { ...previous, scenarios: [...previous.scenarios, createBlankScenario(previous.scenarios)] },
              )
            }
          >
            Adicionar cenário
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setState(createExampleState())}>
            Restaurar exemplo
          </button>
        </div>
        {state.scenarios.length >= MAX_SCENARIOS ? (
          <p className="text-xs text-[var(--hm-text-secondary)]">Limite de {MAX_SCENARIOS} cenários.</p>
        ) : null}
      </div>

      <div
        className={`grid min-w-0 grid-cols-1 items-start gap-4 ${
          state.scenarios.length === 2 ? 'lg:grid-cols-2' : state.scenarios.length >= 3 ? 'lg:grid-cols-2 2xl:grid-cols-3' : ''
        }`}
      >
        {state.scenarios.map((scenario, index) => (
          <ScenarioCard
            key={scenario.id}
            draft={scenario}
            index={index}
            limitCents={limitCents}
            canRemove={state.scenarios.length > 1}
            recentNote={index === 0 && recentSummary ? describeRecent(recentSummary) : null}
            onChange={(patch) => updateScenario(scenario.id, patch)}
            onRemove={() =>
              setState((previous) => ({
                ...previous,
                scenarios: previous.scenarios.filter((item) => item.id !== scenario.id),
              }))
            }
            onUseRecent={useRecent}
          />
        ))}
      </div>

      <p className="hm-surface-subtle rounded-xl p-3 text-xs break-words text-[var(--hm-text-secondary)]">{DISCLAIMER}</p>
    </section>
  )
}
