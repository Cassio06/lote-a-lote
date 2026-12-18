import { useEffect, useState, type FormEvent } from 'react'
import {
  cents, compareCents, gapMessages, marginLabel, money, periodFor, sumMonths, topExpenses,
} from '../../finance/incomeStatement'
import type {
  IncomeStatement, IncomeStatementMonth, IncomeStatementReader, MoneyKey, PeriodMode,
} from '../../finance/incomeStatement'
import type { SaleResult } from '../../sales/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'

const label = FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'
const card = 'hm-surface-subtle min-w-0 rounded-xl p-3.5'
const muted = 'text-sm text-[var(--hm-text-secondary)]'
const duplicateChargeWarning = 'Taxa ou frete lançado na venda e também como despesa? Confira para não contar duas vezes.'

/** `total` marca subtotais; `optional` só aparece quando há valor no período ou no anterior. */
const LINES: readonly { key: MoneyKey; name: string; total?: true; optional?: true }[] = [
  { key: 'grossCents', name: 'Receita bruta' },
  { key: 'deductionsCents', name: 'Cancelamentos e descontos' },
  { key: 'netRevenueCents', name: 'Receita líquida', total: true },
  { key: 'cogsCents', name: 'Custo das mercadorias vendidas' },
  { key: 'grossProfitCents', name: 'Lucro bruto', total: true },
  { key: 'feesCents', name: 'Taxas de pagamento' },
  { key: 'freightCents', name: 'Fretes' },
  { key: 'taxesCents', name: 'Impostos' },
  { key: 'accountantCents', name: 'Contador e banco' },
  { key: 'maintenanceCents', name: 'Garantias e manutenção' },
  { key: 'otherCents', name: 'Outras despesas' },
  { key: 'inventoryLossCents', name: 'Perdas de estoque', optional: true },
  { key: 'writeOffCents', name: 'Dívidas perdoadas do saldo inicial', optional: true },
]
const DEDUCTED: readonly MoneyKey[] = [
  'deductionsCents', 'cogsCents', 'feesCents', 'freightCents', 'taxesCents', 'accountantCents',
  'maintenanceCents', 'otherCents', 'inventoryLossCents', 'writeOffCents',
]
const EXPENSES: readonly MoneyKey[] = DEDUCTED.slice(2)
const SERIES = [
  { name: 'Receita', color: '#199e70', value: (m: IncomeStatementMonth) => cents(m.netRevenueCents) },
  { name: 'Custo', color: '#3987e5', value: (m: IncomeStatementMonth) => cents(m.cogsCents) },
  { name: 'Despesas', color: '#d95926', value: (m: IncomeStatementMonth) => EXPENSES.reduce((sum, key) => sum + cents(m[key]), 0n) },
]

const monthFormat = (style: 'long' | 'short') =>
  new Intl.DateTimeFormat('pt-BR', { month: style, year: 'numeric', timeZone: 'UTC' })
const longMonth = monthFormat('long')
const shortMonth = monthFormat('short')
const monthName = (month: string, format = longMonth) => format.format(new Date(month + 'T00:00:00Z'))

function periodName([first, last]: [string, string], mode: PeriodMode) {
  if (mode === 'month') return monthName(first)
  if (first === last) return monthName(first)
  return `${monthName(first).split(' ')[0]} a ${monthName(last)}`
}

function signedMoney(value: bigint) {
  return (value > 0n ? '+' : '') + money(value)
}

