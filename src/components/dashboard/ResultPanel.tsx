import { openingLines } from '../../analytics/openingEffects'
import { useId, useState } from 'react'
import {
  PERIOD_CLOSING_STATUS_LABELS,
  PERIOD_COVERAGE_STATUS_LABELS,
  type Bi04CompetenceMonthView,
  type Bi04ResultSection,
  type CompetenceMonthKey,
  type MonthlyProfitRecordSummary,
} from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { describeWindow, monthLabel, monthLabelLong, resultAfterExpensesReasonLabel } from '../analytics/analyticsModel'
import { Card, EmptyNote } from '../analytics/analyticsUi'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import {
  metricFigure,
  moneyFigure,
  percentFigure,
  plural,
  reasonText,
  sourceLabel,
  type Figure,
} from './dashboardModel'
import { BADGE, DrillLink, Fact, FigureValue, MUTED, ScopeNote, type Navigate } from './dashboardUi'

function isConfirmedZero(point: Bi04CompetenceMonthView): boolean {
  return point.coverageStatus === 'zero_activity_confirmed'
}

function afterExpensesFigure(point: Bi04CompetenceMonthView): Figure {
  const result = point.resultAfterGeneralExpenses
  if (result.status === 'available') {
    return moneyFigure(result.value, {
      note: `Deduz ${formatBrlCents(result.deductedGeneralExpensesCents)} em despesas gerais confirmadas`,
    })
  }
  return { state: 'unavailable', text: 'Indisponível', note: resultAfterExpensesReasonLabel(result.reason), negative: false }
}

function recordText(record: MonthlyProfitRecordSummary | null): string {
  if (!record || record.status === 'unavailable' || record.recordProfitCents === null) {
    return `Melhor mês fechado indisponível: ${reasonText(record?.unavailableReason)}`
  }
  const months = record.tiedMonths.map((month) => monthLabel(month.competenceKey)).join(' e ')
  const head = record.isTie ? 'Recorde empatado entre meses fechados' : 'Melhor mês fechado'
  return `${head}: ${months}, ${formatBrlCents(record.recordProfitCents)}`
}

/** Destaque do mês em foco: lucro por competência, que não é caixa. */
export function ResultHero({
  result,
  onFocusMonth,
  onNavigate,
}: {
  readonly result: Bi04ResultSection
  readonly onFocusMonth: (month: CompetenceMonthKey) => void
  readonly onNavigate: Navigate
}) {
  const selectId = useId()
  const point = result.focusMonth
  return (
    <Card
      id="hm-dash-result"
      title="Resultado por mês de venda"
      description={`Fonte: ${sourceLabel(result.source)}. O resultado segue o mês da venda, não a data do dinheiro.`}
    >
      <ScopeNote scope={result.filterScope} />
      {point ? (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <label htmlFor={selectId} className="flex min-w-0 flex-col gap-1">
              <span className={FIELD_LABEL}>Mês em foco</span>
              <select id={selectId} className={FIELD} value={point.competenceKey} onChange={(e) => onFocusMonth(e.target.value as CompetenceMonthKey)}>
                {result.series.map((month) => (
                  <option key={month.competenceKey} value={month.competenceKey}>
                    {monthLabelLong(month.competenceKey)}
                  </option>
                ))}
              </select>
            </label>
            <span className={`${BADGE} ${point.closingStatus === 'closed' ? 'hm-badge-gain' : 'hm-badge-attention'} mb-2.5`}>
              {PERIOD_CLOSING_STATUS_LABELS[point.closingStatus]}
            </span>
          </div>

          <div>
            <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">Resultado das peças vendidas em {monthLabelLong(point.competenceKey)}</p>
            <FigureValue figure={metricFigure(point.realizedProfit, isConfirmedZero(point))} size="hero" note={point.realizedProfit.status === 'unavailable'} />
            <p className={`mt-1 ${MUTED}`}>{PERIOD_COVERAGE_STATUS_LABELS[point.coverageStatus]}</p>
          </div>

          <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
            <Fact label="Receita líquida" figure={metricFigure(point.netRevenue, isConfirmedZero(point))} hint={plural(point.soldUnitCount, 'unidade vendida', 'unidades vendidas')} />
            <Fact label="Custo reconhecido" figure={metricFigure(point.recognizedCost, isConfirmedZero(point))} />
            <Fact label="Margem" figure={percentFigure(point.marginPercent)} />
            <Fact label="Retorno sobre o custo" figure={percentFigure(point.roiPercent)} />
          </dl>
          <dl className="grid min-w-0 grid-cols-1">
            {openingLines(point.openingEffects).map(line => (
              <Fact key={line.key} label={line.label} figure={moneyFigure(line.amount)} />
            ))}
            <Fact label="Resultado após despesas gerais" figure={afterExpensesFigure(point)} />
          </dl>
          <p className="text-sm break-words text-[var(--hm-text)]">{recordText(result.recordSummary)}</p>
          {!point.recordEligible ? <p className={MUTED}>Este mês não disputa o recorde: só entram meses fechados e completos.</p> : null}
        </>
      ) : (
        <EmptyNote>Resultado indisponível: {reasonText(result.unavailableReason)}.</EmptyNote>
      )}
      <DrillLink link={result.drillDown} onNavigate={onNavigate} />
    </Card>
  )
}

