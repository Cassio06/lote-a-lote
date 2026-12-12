import { useId } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  OPENING_BALANCE_NATURES,
  type OpeningBalanceEffectSummary,
  type OpeningBalanceNature,
  type OpeningFieldValidationError,
} from '../../migration'
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'
import { BALANCE_NATURE_HINTS, BALANCE_NATURE_LABELS } from './openingLabels'
import { balanceTextError, type BalanceMode, type OpeningBalanceDraft } from './openingModel'
import { Fieldset, OpeningMessages, RadioOption } from './openingUi'
import { Badge, CheckField } from './reviewUi'

interface OpeningBalancesPanelProps {
  readonly balances: Readonly<Record<OpeningBalanceNature, OpeningBalanceDraft>>
  readonly summaries: readonly OpeningBalanceEffectSummary[]
  readonly errors: readonly OpeningFieldValidationError[]
  readonly stale: boolean
  readonly onPatch: (nature: OpeningBalanceNature, patch: Partial<OpeningBalanceDraft>) => void
}

const STATE_BADGE: Readonly<Record<OpeningBalanceEffectSummary['state'], { label: string; tone: 'gain' | 'attention' | 'neutral' }>> = {
  declared: { label: 'Valor informado', tone: 'gain' },
  confirmed_zero: { label: 'Zero confirmado', tone: 'gain' },
  unknown: { label: 'Desconhecido: bloqueia', tone: 'attention' },
  missing: { label: 'Não informado: bloqueia', tone: 'attention' },
}

/**
 * Três naturezas independentes. "Não informado" (nada escolhido), "Não sei o valor" e
 * "Zero confirmado" são estados diferentes; nenhum deles vira zero sozinho.
 */
export function OpeningBalancesPanel({ balances, summaries, errors, stale, onPatch }: OpeningBalancesPanelProps) {
  const uid = useId()
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-3">
      {OPENING_BALANCE_NATURES.map((nature) => {
        const balance = balances[nature]
        const base = `${uid}-${nature}`
        const localError = balanceTextError(balance)
        const summary = summaries.find((item) => item.nature === nature)
        const natureErrors = errors.filter((error) => error.subjectKind === 'balance' && error.subjectId === nature)
        const badge = !stale && summary ? STATE_BADGE[summary.state] : null
        const setMode = (mode: BalanceMode) => onPatch(nature, { mode })
        return (
          <Fieldset key={nature} legend={BALANCE_NATURE_LABELS[nature]}>
            <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">{BALANCE_NATURE_HINTS[nature]}</p>
            <RadioOption name={`${base}-mode`} id={`${base}-unset`} value="unset" checked={balance.mode === 'unset'} onChange={() => setMode('unset')}>
              Ainda não informado
            </RadioOption>
            <RadioOption name={`${base}-mode`} id={`${base}-declared`} value="declared" checked={balance.mode === 'declared'} onChange={() => setMode('declared')}>
              Informar valor
            </RadioOption>
            {balance.mode === 'declared' ? (
              <div className="flex min-w-0 flex-col gap-1 pl-7">
                <label htmlFor={`${base}-amount`} className={FIELD_LABEL}>
                  Valor de {BALANCE_NATURE_LABELS[nature].toLowerCase()}
                </label>
                <input
                  id={`${base}-amount`}
                  value={balance.amountText}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="2.500,00"
                  aria-invalid={localError ? true : undefined}
                  aria-describedby={`${base}-error`}
                  onChange={(event) => onPatch(nature, { amountText: event.target.value })}
                  className={FIELD}
                />
              </div>
            ) : null}
            <RadioOption name={`${base}-mode`} id={`${base}-zero`} value="zero" checked={balance.mode === 'zero'} onChange={() => setMode('zero')}>
              Zero confirmado
            </RadioOption>
            <RadioOption name={`${base}-mode`} id={`${base}-unknown`} value="unknown" checked={balance.mode === 'unknown'} onChange={() => setMode('unknown')}>
              Não sei o valor
            </RadioOption>
            <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
              Ausência não é zero. “Não sei” e “não informado” impedem a confirmação da abertura.
            </p>
            <CheckField
              id={`${base}-conferred`}
              checked={balance.conferred}
              onChange={(checked) => onPatch(nature, { conferred: checked })}
              hint="Confirma que o saldo é a fotografia conciliada na data de referência."
            >
              Conferi este saldo
            </CheckField>
            <OpeningMessages id={`${base}-error`} errors={natureErrors} stale={stale} localMessage={localError} />
            {badge ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-[var(--hm-text-secondary)]">
                <Badge tone={badge.tone}>{badge.label}</Badge>
                {summary && summary.amountCents !== null ? (
                  <span className="font-semibold tabular-nums text-[var(--hm-text)]">{formatBrlCents(summary.amountCents)}</span>
                ) : null}
              </div>
            ) : null}
          </Fieldset>
        )
      })}
    </div>
  )
}