export function IncomeStatementPanel({ companyId, today, initialMonth = today.slice(0, 7), query, onSessionExpired }: {
  companyId: string
  today: string
  initialMonth?: string
  query: IncomeStatementReader
  onSessionExpired?: (message?: string) => void
}) {
  const [draftMode, setDraftMode] = useState<PeriodMode>('month')
  const [selection, setSelection] = useState(() => ({ mode: 'month' as PeriodMode, value: initialMonth }))
  const [result, setResult] = useState<SaleResult<IncomeStatement> | null>(null)
  const period = periodFor(selection.mode, selection.value, today)

  useEffect(() => {
    let active = true
    const { from, to } = periodFor(selection.mode, selection.value, today)
    query(companyId, from, to).then(response => {
      if (!active) return
      if (!response.ok && response.code === 'session_expired') onSessionExpired?.(response.message)
      setResult(response)
    })
    return () => { active = false }
  }, [companyId, onSessionExpired, query, selection, today])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = String(new FormData(event.currentTarget).get('value') ?? '')
    setResult(null)
    setSelection({ mode: draftMode, value })
  }

  return (
    <section aria-labelledby="income-statement-title" className="hm-surface flex min-w-0 flex-col gap-4 rounded-xl p-3 sm:p-4">
      <div>
        <h2 id="income-statement-title" className="text-lg font-bold">Resultado do mês</h2>
        <p className={muted}>
          De onde veio e para onde foi o lucro, pelo mês da venda e da despesa. Não é o saldo do caixa.
        </p>
      </div>
      <form onSubmit={submit} className="flex min-w-0 flex-wrap items-end gap-3">
        <label className={label}>Ver por
          <select className={FIELD} value={draftMode} onChange={event => setDraftMode(event.target.value as PeriodMode)}>
            <option value="month">Mês</option><option value="year">Ano</option>
          </select>
        </label>
        {draftMode === 'month'
          ? <label className={label}>Mês
              <input key="month" className={FIELD} name="value" type="month" min="2000-01" max={today.slice(0, 7)}
                defaultValue={initialMonth} required />
            </label>
          : <label className={label}>Ano
              <input key="year" className={FIELD + ' w-32'} name="value" type="number" min="2000" max={today.slice(0, 4)}
                defaultValue={today.slice(0, 4)} required />
            </label>}
        <button type="submit" className={PRIMARY_BUTTON}>Consultar</button>
      </form>
      {!result && <p role="status">Calculando o resultado…</p>}
      {result && !result.ok && <div className="flex flex-wrap items-center gap-2">
        <p role="alert">{result.message}</p>
        <button type="button" className={SECONDARY_BUTTON}
          onClick={() => { setResult(null); setSelection({ ...selection }) }}>Tentar novamente</button>
      </div>}
      {result?.ok && <Statement months={result.data.months} period={period} mode={selection.mode} />}
    </section>
  )
}

