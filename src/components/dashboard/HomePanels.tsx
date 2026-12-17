import { useId } from 'react'
import { DataTable } from '../ui/DataTable'
import { InfoHint } from '../ui/InfoHint'
import { StatStrip } from '../ui/StatStrip'
import {
  PERIOD_CLOSING_STATUS_LABELS,
  type Bi04Bi03PanelSection,
  type Bi04FinanceSection,
  type Bi04ResultSection,
} from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { monthLabelLong, type MetricDisplay } from '../analytics/analyticsModel'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import {
  filterList,
  formatDay,
  metricFigure,
  optionalMoneyFigure,
  plural,
  unavailableFigure,
  type Figure,
} from './dashboardModel'
import { type Navigate } from './dashboardUi'
import { profitChartScale } from './profitChartScale'
import { Figure as MetricFigure } from '../analytics/acquisition-performance/performanceUi'
import { activeLotView, AGE_RANGES, displayValue, type homeProfitPoints, isPartialMonth, profitComparison } from './homeModel'
import type { HomeStock } from './useHomeStock'

export const HOME_CARD = 'hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6'
export const HOME_TITLE = 'text-xl leading-tight font-semibold'
const SMALL = 'text-xs text-[var(--hm-text-muted)]'
const LABEL = 'font-mono text-xs tracking-wide text-[var(--hm-text-muted)] uppercase'

/** Caixa do mês: a janela de caixa começa no dia 1 e termina no mesmo mês. */
function isCalendarMonthWindow(window: { readonly startDate: string; readonly endDate: string }) {
  return window.startDate.endsWith('-01') && window.startDate.slice(0, 7) === window.endDate.slice(0, 7)
}

/** Texto de apoio de um valor: parcial e indisponível sempre dizem o que falta. */
function figureNote(figure: Figure | null, ...extra: readonly (string | null | undefined)[]) {
  return [
    figure?.state === 'partial' ? `Parcial · ${figure.note}` : null,
    figure?.state === 'confirmed_zero' ? figure.note : null,
    figure?.state === 'unavailable' ? figure.note : null,
    ...extra,
  ].filter(Boolean).join(' · ') || undefined
}

/**
 * Topo do Início: lucro por lote e caixa (pela data do pagamento) nunca se misturam e
 * ficam em indicadores separados. Valor sem dado aparece como indisponível, com o motivo, nunca como zero.
 */