function magnitude(point: Bi04CompetenceMonthView): bigint | null {
  const profit = point.realizedProfit
  const value = profit.status === 'available' ? profit.value : profit.status === 'partial' ? profit.knownValue : null
  if (value === null) return null
  return value < 0n ? -value : value
}

function isComparableClosedProfit(point: Bi04CompetenceMonthView): boolean {
  return (
    point.recordEligible &&
    point.closingStatus === 'closed' &&
    point.realizedProfit.status === 'available' &&
    (point.coverageStatus === 'complete' || point.coverageStatus === 'zero_activity_confirmed')
  )
}

function incomparabilityReason(point: Bi04CompetenceMonthView): string | null {
  if (isComparableClosedProfit(point)) return null
  const label = monthLabel(point.competenceKey)
  if (point.coverageStatus === 'no_data') {
    return `${label}: ${PERIOD_COVERAGE_STATUS_LABELS.no_data}`
  }
  const parts: string[] = []
  if (point.closingStatus !== 'closed') {
    parts.push(PERIOD_CLOSING_STATUS_LABELS[point.closingStatus])
  }
  if (point.coverageStatus !== 'complete' && point.coverageStatus !== 'zero_activity_confirmed') {
    parts.push(PERIOD_COVERAGE_STATUS_LABELS[point.coverageStatus])
  } else if (point.realizedProfit.status !== 'available') {
    parts.push(reasonText(point.realizedProfit.reason))
  } else if (!point.recordEligible) {
    parts.push('mês inelegível para comparação fechada')
  }
  return `${label}: ${parts.join(' · ')}`
}

function profitDeltaFigure(left: Bi04CompetenceMonthView, right: Bi04CompetenceMonthView): Figure {
  if (left.competenceKey === right.competenceKey) {
    return {
      state: 'unavailable',
      text: 'Indisponível',
      note: 'Escolha dois meses diferentes para calcular a diferença de resultado.',
      negative: false,
    }
  }
  const blockers = [incomparabilityReason(left), incomparabilityReason(right)].filter(
    (item): item is string => item !== null,
  )
  if (blockers.length > 0 || left.realizedProfit.status !== 'available' || right.realizedProfit.status !== 'available') {
    return {
      state: 'unavailable',
      text: 'Indisponível',
      note: `Diferença exige dois meses fechados com resultado completo (${blockers.join('; ')}).`,
      negative: false,
    }
  }
  const delta = right.realizedProfit.value - left.realizedProfit.value
  const pairText = `${monthLabel(right.competenceKey)} frente a ${monthLabel(left.competenceKey)}`
  if (delta === 0n) {
    return moneyFigure(0n, {
      confirmedZero: true,
      note: `Zero confirmado · mesmo resultado (${pairText}).`,
    })
  }
  if (delta > 0n) {
    const figure = moneyFigure(delta, { note: `${pairText} (centavos exatos).` })
    return { ...figure, text: `+${figure.text}` }
  }
  return moneyFigure(delta, { note: `${pairText} (centavos exatos).` })
}

function defaultComparisonPair(
  series: readonly Bi04CompetenceMonthView[],
  focusMonth: Bi04CompetenceMonthView | null,
): readonly [CompetenceMonthKey, CompetenceMonthKey] {
  const focusIndex = focusMonth
    ? series.findIndex((point) => point.competenceKey === focusMonth.competenceKey)
    : -1
  if (focusIndex > 0) {
    return [series[focusIndex - 1]!.competenceKey, series[focusIndex]!.competenceKey]
  }
  if (focusIndex === 0) {
    return [series[0]!.competenceKey, series[1]!.competenceKey]
  }
  return [series[series.length - 2]!.competenceKey, series[series.length - 1]!.competenceKey]
}