function Statement({ months, period, mode }: {
  months: IncomeStatementMonth[]
  period: ReturnType<typeof periodFor>
  mode: PeriodMode
}) {
  const within = ([first, last]: [string, string]) => sumMonths(months.filter(m => m.month >= first && m.month <= last))
  const currentMonths = months.filter(m => m.month >= period.current[0] && m.month <= period.current[1])
  const current = sumMonths(currentMonths)
  const previous = within(period.previous)
  const empty = LINES.every(({ key }) => cents(current[key]) === 0n)
  const gaps = gapMessages(current)
  const previousHasGaps = gapMessages(previous).length > 0
  const top = topExpenses(current)
  const lines = [
    ...LINES.filter(item => !item.optional || cents(current[item.key]) !== 0n || cents(previous[item.key]) !== 0n),
    { key: 'resultCents' as const, name: mode === 'month' ? 'Resultado do mês' : 'Resultado do ano', total: true as const },
  ]

  return <>
    <p className="text-sm font-semibold">{periodName(period.current, mode)}</p>
    {gaps.length > 0 && <div role="note" className="hm-badge-attention rounded-xl p-3 text-sm">
      <p className="font-semibold">Atenção</p>
      <ul className="mt-1 flex flex-col gap-1">{gaps.map(text => <li key={text}>{text}</li>)}</ul>
    </div>}
    {empty ? <p className={card}>Nenhuma venda ou despesa neste período.</p> : <>
      <div>
        <p className={muted}>Comparado com {periodName(period.previous, mode)}.</p>
        {previousHasGaps && <p className={muted}>O período anterior também tem informações faltando.</p>}
      </div>
      <ul className="flex min-w-0 flex-col divide-y divide-[var(--hm-border)]">
        {lines.map(({ key, name, total }) => {
          const change = compareCents(current[key], previous[key])
          const warn = (key === 'feesCents' || key === 'freightCents') && currentMonths.some(month => {
            const general = cents(month.generalCharges?.[key] ?? '0')
            return general > 0n && cents(month[key]) > general
          })
          return <li key={key} aria-label={name} className={`min-w-0 py-2 ${total ? 'font-bold' : ''}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="min-w-0 break-words">
                {DEDUCTED.includes(key) ? '(−) ' : total ? '= ' : ''}{name}
              </span>
              <span className="tabular-nums">{money(current[key])}</span>
            </div>
            <p className="text-xs font-normal break-words text-[var(--hm-text-secondary)] tabular-nums">
              Antes: {money(previous[key])} · Diferença: {signedMoney(change.difference)} ({change.percent ?? 'sem base para %'})
            </p>
            {warn && <p className="mt-1 break-words text-xs text-[var(--hm-attention)]">{duplicateChargeWarning}</p>}
          </li>
        })}
      </ul>
      <dl className="grid grid-cols-2 gap-2">
        {([['Margem bruta', 'grossProfitCents'], ['Margem líquida', 'resultCents']] as const).map(([name, key]) =>
          <div key={key} className={card}>
            <dt className={muted}>{name}</dt>
            <dd className="text-lg font-bold tabular-nums">{marginLabel(current[key], current.netRevenueCents)}</dd>
          </div>)}
      </dl>
      {top.length > 0 && <div className={card}>
        <h3 id="income-top-title" className="font-semibold">Principais componentes</h3>
        <ol aria-label="Maiores despesas" className="mt-2 flex flex-col gap-1 text-sm">
          {top.map(item => <li key={item.label} className="flex flex-wrap justify-between gap-x-3">
            <span className="min-w-0 break-words">{item.label}</span>
            <strong className="tabular-nums">{money(item.cents)}</strong>
          </li>)}
        </ol>
      </div>}
    </>}
    <Evolution months={months.filter(m => m.month <= period.current[1]).slice(-12)} />
  </>
}

/** Barras horizontais: cabem em 320 px sem rolagem. Os valores ficam escritos na lista abaixo. */
function Evolution({ months }: { months: IncomeStatementMonth[] }) {
  const max = months.reduce((top, month) =>
    SERIES.reduce((acc, series) => (series.value(month) > acc ? series.value(month) : acc), top), 0n)
  if (max === 0n) return null
  const width = (value: bigint) => (value > 0n ? Math.max(1, Number((value * 1000n) / max) / 10) : 0) + '%'
  return (
    <div className={card}>
      <h3 className="font-semibold">Receita, custo e despesas</h3>
      <ul aria-label="Cores do gráfico" className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {SERIES.map(series => <li key={series.name} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block size-3 rounded-sm" style={{ background: series.color }} />
          {series.name}
        </li>)}
      </ul>
      <ul aria-label="Últimos 12 meses" className="mt-3 flex flex-col gap-2">
        {months.map(month => {
          const text = SERIES.map(series => `${series.name} ${money(series.value(month))}`).join(' · ')
          return <li key={month.month} className="flex min-w-0 items-center gap-2" title={text}>
            <span className="w-16 shrink-0 text-xs">{monthName(month.month, shortMonth).replace('. de ', '/')}</span>
            <span aria-hidden="true" className="flex min-w-0 flex-1 flex-col gap-0.5">
              {SERIES.map(series => <span key={series.name} className="block h-1.5 rounded-r-sm"
                style={{ width: width(series.value(month)), background: series.color }} />)}
            </span>
            <span className="sr-only">{text}</span>
          </li>
        })}
      </ul>
      <details className="mt-2">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">Ver os valores</summary>
        <ul className="flex flex-col gap-2 text-xs tabular-nums">
          {months.map(month => <li key={month.month} className="break-words">
            <strong>{monthName(month.month)}</strong>
            {SERIES.map(series => <span key={series.name} className="block">{series.name}: {money(series.value(month))}</span>)}
          </li>)}
        </ul>
      </details>
    </div>
  )
}