export function HomeIndicators({ result, finance, ignoredFilters, showResult = true, consolidated = false }: {
  result: ReturnType<typeof homeProfitPoints>
  finance: Bi04FinanceSection
  ignoredFilters: string
  showResult?: boolean
  /** Valores somados da planilha e do app: a contagem de unidades não é apurada. */
  consolidated?: boolean
}) {
  const point = result.focusMonth
  const comparison = profitComparison(point, result.series)
  const variation = comparison && (comparison.delta === 0n
    ? `Mesmo lucro de ${comparison.previous}`
    : `${comparison.delta > 0n ? '+' : '−'}${comparison.percent} sobre ${comparison.previous}`)
  const zero = point?.coverageStatus === 'zero_activity_confirmed'
  const profit = point ? metricFigure(point.realizedProfit, zero)
    : result.standaloneProfit ? metricFigure(result.standaloneProfit.profit) : null
  const flow = finance.cashWindowFlow
  const cash = flow.status === 'available' ? optionalMoneyFigure(flow.netCashFlowCents, flow.reason) : unavailableFigure(flow.reason)
  const flowMoney = (value: bigint | null) => (value === null ? 'sem dado' : formatBrlCents(value))
  const cashDetail = cash.state === 'unavailable'
    ? null
    : `Entrou ${flowMoney(flow.inflowsCents)} · saiu ${flowMoney(flow.outflowsCents)} · de ${formatDay(flow.window.startDate)} a ${formatDay(flow.window.endDate)}`
  const ignored = flow.filterScope.ignoredFilters.length > 0
    ? `Não usa os filtros de ${filterList(flow.filterScope.ignoredFilters)}`
    : null
  const items: { label: string; value: string; note?: string }[] = []
  if (showResult) {
    items.push({
      label: 'Lucro do mês',
      value: profit?.text ?? 'Indisponível',
      note: profit
        ? figureNote(profit, 'Só conta lotes já pagos', variation, ignoredFilters && `Não usa os filtros de ${ignoredFilters}`)
        : 'Nenhum mês com vendas conferidas neste recorte',
    })
  }
  items.push({
    label: isCalendarMonthWindow(flow.window) ? 'Caixa do mês' : 'Caixa no período',
    value: cash.text,
    note: figureNote(cash, 'Pela data do pagamento ou recebimento', cashDetail, ignored),
  })
  const others: readonly { label: string; figure: Figure | null; note?: string | null }[] = showResult && point ? [
    { label: 'Receita líquida', figure: metricFigure(point.netRevenue, zero), note: consolidated ? null : plural(point.soldUnitCount, 'unidade vendida', 'unidades vendidas') },
  ] : []
  const visible = others.filter(({ figure }) => figure && figure.state !== 'unavailable')
  const unavailable = others.filter(({ figure }) => figure?.state === 'unavailable')
  return (
    <section aria-label="Indicadores do resultado" className="flex flex-col gap-2">
      {showResult && point ? (
        <p className={SMALL}>
          Lucro de {monthLabelLong(point.competenceKey)} · {PERIOD_CLOSING_STATUS_LABELS[point.closingStatus]}
        </p>
      ) : showResult && result.standaloneProfit ? (
        <p className={SMALL}>Lucro de {monthLabelLong(result.standaloneProfit.competenceKey)}</p>
      ) : null}
      <StatStrip items={[
        ...items,
        ...visible.map(({ label, figure, note }) => ({
          label,
          value: figure?.text,
          note: figureNote(figure, note),
        })),
      ]} />
      {unavailable.length > 0
        ? <p className={SMALL}>Indicadores indisponíveis no período · {unavailable.map(({ label }) => label).join(', ')}</p>
        : null}
    </section>
  )
}

const SHORT_MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'short', timeZone: 'UTC' })
const AXIS_NUMBER = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 2 })

