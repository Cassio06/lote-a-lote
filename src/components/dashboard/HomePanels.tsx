import { useId } from 'react'
import { PERIOD_CLOSING_STATUS_LABELS, type Bi04Bi03PanelSection, type Bi04ResultSection } from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { formatPercent, monthLabelLong } from '../analytics/analyticsModel'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { formatDay, metricFigure, percentFigure, type Figure } from './dashboardModel'
import { type Navigate } from './dashboardUi'
import { AGE_RANGES, displayValue, isPartialMonth, profitComparison } from './homeModel'
import type { HomeStock } from './useHomeStock'

export const HOME_CARD = 'hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6'
export const HOME_TITLE = 'text-xl leading-tight font-semibold'
const SMALL = 'text-xs text-[var(--hm-text-muted)]'
const LABEL = 'font-mono text-xs tracking-wide text-[var(--hm-text-muted)] uppercase'

export function HomeIndicators({ result }: { result: Bi04ResultSection }) {
  const point = result.focusMonth
  const comparison = profitComparison(point, result.series)
  const variation = comparison && (comparison.delta === 0n
    ? `Mesmo lucro de ${comparison.previous}`
    : `${comparison.delta > 0n ? '+' : '−'}${comparison.percent} sobre ${comparison.previous}`)
  const zero = point?.coverageStatus === 'zero_activity_confirmed'
  const metrics: readonly { label: string; figure: Figure | null; note?: string | null }[] = [
    { label: 'Lucro realizado', figure: point && metricFigure(point.realizedProfit, zero), note: variation },
    { label: 'Receita líquida', figure: point && metricFigure(point.netRevenue, zero), note: point && `${point.soldUnitCount} unidades vendidas` },
    { label: 'Margem', figure: point && percentFigure(point.marginPercent) },
    { label: 'ROI sobre custo', figure: point && percentFigure(point.roiPercent) },
  ]
  return (
    <section aria-label="Indicadores do resultado" className="flex flex-col gap-2">
      {point ? (
        <p className={SMALL}>
          {monthLabelLong(point.competenceKey)} · {PERIOD_CLOSING_STATUS_LABELS[point.closingStatus]}
        </p>
      ) : <p className={SMALL}>Nenhum resultado para o recorte.</p>}
      <dl className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-6">
        {metrics.map(({ label, figure, note }) => {
          const value = figure?.state === 'unavailable' ? null : figure?.text ?? null
          return (
            <div key={label} className={`${HOME_CARD} gap-2 ${value === null ? 'hm-home-gap border-dashed' : ''}`}>
              <dt className="text-sm text-[var(--hm-text-secondary)]">{label}</dt>
              <dd className={`text-xl leading-tight font-semibold break-words tabular-nums sm:text-[clamp(1.125rem,2vw,1.875rem)] ${figure?.negative ? 'text-[var(--hm-risk)]' : ''}`}>
                {displayValue(value, (text) => text)}
              </dd>
              {figure?.state === 'partial' ? <dd className={SMALL}>Parcial · {figure.note}</dd> : null}
              {(value === null || figure?.state === 'confirmed_zero') && figure?.note ? <dd className={SMALL}>{figure.note}</dd> : null}
              {note && value !== null ? (
                <dd className={SMALL}>
                  {label === 'Lucro realizado' && comparison ? (
                    <span className={`inline-block rounded-full px-2 py-1 ${comparison.delta > 0n ? 'hm-badge-action' : 'hm-surface-subtle'}`}>{note}</span>
                  ) : note}
                </dd>
              ) : null}
            </div>
          )
        })}
      </dl>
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
  const lower = points.reduce((min, { value }) => value !== null && value < min ? value : min, 0n)
  const upper = points.reduce((max, { value }) => value !== null && value > max ? value : max, 0n)
  // Passos em centavos inteiros. As porcentagens servem apenas para posicionar as barras.
  const target = (upper - lower + 3n) / 4n || 1n
  const power = 10n ** BigInt(String(target).length - 1)
  const step = ([1n, 2n, 5n, 10n].find((factor) => factor * power >= target) ?? 10n) * power
  const floor = lower < 0n ? -((-lower + step - 1n) / step) * step : 0n
  const ceiling = upper > 0n ? ((upper + step - 1n) / step) * step : 0n
  const span = ceiling - floor || step * 4n
  const position = (value: bigint) => Number((value - floor) * 10000n / span) / 100
  const top = floor + span
  const ticks = Array.from({ length: Number(span / step) + 1 }, (_, index) => top - BigInt(index) * step)
  const zero = position(0n)
  return (
    <section className={HOME_CARD} aria-labelledby={id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className={HOME_TITLE}>Lucro realizado por mês</h2>
        <span className={SMALL}>Em R$ {points.some(({ partial, value }) => partial && value !== null) ? '· * Parcial' : ''}</span>
      </div>
      {points.every(({ value }) => value === null) ? (
        <p className={SMALL}>Sem dados de lucro no período.</p>
      ) : (
        <div className="mt-5 flex min-w-0 gap-2 pb-6 sm:mt-8" aria-hidden="true">
          <div className="relative h-44 w-11 shrink-0 sm:h-60 sm:w-14">
            {ticks.map((tick) => (
              <span key={String(tick)} style={{ bottom: `${position(tick)}%` }} className={`absolute right-0 translate-y-1/2 whitespace-nowrap tabular-nums ${SMALL}`}>
                {AXIS_NUMBER.format(Number(tick) / 100)}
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
                        {AXIS_NUMBER.format(Number(value) / 100)}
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
      )}
      {points.length > 0 ? (
        <table className="sr-only">
          <caption>Valores de lucro realizado por mês</caption>
          <thead><tr><th scope="col">Mês</th><th scope="col">Lucro realizado</th></tr></thead>
          <tbody>
            {points.map(({ month, partial, value }) => (
              <tr key={month.competenceKey}>
                <th scope="row">{monthLabelLong(month.competenceKey)}{partial && value !== null ? ' (parcial)' : ''}</th>
                <td>{displayValue(value, formatBrlCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  )
}

export function HomeStockAge({ stock, onOpenItem }: { stock: HomeStock; onOpenItem: (id: string) => void }) {
  const id = useId()
  if (stock.status === 'unsupported') return null
  const ready = stock.status === 'ready'
  return (
    <section className={HOME_CARD} aria-labelledby={id}>
      <h2 id={id} className={HOME_TITLE}>Idade do estoque</h2>
      {stock.status === 'loading' ? <p role="status" className={SMALL}>Consultando o estoque…</p> : null}
      {stock.status === 'unavailable' ? <p role="status" className={SMALL}>Não foi possível consultar as faixas de idade.</p> : null}
      {ready ? (
        <>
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
        </>
      ) : null}
    </section>
  )
}

function lotStatus(covered: boolean | null) {
  return displayValue(covered, (value) => value ? 'Quitado' : 'Pagando de volta')
}

export function HomeActiveLots({ section, onNavigate }: { section: Bi04Bi03PanelSection; onNavigate: Navigate }) {
  const id = useId()
  if (section.status === 'unavailable') return null
  const rows = [...section.inProgressHighlights].sort((a, b) => b.competenceDate.localeCompare(a.competenceDate)).slice(0, 4)
  const lots = rows.map((lot) => {
    const recovery = lot.recoveryOverPrincipalPaidPercent
    const coverage = recovery.status === 'available' ? formatPercent(recovery.value) : recovery.status === 'partial' ? `${formatPercent(recovery.knownValue)} (parcial)` : 'Sem dado'
    const covered = lot.paidPrincipalRecovery.currentlyCovered
    const status = <span className={`inline-block rounded-full px-2.5 py-1 text-xs ${covered === true ? 'hm-badge-action' : covered === false ? 'hm-badge-attention' : 'hm-surface-subtle'}`}>{lotStatus(covered)}</span>
    return { lot, coverage, status }
  })
  return (
    <section className={HOME_CARD} aria-labelledby={id}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className={HOME_TITLE}>Lotes ativos</h2>
        <button type="button" className="min-h-11 cursor-pointer text-sm font-semibold text-[var(--hm-action)]" onClick={() => onNavigate(section.drillDown)}>
          Ver todos os lotes <span aria-hidden="true">→</span>
        </button>
      </header>
      {section.status === 'partial' ? <p className={SMALL}>Cobertura parcial das aquisições.</p> : null}
      <p className={SMALL}>Recuperação sobre o principal pago.</p>
      {lots.length === 0 ? <p className={SMALL}>Nenhum lote ativo no recorte consultado.</p> : (
        <>
          <table className="hidden w-full table-fixed text-left text-sm tabular-nums xl:table">
            <thead><tr className={LABEL}>
              <th scope="col" className="w-[38%]">Lote</th><th scope="col">Pago</th><th scope="col">De volta (%)</th><th scope="col">Situação</th>
            </tr></thead>
            <tbody>
              {lots.map(({ lot, coverage, status }) => (
                <tr key={lot.acquisitionId} className="border-t border-[var(--hm-border-strong)] [&>*]:p-2">
                  <th scope="row" className="font-medium break-words"><button type="button" className="min-h-11 cursor-pointer text-left text-[var(--hm-action)]" onClick={() => onNavigate(lot.drillDown)}>{lot.title}</button></th>
                  <td className="break-words">{lot.cashIncompleteReason ? 'Sem dado' : formatBrlCents(lot.principalPaidCents)}</td>
                  <td className="break-words">{coverage}</td><td className="break-words">{status}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="flex flex-col gap-2 xl:hidden">
            {lots.map(({ lot, coverage, status }) => (
              <li key={lot.acquisitionId} className="hm-surface-subtle rounded-xl p-3 text-sm break-words tabular-nums">
                <button type="button" className="min-h-11 cursor-pointer text-left font-semibold text-[var(--hm-action)]" onClick={() => onNavigate(lot.drillDown)}>{lot.title}</button>
                <dl className="grid grid-cols-2 gap-2">
                  <div><dt className={SMALL}>Pago</dt><dd>{lot.cashIncompleteReason ? 'Sem dado' : formatBrlCents(lot.principalPaidCents)}</dd></div>
                  <div><dt className={SMALL}>De volta</dt><dd>{coverage}</dd></div>
                  <div><dt className={SMALL}>Situação</dt><dd>{status}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