function ComparisonColumn({
  roleLabel,
  point,
}: {
  readonly roleLabel: string
  readonly point: Bi04CompetenceMonthView
}) {
  const zero = isConfirmedZero(point)
  return (
    <article
      aria-label={`${roleLabel}: ${monthLabelLong(point.competenceKey)}`}
      className="hm-surface-subtle flex min-w-0 flex-col gap-2.5 rounded-xl p-3.5"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className={MUTED}>{roleLabel}</p>
          <h3 className="text-sm font-bold text-[var(--hm-text)]">{monthLabelLong(point.competenceKey)}</h3>
        </div>
        <span className={`${BADGE} ${point.closingStatus === 'closed' ? 'hm-badge-gain' : 'hm-badge-attention'}`}>
          {PERIOD_CLOSING_STATUS_LABELS[point.closingStatus]}
        </span>
      </div>
      <p className={MUTED}>{PERIOD_COVERAGE_STATUS_LABELS[point.coverageStatus]}</p>
      <dl className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
        <Fact label="Resultado das peças vendidas" figure={metricFigure(point.realizedProfit, zero)} />
        <Fact
          label="Receita líquida"
          figure={metricFigure(point.netRevenue, zero)}
          hint={plural(point.soldUnitCount, 'unidade vendida', 'unidades vendidas')}
        />
        <Fact label="Margem" figure={percentFigure(point.marginPercent)} />
      </dl>
    </article>
  )
}