export function HomeProfitChart({ result, businessDate }: { result: Bi04ResultSection; businessDate: string }) {
  const id = useId()
  const current = businessDate.slice(0, 7)
  const points = result.series.slice(-6).map((month) => ({
    month,
    value: month.realizedProfit.status === 'partial' ? month.realizedProfit.knownValue : month.realizedProfit.value,
    label: SHORT_MONTH.format(new Date(`${month.competenceKey}-01T12:00:00Z`)).replace('.', ''),
    partial: isPartialMonth(month),
  }))
  const { position, ticks, zero } = profitChartScale(points.map(({ value }) => value))
  if (points.every(({ value }) => value === null)) return <p className={SMALL}>Sem dados de resultado no período.</p>
  return (
    <section className={HOME_CARD} aria-labelledby={id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className={HOME_TITLE}>Resultado das peças vendidas por mês</h2>
        <span className={SMALL}>Em R$ {points.some(({ partial, value }) => partial && value !== null) ? '· * Parcial' : ''}</span>
      </div>
      <div className="mt-5 flex min-w-0 gap-2 pb-6 sm:mt-8" aria-hidden="true">
        <div className="relative h-44 w-11 shrink-0 sm:h-60 sm:w-14">
          {ticks.map((tick) => (
            <span key={String(tick)} style={{ bottom: `${position(tick)}%` }} className={`absolute right-0 translate-y-1/2 whitespace-nowrap tabular-nums ${SMALL}`}>
              {AXIS_NUMBER.format(`${tick}e-2` as `${number}`)}
            </span>
          ))}
        </div>
        <div className="relative flex min-w-0 flex-1 gap-1 border-l border-[var(--hm-border-strong)] px-1 sm:gap-3 sm:px-3">
          {ticks.map((tick) => (
            <div key={String(tick)} style={{ bottom: `${position(tick)}%` }} className={`absolute inset-x-0 border-t ${tick === 0n ? 'border-[var(--hm-control-border)]' : 'border-[var(--hm-border-strong)]'}`} />
          ))}
          {points.map(({ month, label, partial, value }) => {
            const at = value === null ? zero : position(value)
            return (
              <div key={month.competenceKey} className="relative min-w-0 flex-1" title={displayValue(value, formatBrlCents)}>
                {value === null ? (
                  <span style={{ bottom: `${zero}%` }} className={`absolute inset-x-0 text-center ${SMALL}`}>—</span>
                ) : (
                  <>
                    <span
                      style={{ bottom: `${Math.max(at, zero)}%` }}
                      className={`absolute inset-x-0 mb-1 hidden text-center tabular-nums sm:block ${SMALL}`}
                    >
                      {AXIS_NUMBER.format(`${value}e-2` as `${number}`)}
                    </span>
                    <div
                      style={{ height: `${Math.abs(at - zero)}%`, bottom: `${Math.min(at, zero)}%` }}
                      className={`absolute inset-x-[10%] min-h-px rounded-sm ${month.competenceKey === current ? 'bg-[var(--hm-action)]' : value < 0n ? 'bg-[var(--hm-risk)]' : 'bg-[var(--hm-chart-bar)]'} ${partial && month.competenceKey !== current ? 'hm-home-partial' : ''}`}
                    />
                  </>
                )}
                <span className={`absolute top-full mt-2 block w-full text-center ${SMALL}`}>{label}{partial && value !== null ? '*' : ''}</span>
              </div>
            )
          })}
        </div>
      </div>
      {points.length > 0 ? (
        <ul aria-label="Valores de resultado das peças vendidas por mês" className="sr-only">
          {points.map(({ month, partial, value }) => (
            <li key={month.competenceKey}>
              {monthLabelLong(month.competenceKey)}{partial && value !== null ? ' (parcial)' : ''} · {displayValue(value, formatBrlCents)}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

export function HomeStockAge({ stock, onOpenItem }: { stock: HomeStock; onOpenItem: (id: string) => void }) {
  const id = useId()
  if (stock.status === 'unsupported') return null
  if (stock.status === 'loading') return <p role="status" className={SMALL}>Consultando o estoque…</p>
  if (stock.status === 'unavailable') return <p role="status" className={SMALL}>Não foi possível consultar as faixas de idade.</p>
  return (
    <section className={HOME_CARD} aria-labelledby={id}>
      <h2 id={id} className={HOME_TITLE}>Idade do estoque</h2>
      <p className={SMALL}>Estoque físico em {formatDay(stock.businessDate)}</p>
      <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-[var(--hm-track)]">
        {AGE_RANGES.map(({ label, color }, index) => stock.counts[index] ? (
          <span key={label} style={{ flexGrow: stock.counts[index], backgroundColor: color }} />
        ) : null)}
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        {AGE_RANGES.map(({ label, color }, index) => (
          <div key={label} className="flex flex-wrap items-baseline gap-x-2">
            <dt className="flex items-center gap-2 text-[var(--hm-text-secondary)]">
              <span aria-hidden="true" style={{ backgroundColor: color }} className="size-2 rounded-full" />{label}
            </dt>
            <dd className="font-semibold tabular-nums">{stock.counts[index]}</dd>
          </div>
        ))}
      </dl>
      {stock.ageUnavailable > 0 ? <p className={SMALL}>{stock.ageUnavailable} un. sem idade registrada</p> : null}
      <h3 className={LABEL}>Peças paradas</h3>
      {stock.stalledItems.length === 0 ? <p className={SMALL}>Nenhuma peça com 31 dias ou mais.</p> : (
        <ul>
          {stock.stalledItems.map(({ item, ageDays }) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hm-border-strong)] py-2">
              <div className="min-w-0 break-words">
                <p className="text-sm font-semibold">{item.title}</p>
                <p className={SMALL}>{item.sku} · {displayValue(ageDays, (days) => `${days} dias`)}</p>
              </div>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenItem(item.id)} aria-label={`Abrir item ${item.sku}`}>
                Abrir item
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Valor do lote com a lacuna escrita, mas em largura limitada: a nota quebra linha em vez de alargar a tabela. */
function LotFigure({ display }: { display: MetricDisplay }) {
  return <div className="ml-auto max-w-[13rem] whitespace-normal"><MetricFigure display={display} /></div>
}

export function HomeActiveLots({ section, onNavigate }: { section: Bi04Bi03PanelSection; onNavigate: Navigate }) {
  const id = useId()
  if (section.status === 'unavailable') return null
  const rows = [...section.inProgressHighlights].sort((a, b) => b.competenceDate.localeCompare(a.competenceDate)).slice(0, 4)
  const lots = rows.map((lot) => ({ lot, view: activeLotView(lot) }))
  return (
    <section className={HOME_CARD} aria-labelledby={id}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h2 id={id} className={HOME_TITLE}>Lotes ativos</h2>
          <InfoHint label="Sobre a recuperação dos lotes">A meta inclui a compra inteira e o frete de entrada. Lote pago significa que esse valor voltou, mesmo com parcelas a pagar.</InfoHint>
        </div>
        <button type="button" className="min-h-11 cursor-pointer text-sm font-semibold text-[var(--hm-action)]" onClick={() => onNavigate(section.drillDown)}>
          Ver todos os lotes <span aria-hidden="true">→</span>
        </button>
      </header>
      {section.status === 'partial' ? <p className={SMALL}>Cobertura parcial das aquisições.</p> : null}
      {lots.length === 0 ? <p className={SMALL}>Nenhum lote ativo no recorte consultado.</p> : (
        <DataTable label="Lotes ativos" rows={lots} rowKey={({ lot }) => lot.acquisitionId}
          openRow={({ lot }) => ({ label: `Abrir lote ${lot.title}`, onClick: () => onNavigate(lot.drillDown) })}
          columns={[
            { label: 'Lote', cell: ({ lot }) => <span className="font-medium break-words">{lot.title}</span> },
            { label: 'Pago', numeric: true, cell: ({ view }) => <LotFigure display={view.paid} /> },
            { label: 'Falta pagar', numeric: true, cell: ({ view }) => <LotFigure display={view.remaining} /> },
            { label: 'Recuperado', numeric: true, cell: ({ lot, view }) => (
              <div className="ml-auto max-w-52 whitespace-normal break-words tabular-nums">
                {view.recovered}{view.percent !== null ? ` (${view.percent}%)` : ''}{view.partial && ' (parcial)'}
                {view.percent !== null && (
                  <progress aria-label={`Recuperado do lote ${lot.title}`} max={100}
                    aria-valuenow={view.progress}
                    value={view.progress}
                    className="mt-1 block h-2 w-full appearance-none overflow-hidden rounded-full bg-[var(--hm-track)] [&::-moz-progress-bar]:bg-[var(--hm-gain)] [&::-webkit-progress-bar]:bg-[var(--hm-track)] [&::-webkit-progress-value]:bg-[var(--hm-gain)]" />
                )}
              </div>
            ) },
            { label: 'Lucro do lote', numeric: true, cell: ({ view }) => (
              <span className="whitespace-normal break-words tabular-nums">{view.profit}{view.partial && ' (parcial)'}</span>
            ) },
            { label: 'Situação', cell: ({ view }) => (
              <span className="inline-block max-w-48 whitespace-normal text-xs">
                {view.status}{view.partial && ' (parcial)'}
              </span>
            ) },
          ]} />
      )}
    </section>
  )
}
