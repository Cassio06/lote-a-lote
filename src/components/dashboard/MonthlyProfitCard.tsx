import { useEffect, useId, useRef, useState } from 'react'
import type { Bi04MonthlyProfitEntry, Bi04MonthlyProfitReport } from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { monthLabel, monthLabelLong } from '../analytics/analyticsModel'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { HOME_CARD, HOME_TITLE } from './HomePanels'
import './monthlyProfit.css'
import { profitChartScale } from './profitChartScale'
import type { MonthlyProfitState } from './useMonthlyProfit'

const SMALL = 'text-xs text-[var(--hm-text-muted)]'
const VISIBLE_ROWS = 12
const COLUMN_WIDTH = 72
const BAR_VALUE = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1 })
const AXIS_NUMBER = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 2 })

function known(metric: Bi04MonthlyProfitEntry['realizedProfit']): bigint | null {
  return metric.status === 'available' ? metric.value : metric.status === 'partial' ? metric.knownValue : null
}

function counted(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

function plainMoney(metric: Bi04MonthlyProfitEntry['realizedProfit'], kind: Bi04MonthlyProfitEntry['kind']): string {
  if (kind !== 'recorded') return '—'
  const value = known(metric)
  if (value === null) return 'Sem custo'
  return `${formatBrlCents(value)}${metric.status === 'partial' ? ' (parcial)' : ''}`
}

/** Frase curta de cada mês; o que não é regra do mês fica de fora. */
function entryNotes(entry: Bi04MonthlyProfitEntry): string[] {
  const notes: string[] = []
  if (entry.kind === 'empty') notes.push('Sem registro')
  if (entry.kind === 'blocked') notes.push('Conflito entre a planilha e o app: fora do total. Confira em Importação, Vendas ou Financeiro.')
  if (entry.confirmedZero) notes.push('Sem vendas, confirmado')
  if (entry.inProgress) notes.push('Em andamento')
  if (entry.mixedSources && entry.kind !== 'blocked') notes.push('Soma a planilha e o app')
  if (entry.kind === 'recorded' && entry.realizedProfit.status === 'partial') {
    notes.push(`Parcial: falta o custo de ${counted(entry.missingCostCount, 'venda', 'vendas')}`)
  }
  if (entry.kind === 'recorded' && entry.realizedProfit.status === 'unavailable') notes.push('Custo faltando: lucro indisponível')
  return notes
}

function Bars({ entries }: { readonly entries: readonly Bi04MonthlyProfitEntry[] }) {
  const scroller = useRef<HTMLDivElement>(null)
  const points = entries.map((entry) => ({
    entry,
    value: entry.kind === 'recorded' ? known(entry.realizedProfit) : null,
  }))
  const { position, ticks, zero } = profitChartScale(points.map(({ value }) => value))
  useEffect(() => {
    const element = scroller.current
    if (element) element.scrollLeft = element.scrollWidth
  }, [entries.length])
  return (
    <div className="mt-3 flex min-w-0 gap-2">
      <div aria-hidden="true" className="relative mt-6 h-52 w-14 shrink-0">
        {ticks.map((tick) => (
          <span key={String(tick)} style={{ bottom: `${position(tick)}%` }} className={`absolute right-0 translate-y-1/2 whitespace-nowrap tabular-nums ${SMALL}`}>
            {AXIS_NUMBER.format(Number(tick) / 100)}
          </span>
        ))}
      </div>
      <div
        ref={scroller}
        tabIndex={0}
        role="group"
        aria-label="Gráfico do lucro por mês. Role para os lados para ver todos os meses. A lista abaixo traz os mesmos valores."
        className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden pt-6 pb-12 focus-visible:outline-2 focus-visible:outline-[var(--hm-focus-ring)]"
      >
        <div className="relative flex h-52 border-l border-[var(--hm-border-strong)]" style={{ minWidth: `${points.length * COLUMN_WIDTH}px` }}>
          {ticks.map((tick) => (
            <div aria-hidden="true" key={String(tick)} style={{ bottom: `${position(tick)}%` }} className={`absolute inset-x-0 border-t ${tick === 0n ? 'border-[var(--hm-control-border)]' : 'border-[var(--hm-border-strong)]'}`} />
          ))}
          {points.map(({ entry, value }) => {
            const at = value === null ? zero : position(value)
            const partial = entry.kind === 'recorded' && entry.realizedProfit.status !== 'available'
            return (
              <div aria-hidden="true" key={entry.competenceKey} data-month={entry.competenceKey} style={{ width: COLUMN_WIDTH }} className="relative shrink-0">
                {value === null ? (
                  <span style={{ bottom: `${zero}%` }} className={`absolute inset-x-0 text-center ${SMALL}`}>{entry.kind === 'blocked' ? 'Conflito' : '—'}</span>
                ) : (
                  <>
                    <span style={{ bottom: `${Math.max(at, zero)}%` }} className={`absolute inset-x-0 mb-1 text-center font-semibold tabular-nums ${SMALL} ${value < 0n ? '!text-[var(--hm-risk)]' : ''}`}>
                      {BAR_VALUE.format(Number(value) / 100)}
                    </span>
                    <div
                      style={{ height: `${Math.abs(at - zero)}%`, bottom: `${Math.min(at, zero)}%` }}
                      className={`absolute inset-x-[22%] min-h-px rounded-sm ${entry.inProgress ? 'bg-[var(--hm-action)]' : value < 0n ? 'bg-[var(--hm-risk)]' : 'bg-[var(--hm-chart-bar)]'} ${partial ? 'hm-home-partial' : ''}`}
                    />
                  </>
                )}
                <span className={`absolute top-full mt-2 block w-full text-center text-[11px] leading-tight text-[var(--hm-text-muted)]`}>
                  {monthLabel(entry.competenceKey)}{partial && value !== null ? '*' : ''}
                  {entry.inProgress ? <span className="block whitespace-nowrap">em andamento</span> : null}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function Totals({ report }: { readonly report: Bi04MonthlyProfitReport }) {
  const { totals, entries } = report
  if (!totals) return null
  const empty = entries.filter(({ kind }) => kind === 'empty').length
  const notes = [
    totals.partialCount > 0 ? `Parcial: falta custo em ${counted(totals.partialCount, 'mês', 'meses')}` : null,
    totals.blockedCount > 0 ? `${counted(totals.blockedCount, 'mês', 'meses')} com conflito fora do total` : null,
    empty > 0 ? `${counted(empty, 'mês', 'meses')} sem registro` : null,
  ].filter(Boolean)
  return (
    <section aria-label="Total do período" className="flex min-w-0 flex-col gap-1 border-t border-[var(--hm-border-strong)] pt-3">
      <p className="text-sm font-semibold">
        Total em {counted(totals.monthCount, 'mês', 'meses')}
      </p>
      <dl className="grid min-w-0 grid-cols-3 gap-x-3 gap-y-1 text-sm">
        <div><dt className={SMALL}>Vendido</dt><dd className="font-semibold tabular-nums break-words">{formatBrlCents(totals.netRevenue)}</dd></div>
        <div><dt className={SMALL}>Custo</dt><dd className="font-semibold tabular-nums break-words">{formatBrlCents(totals.recognizedCost)}</dd></div>
        <div>
          <dt className={SMALL}>Lucro</dt>
          <dd className={`font-semibold tabular-nums break-words ${totals.realizedProfit < 0n ? 'text-[var(--hm-risk)]' : ''}`}>{formatBrlCents(totals.realizedProfit)}</dd>
        </div>
      </dl>
      {notes.length > 0 ? <p className={SMALL}>{notes.join(' · ')}</p> : null}
    </section>
  )
}

/** Mesma tabela no desktop e no celular; o desenho compacto do celular está em monthlyProfit.css. */
function MonthList({ rows }: { readonly rows: readonly Bi04MonthlyProfitEntry[] }) {
  return (
    <div className="hm-table-container hm-profit overflow-x-auto">
      <table className="hm-table" role="table" aria-label="Lucro por mês, do mais recente ao mais antigo">
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">Mês</th>
            <th scope="col" role="columnheader" data-numeric="true">Vendido</th>
            <th scope="col" role="columnheader" data-numeric="true">Custo</th>
            <th scope="col" role="columnheader" data-numeric="true">Lucro</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((entry) => {
            const profit = known(entry.realizedProfit)
            const negative = entry.kind === 'recorded' && profit !== null && profit < 0n
            return (
              <tr key={entry.competenceKey} role="row" data-kind={entry.kind}>
                <td role="cell" data-label="Mês" className="hm-profit-month">
                  <span className="hm-profit-name">{monthLabelLong(entry.competenceKey)}</span>
                  <span className="hm-profit-notes">
                    {entryNotes(entry).map((note) => <span key={note} className="hm-profit-note">{note}</span>)}
                  </span>
                </td>
                <td role="cell" data-label="Vendido" data-numeric="true" className="hm-profit-sold">
                  {entry.kind === 'recorded' ? formatBrlCents(known(entry.netRevenue) ?? 0n) : '—'}
                </td>
                <td role="cell" data-label="Custo" data-numeric="true" className="hm-profit-cost">
                  {plainMoney(entry.recognizedCost, entry.kind)}
                </td>
                <td role="cell" data-label="Lucro" data-numeric="true" className="hm-profit-lucro">
                  <span className={negative ? 'hm-profit-negative' : undefined}>{plainMoney(entry.realizedProfit, entry.kind)}</span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function MonthlyProfitCard({ state, onRetry }: { readonly state: MonthlyProfitState; readonly onRetry: () => void }) {
  const id = useId()
  const [all, setAll] = useState(false)
  if (state.status === 'unsupported') return null
  const title = <h2 id={id} className={HOME_TITLE}>Lucro por mês</h2>
  if (state.status === 'loading') {
    return (
      <section className={HOME_CARD} aria-labelledby={id}>
        {title}
        <p role="status" className={SMALL}>Carregando o lucro de todos os meses…</p>
      </section>
    )
  }
  if (state.status === 'error' || state.status === 'no_opening') {
    return (
      <section className={HOME_CARD} aria-labelledby={id}>
        {title}
        <p role="status" className="text-sm break-words">
          {state.status === 'error'
            ? 'Não foi possível ler o lucro de todos os meses. O gráfico em "Ver análises do negócio" mostra só o que o app registrou.'
            : 'Para ver o lucro de cada mês desde o primeiro, confirme a abertura em Importação. Por enquanto, o gráfico em "Ver análises do negócio" mostra só o que o app registrou.'}
        </p>
        <div><button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>Tentar novamente</button></div>
      </section>
    )
  }
  const { report } = state
  const { entries } = report
  if (entries.length === 0) {
    return (
      <section className={HOME_CARD} aria-labelledby={id}>
        {title}
        <p className="text-sm">Nenhuma venda registrada ainda, nem na planilha nem no app.</p>
      </section>
    )
  }
  const recent = [...entries].reverse()
  const rows = all ? recent : recent.slice(0, VISIBLE_ROWS)
  return (
    <section className={HOME_CARD} aria-labelledby={id} aria-busy={state.refreshing}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {title}
        <span className={SMALL}>{monthLabelLong(entries[0]!.competenceKey)} até {monthLabelLong(report.currentMonth)}</span>
      </div>
      <p className={SMALL}>Soma as planilhas importadas e o app, sem contar a mesma venda duas vezes. Lucro pela data da venda.</p>
      <Bars entries={entries} />
      <MonthList rows={rows} />
      {entries.length > VISIBLE_ROWS ? (
        <div>
          <button type="button" className={SECONDARY_BUTTON} aria-expanded={all} onClick={() => setAll((previous) => !previous)}>
            {all ? `Ver só os ${VISIBLE_ROWS} mais recentes` : `Ver todos os ${entries.length} meses`}
          </button>
        </div>
      ) : null}
      <Totals report={report} />
    </section>
  )
}