function MonthComparison({
  series,
  focusMonth,
}: {
  readonly series: readonly Bi04CompetenceMonthView[]
  readonly focusMonth: Bi04CompetenceMonthView | null
}) {
  const [open, setOpen] = useState(false)
  const [selectedLeft, setSelectedLeft] = useState<CompetenceMonthKey | null>(null)
  const [selectedRight, setSelectedRight] = useState<CompetenceMonthKey | null>(null)
  const panelId = useId()
  const leftId = useId()
  const rightId = useId()

  if (series.length < 2) {
    return <p className={MUTED}>Selecione ao menos dois meses no recorte para comparar.</p>
  }

  const [defaultLeft, defaultRight] = defaultComparisonPair(series, focusMonth)
  const hasLeft = selectedLeft !== null && series.some((point) => point.competenceKey === selectedLeft)
  const hasRight = selectedRight !== null && series.some((point) => point.competenceKey === selectedRight)
  const rightKey = hasRight ? selectedRight : hasLeft && selectedLeft === defaultRight ? defaultLeft : defaultRight
  const leftKey = hasLeft ? selectedLeft : rightKey === defaultLeft ? defaultRight : defaultLeft

  const left = series.find((point) => point.competenceKey === leftKey) ?? series[0]!
  const right = series.find((point) => point.competenceKey === rightKey) ?? series[1]!

  return (
    <div className="flex min-w-0 flex-col gap-3 border-t border-[var(--hm-border)] pt-3">
      <div>
        <button
          type="button"
          className={SECONDARY_BUTTON}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((previous) => !previous)}
        >
          Comparar meses
        </button>
      </div>
      {open ? (
        <section id={panelId} aria-label="Comparação entre meses" className="flex min-w-0 flex-col gap-3">
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <label htmlFor={leftId} className="flex min-w-0 flex-col gap-1">
              <span className={FIELD_LABEL}>Mês de referência</span>
              <select
                id={leftId}
                className={FIELD}
                value={left.competenceKey}
                onChange={(event) => setSelectedLeft(event.target.value as CompetenceMonthKey)}
              >
                {series.map((month) => (
                  <option key={month.competenceKey} value={month.competenceKey}>
                    {monthLabelLong(month.competenceKey)}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={rightId} className="flex min-w-0 flex-col gap-1">
              <span className={FIELD_LABEL}>Mês comparado</span>
              <select
                id={rightId}
                className={FIELD}
                value={right.competenceKey}
                onChange={(event) => setSelectedRight(event.target.value as CompetenceMonthKey)}
              >
                {series.map((month) => (
                  <option key={month.competenceKey} value={month.competenceKey}>
                    {monthLabelLong(month.competenceKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
            <ComparisonColumn roleLabel="Mês de referência" point={left} />
            <ComparisonColumn roleLabel="Mês comparado" point={right} />
          </div>
          <dl className="grid min-w-0 grid-cols-1">
            <Fact
              label={`Diferença de resultado (${monthLabel(right.competenceKey)} − ${monthLabel(left.competenceKey)})`}
              figure={profitDeltaFigure(left, right)}
            />
          </dl>
        </section>
      ) : null}
    </div>
  )
}

/** Uma linha por competência. A barra é só geometria; os valores escritos são os do contrato. */
export function SeriesPanel({
  result,
  onFocusMonth,
}: {
  readonly result: Bi04ResultSection
  readonly onFocusMonth: (month: CompetenceMonthKey) => void
}) {
  const { series, periodSummary, focusMonth } = result
  if (series.length === 0 || !periodSummary) return null
  const largest = series.reduce((max, point) => {
    const value = magnitude(point) ?? 0n
    return value > max ? value : max
  }, 0n)

  return (
    <Card
      id="hm-dash-series"
      title="Resultado das peças vendidas e cobertura por mês"
      description={`${describeWindow(series[0]!.competenceKey, series[series.length - 1]!.competenceKey)} · ${plural(periodSummary.closedCompleteMonthCount, 'mês completo', 'meses completos')}, ${periodSummary.partialOrUnverifiedMonthCount} parcial(is) ou não verificado(s), ${periodSummary.noDataMonthCount} sem registro`}
    >
      <dl className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
        <Fact label="Resultado das peças vendidas" figure={metricFigure(periodSummary.realizedProfit)} />
        <Fact label="Receita líquida do período" figure={metricFigure(periodSummary.netRevenue)} />
        <Fact label="Margem do período" figure={percentFigure(periodSummary.marginPercent)} />
      </dl>
      <ul aria-label="Resultado das peças vendidas por mês" className="flex min-w-0 flex-col gap-1.5">
        {series.map((point) => {
          const figure = metricFigure(point.realizedProfit, isConfirmedZero(point))
          const revenue = metricFigure(point.netRevenue, isConfirmedZero(point))
          const size = magnitude(point)
          const width = size === null || largest === 0n ? 0 : Number((size * 1000n) / largest) / 10
          const selected = point.competenceKey === focusMonth?.competenceKey
          return (
            <li key={point.competenceKey} className="min-w-0">
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onFocusMonth(point.competenceKey)}
                className="hm-surface-subtle flex min-h-11 w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl p-3 text-left aria-pressed:outline-2 aria-pressed:outline-[var(--hm-action)]"
              >
                <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="text-sm font-bold text-[var(--hm-text)]">{monthLabel(point.competenceKey)}</span>
                  <span className="min-w-0 text-right">
                    <span className="sr-only">Resultado das peças vendidas: </span>
                    <span
                      className={`text-sm font-bold break-words tabular-nums ${figure.state === 'unavailable' ? 'text-[var(--hm-text-secondary)] italic' : figure.negative ? 'hm-bi-loss-text' : 'text-[var(--hm-text)]'}`}
                    >
                      {figure.negative ? <span className="sr-only">prejuízo </span> : null}
                      {figure.text}
                    </span>
                    {figure.state === 'partial' ? <span className={`${BADGE} hm-badge-attention ml-1.5`}>parcial</span> : null}
                  </span>
                </span>
                {width > 0 ? (
                  <span aria-hidden="true" className="block h-2 w-full overflow-hidden rounded-full">
                    <span
                      data-tone={figure.negative ? 'loss' : 'gain'}
                      className={`block h-2 rounded-full ${figure.negative ? 'bg-[var(--hm-bi-loss)]' : 'bg-[var(--hm-gain)]'} ${figure.state === 'partial' ? 'opacity-50' : ''}`}
                      style={{ width: `${width}%` }}
                    />
                  </span>
                ) : null}
                <span className={MUTED}>
                  Receita: {revenue.text}
                  {revenue.state === 'partial' ? ' (parcial)' : ''} · {figure.state === 'confirmed_zero' ? 'Zero confirmado' : PERIOD_COVERAGE_STATUS_LABELS[point.coverageStatus]}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      <MonthComparison series={series} focusMonth={focusMonth} />
    </Card>
  )
}
