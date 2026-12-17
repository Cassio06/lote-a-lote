import { useEffect, useId, useRef, useState } from 'react'
import { linkedSalesWarning, type HomeProfitMonth, type LotProfitReport, type CompetenceMonthKey } from '../../analytics'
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

function known(metric: HomeProfitMonth['profit']): bigint | null {
  return metric.status === 'available' ? metric.value : metric.status === 'partial' ? metric.knownValue : null
}

function counted(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

function plainMoney(metric: HomeProfitMonth['profit'], kind: HomeProfitMonth['kind']): string {
  if (kind !== 'recorded') return '—'
  const value = known(metric)
  if (value === null) return 'Sem custo'
  return `${formatBrlCents(value)}${metric.status === 'partial' ? ' (parcial)' : ''}`
}

/** Frase curta de cada mês; o que não é regra do mês fica de fora. */
function entryNotes(entry: HomeProfitMonth): string[] {
  const notes: string[] = []
  if (entry.kind === 'empty') notes.push('Sem registro')
  if (entry.kind === 'blocked') notes.push('Conflito entre a planilha e o app: fora do total. Confira em Importação, Vendas ou Financeiro.')
  if (entry.inProgress) notes.push('Em andamento')
  if (entry.source === 'mixed' && entry.kind !== 'blocked') notes.push('Soma a planilha e o app')
  if (entry.kind === 'recorded') notes.push(...entry.notes)
  return notes
}

function Bars({ entries }: { readonly entries: readonly HomeProfitMonth[] }) {
  const scroller = useRef<HTMLDivElement>(null)
  const points = entries.map((entry) => ({
    entry,
    value: entry.kind === 'recorded' ? known(entry.profit) : null,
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
            {AXIS_NUMBER.format(`${tick}e-2` as `${number}`)}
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
            const partial = entry.kind === 'recorded' && entry.profit.status !== 'available'
            return (
              <div role="img" aria-label={`${monthLabelLong(entry.competenceKey)}: ${plainMoney(entry.profit, entry.kind)} ${entryNotes(entry).join(' ')}`} key={entry.competenceKey} data-month={entry.competenceKey} style={{ width: COLUMN_WIDTH }} className="relative shrink-0">
                {value === null ? (
                  <span style={{ bottom: `${zero}%` }} className={`absolute inset-x-0 text-center ${SMALL}`}>{entry.kind === 'blocked' ? 'Conflito' : '—'}</span>
                ) : (
                  <>
                    <span style={{ bottom: `${Math.max(at, zero)}%` }} className={`absolute inset-x-0 mb-1 text-center font-semibold tabular-nums ${SMALL} ${value < 0n ? '!text-[var(--hm-risk)]' : ''}`}>
                      {BAR_VALUE.format(`${value}e-2` as `${number}`)}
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

function Totals({ entries, linked }: { readonly entries: readonly HomeProfitMonth[]; readonly linked: number }) {
  const recorded = entries.filter(entry => entry.kind === 'recorded')
  const partial = recorded.filter(entry => entry.profit.status !== 'available').length
  const values = recorded.flatMap(entry => known(entry.profit) ?? [])
  const total = values.reduce((sum, value) => sum + value, 0n)
  const blocked = entries.filter(entry => entry.kind === 'blocked').length
  const empty = entries.length - recorded.length - blocked
  const notes = [
    linked ? linkedSalesWarning(linked) : null,
    partial > 0 ? `Parcial · dados incompletos em ${counted(partial, 'mês', 'meses')}` : null,
    blocked > 0 ? `${counted(blocked, 'mês', 'meses')} com conflito fora do total` : null,
    empty > 0 ? `${counted(empty, 'mês', 'meses')} sem registro` : null,
  ].filter(Boolean)
  return (
    <section aria-label="Total do período" className="flex min-w-0 flex-col gap-1 border-t border-[var(--hm-border-strong)] pt-3">
      <p className="text-sm font-semibold">Total em {counted(recorded.length, 'mês', 'meses')}</p>
      <dl className="flex flex-wrap justify-between gap-2 text-sm">
        <dt>Lucro</dt>
        <dd className={`break-words font-semibold tabular-nums ${total < 0n ? 'text-[var(--hm-risk)]' : ''}`}>
          {values.length ? formatBrlCents(total) : 'Indisponível'}
        </dd>
      </dl>
      {notes.length > 0 ? <p className={SMALL}>{notes.join(' · ')}</p> : null}
    </section>
  )
}

function Warnings({ lots, onOpenLots }: { lots: LotProfitReport; onOpenLots: () => void }) {
  return <>
    {lots.excludedCount > 0 && (
      <div className="hm-badge-attention flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 text-sm">
        <p>{counted(lots.excludedCount, 'lote ou peça', 'lotes ou peças')} fora da conta por falta de valor</p>
        <button type="button" className="min-h-11 cursor-pointer font-semibold underline" onClick={onOpenLots}>Ver aquisições</button>
      </div>
    )}
    {lots.entries.map(entry => {
      if (!entry.closedOn || entry.closedLossCents === null) return null
      const name = entry.kind === 'acquisition' && !/^lote\b/i.test(entry.title) ? `Lote ${entry.title}` : entry.title
      const loss = formatBrlCents(entry.closedLossCents)
      return <p key={entry.id} className="break-words text-sm">
        {entry.closedLossDeducted
          ? `${name} encerrou com prejuízo de ${loss}, descontado do lucro de ${monthLabelLong(entry.closedOn.slice(0, 7) as CompetenceMonthKey)}.`
          : `${name} pode ter encerrado com prejuízo de ${loss}. Faltam dados para confirmar, e o valor não foi descontado.`}
      </p>
    })}
  </>
}

/** Mesma tabela no desktop e no celular; o desenho compacto do celular está em monthlyProfit.css. */
function MonthList({ rows }: { readonly rows: readonly HomeProfitMonth[] }) {
  return (
    <div className="hm-table-container hm-profit overflow-x-auto">
      <table className="hm-table" role="table" aria-label="Lucro por mês, do mais recente ao mais antigo">
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">Mês</th>
            <th scope="col" role="columnheader" data-numeric="true">Lucro</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((entry) => {
            const profit = known(entry.profit)
            const negative = entry.kind === 'recorded' && profit !== null && profit < 0n
            return (
              <tr key={entry.competenceKey} role="row" data-kind={entry.kind}>
                <td role="cell" data-label="Mês" className="hm-profit-month">
                  <span className="hm-profit-name">{monthLabelLong(entry.competenceKey)}</span>
                  <span className="hm-profit-notes">
                    {entryNotes(entry).map((note) => <span key={note} className="hm-profit-note">{note}</span>)}
                  </span>
                </td>
                <td role="cell" data-label="Lucro" data-numeric="true" className="hm-profit-lucro">
                  <span className={negative ? 'hm-profit-negative' : undefined}>{plainMoney(entry.profit, entry.kind)}</span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function MonthlyProfitCard({ state, entries, lots, onOpenLots, onRetry }: {
  readonly state: MonthlyProfitState
  readonly entries: readonly HomeProfitMonth[] | null
  readonly lots: LotProfitReport | null
  readonly onOpenLots: () => void
  readonly onRetry: () => void
}) {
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
  if (!entries || !lots) {
    return (
      <section className={HOME_CARD} aria-labelledby={id}>
        {title}
        <p role="status" className="text-sm break-words">Indisponível. Não foi possível ler o lucro de todos os meses.</p>
        <div><button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>Tentar novamente</button></div>
      </section>
    )
  }
  const warnings = <Warnings lots={lots} onOpenLots={onOpenLots} />
  const openingNote = state.status === 'no_opening' && (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className={SMALL}>Só os lotes do app entram enquanto a abertura não for confirmada.</p>
      <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>Tentar novamente</button>
    </div>
  )
  if (entries.length === 0) {
    return (
      <section className={HOME_CARD} aria-labelledby={id}>
        {title}
        {openingNote}
        <p className="text-sm">Nenhuma venda registrada ainda na série mensal.</p>
        {warnings}
      </section>
    )
  }
  // O caixa de uma venda vinculada pode voltar em outro mês.
  const linked = state.status === 'ready'
    ? state.report.entries.reduce((sum, entry) => sum + entry.evaluation.deduplicatedLinkedCount, 0)
    : 0
  const recent = [...entries].reverse()
  const rows = all ? recent : recent.slice(0, VISIBLE_ROWS)
  return (
    <section className={HOME_CARD} aria-labelledby={id} aria-busy={state.status === 'ready' && state.refreshing}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {title}
        <span className={SMALL}>{monthLabelLong(entries[0]!.competenceKey)} até {monthLabelLong(entries.at(-1)!.competenceKey)}</span>
      </div>
      <p className={SMALL}>Um lote só entra no lucro depois que o valor dele voltar. Meses da planilha mantêm o lucro registrado nela.</p>
      {openingNote}
      {warnings}
      <Bars entries={entries} />
      <MonthList rows={rows} />
      {entries.length > VISIBLE_ROWS ? (
        <div>
          <button type="button" className={SECONDARY_BUTTON} aria-expanded={all} onClick={() => setAll((previous) => !previous)}>
            {all ? `Ver só os ${VISIBLE_ROWS} mais recentes` : `Ver todos os ${entries.length} meses`}
          </button>
        </div>
      ) : null}
      <Totals entries={entries} linked={linked} />
    </section>
  )
}
