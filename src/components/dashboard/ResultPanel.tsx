import { useId } from 'react'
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
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'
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
      title="Resultado por competência"
      description={`Fonte: ${sourceLabel(result.source)}. Lucro segue o mês da venda, não a data do dinheiro.`}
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
            <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">Lucro realizado em {monthLabelLong(point.competenceKey)}</p>
            <FigureValue figure={metricFigure(point.realizedProfit, isConfirmedZero(point))} size="hero" note={point.realizedProfit.status === 'unavailable'} />
            <p className={`mt-1 ${MUTED}`}>{PERIOD_COVERAGE_STATUS_LABELS[point.coverageStatus]}</p>
          </div>

          <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
            <Fact label="Receita líquida" figure={metricFigure(point.netRevenue, isConfirmedZero(point))} hint={plural(point.soldUnitCount, 'unidade vendida', 'unidades vendidas')} />
            <Fact label="Custo reconhecido" figure={metricFigure(point.recognizedCost, isConfirmedZero(point))} />
            <Fact label="Margem" figure={percentFigure(point.marginPercent)} />
            <Fact label="ROI sobre o custo" figure={percentFigure(point.roiPercent)} />
          </dl>
          <dl className="grid min-w-0 grid-cols-1">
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
      title="Lucro e cobertura por mês"
      description={`${describeWindow(series[0]!.competenceKey, series[series.length - 1]!.competenceKey)} · ${plural(periodSummary.closedCompleteMonthCount, 'mês completo', 'meses completos')}, ${periodSummary.partialOrUnverifiedMonthCount} parcial(is) ou não verificado(s), ${periodSummary.noDataMonthCount} sem registro`}
    >
      <dl className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
        <Fact label="Lucro do período" figure={metricFigure(periodSummary.realizedProfit)} />
        <Fact label="Receita líquida do período" figure={metricFigure(periodSummary.netRevenue)} />
        <Fact label="Margem do período" figure={percentFigure(periodSummary.marginPercent)} />
      </dl>
      <ul aria-label="Lucro realizado por competência" className="flex min-w-0 flex-col gap-1.5">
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
                    <span className="sr-only">Lucro: </span>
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
    </Card>
  )
}
