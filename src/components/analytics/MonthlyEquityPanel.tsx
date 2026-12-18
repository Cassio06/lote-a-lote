import { useEffect, useState } from 'react'
import { formatIsoDatePtBr } from '../../domain/acquisitions'
import { cents, money } from '../../finance/incomeStatement'
import {
  equityRange, explainedLines, gapMessages, yearPoints,
  type EquityMonth, type MonthlyEquity, type MonthlyEquityReader, type ValuedEquityMonth,
} from '../../finance/monthlyEquity'
import type { SaleResult } from '../../sales/types'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'

const label = FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'
const card = 'hm-surface-subtle min-w-0 rounded-xl p-3.5'
const muted = 'text-sm text-[var(--hm-text-secondary)]'

const PARCELS = [
  ['availableCashCents', 'Dinheiro disponível'],
  ['reservesCents', 'Reservas (caixinhas e imposto)'],
  ['stockCents', 'Estoque pelo custo'],
  ['receivablesCents', 'A receber'],
  ['payablesCents', '(−) A pagar'],
  ['depositsCents', '(−) Sinais de reserva a devolver'],
] as const
const MOVEMENTS = [
  ['resultCents', 'Resultado do mês'],
  ['contributionsCents', 'Aportes'],
  ['cashWithdrawalsCents', 'Retiradas em dinheiro'],
  ['productWithdrawalsCents', 'Retiradas em produto'],
] as const

const longMonth = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const shortMonth = new Intl.DateTimeFormat('pt-BR', { month: 'short', timeZone: 'UTC' })
const utc = (month: string) => new Date(month + 'T00:00:00Z')
const monthName = (month: string) => longMonth.format(utc(month))
const barLabel = (month: string) => `${shortMonth.format(utc(month)).replace('.', '')}/${month.slice(0, 4)}`
const signed = (value: string | bigint) => (BigInt(value) > 0n ? '+' : '') + money(value)

export function MonthlyEquityPanel({ companyId, today, query, onSessionExpired }: {
  companyId: string
  today: string
  query: MonthlyEquityReader
  onSessionExpired?: (message?: string) => void
}) {
  const [result, setResult] = useState<SaleResult<MonthlyEquity> | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    const { from, to } = equityRange(today)
    query(companyId, from, to).then(response => {
      if (!active) return
      if (!response.ok && response.code === 'session_expired') onSessionExpired?.(response.message)
      setResult(response)
    })
    return () => { active = false }
  }, [attempt, companyId, onSessionExpired, query, today])

  return (
    <section aria-labelledby="monthly-equity-title" className="hm-surface flex min-w-0 flex-col gap-4 rounded-xl p-3 sm:p-4">
      <div>
        <h2 id="monthly-equity-title" className="text-lg font-bold">Patrimônio</h2>
        <p className={muted}>Quanto a empresa tinha no fim de cada mês, contando o estoque pelo custo.</p>
        <p className={muted}>Passar dinheiro para a reserva não muda o patrimônio.</p>
      </div>
      {!result && <p role="status">Calculando o patrimônio…</p>}
      {result && !result.ok && <div className="flex flex-wrap items-center gap-2">
        <p role="alert">{result.message}</p>
        <button type="button" className={SECONDARY_BUTTON}
          onClick={() => { setResult(null); setAttempt(attempt + 1) }}>Tentar novamente</button>
      </div>}
      {result?.ok && <History report={result.data} />}
    </section>
  )
}

function History({ report }: { report: MonthlyEquity }) {
  const [mode, setMode] = useState<'month' | 'year'>('month')
  const [month, setMonth] = useState(report.businessDate.slice(0, 7))
  const points = yearPoints(report.months)
  const [year, setYear] = useState(report.businessDate.slice(0, 4))

  if (!report.cutoffDate) {
    return <p className={card}>
      Confirme o saldo inicial para acompanhar o patrimônio. Antes da data de corte não há histórico.
    </p>
  }
  const chosen = report.months.find(item => item.month === month + '-01')
  const yearIndex = points.findIndex(item => item.month.startsWith(year))
  const point = mode === 'year' ? points[yearIndex]
    : chosen?.status === 'available' ? chosen : undefined

  return <>
    <div className="flex min-w-0 flex-wrap items-end gap-3">
      <label className={label}>Ver por
        <select className={FIELD} value={mode} onChange={event => setMode(event.target.value as 'month' | 'year')}>
          <option value="month">Mês</option><option value="year">Ano</option>
        </select>
      </label>
      {mode === 'month'
        ? <label className={label}>Mês
            <input className={FIELD} type="month" min={report.cutoffDate.slice(0, 7)}
              max={report.businessDate.slice(0, 7)} value={month}
              onChange={event => { if (event.target.value) setMonth(event.target.value) }} />
          </label>
        : <label className={label}>Ano
            <select className={FIELD} value={year} onChange={event => setYear(event.target.value)}>
              {points.map(item => <option key={item.month} value={item.month.slice(0, 4)}>{item.month.slice(0, 4)}</option>)}
            </select>
          </label>}
    </div>
    {point ? <Position point={point} report={report} mode={mode} previousYear={points[yearIndex - 1]} />
      : <p className={card}>
          {chosen?.status === 'before_cutoff'
            ? `Antes de ${formatIsoDatePtBr(report.cutoffDate)} não há histórico.`
            : 'Não há valores para este período.'}
        </p>}
    {mode === 'month'
      ? <Bars title="Patrimônio nos últimos 12 meses" name={item => barLabel(item.month)}
          points={lastTwelve(report.months, month)} />
      : <Bars title="Patrimônio por ano" name={item => item.month.startsWith(report.businessDate.slice(0, 4))
          ? `${item.month.slice(0, 4)} (até agora)` : item.month.slice(0, 4)} points={points} />}
  </>
}

function lastTwelve(months: readonly EquityMonth[], month: string) {
  return months.filter(item => item.month <= month + '-01').slice(-12)
    .filter((item): item is ValuedEquityMonth => item.status === 'available')
}

function Position({ point, report, mode, previousYear }: {
  point: ValuedEquityMonth
  report: MonthlyEquity
  mode: 'month' | 'year'
  previousYear?: ValuedEquityMonth
}) {
  const change = mode === 'month' ? point.changeCents
    : point.equityCents !== null && previousYear?.equityCents != null
      ? String(cents(point.equityCents) - cents(previousYear.equityCents)) : null
  const gaps = gapMessages(point)
  const explained = explainedLines(point)
  const unexplained = point.unexplainedCents === null ? null : cents(point.unexplainedCents)

  return <>
    <div role="group" aria-label="Patrimônio líquido" className={card}>
      <p className={muted}>Patrimônio líquido em {monthName(point.month)}</p>
      <p className="text-2xl font-bold break-words tabular-nums">
        {point.equityCents === null ? 'Total incompleto' : money(point.equityCents)}
      </p>
      {change !== null && <p className="text-sm font-semibold break-words tabular-nums">
        {mode === 'month' ? 'No mês' : 'No ano'}: {signed(change)}
      </p>}
      <p className={muted}>
        {point.asOfDate === report.businessDate
          ? `Até hoje, ${formatIsoDatePtBr(point.asOfDate)}`
          : `Posição em ${formatIsoDatePtBr(point.asOfDate)}`}
      </p>
    </div>
    {gaps.length > 0 && <div role="note" className="hm-badge-attention rounded-xl p-3 text-sm">
      <p className="font-semibold">Atenção</p>
      <ul className="mt-1 flex flex-col gap-1">{gaps.map(text => <li key={text}>{text}</li>)}</ul>
    </div>}
    <Table caption="Como o total é formado" rows={[
      ...PARCELS.map(([key, name]) => [name, point[key]] as const),
      ['Patrimônio líquido', point.equityCents] as const,
    ]} />
    {mode === 'month' && <>
      <Table caption="O que aconteceu no mês" rows={MOVEMENTS.map(([key, name]) => [name, point[key]] as const)} />
      {point.changeCents === null || unexplained === null
        ? <p className={muted}>
            {report.months.some(item => item.status === 'available' && item.month < point.month)
              || report.cutoffDate! < point.month
              ? 'Ainda não dá para conferir a variação deste mês.'
              : 'Não há mês anterior para comparar.'}
          </p>
        : <div className="flex min-w-0 flex-col gap-2">
            {unexplained === 0n
              ? <p className={muted}>
                  A conta fecha: a variação é o resultado, mais os aportes, menos as retiradas
                  {explained.length > 0 ? ' e o que está listado abaixo' : ''}.
                </p>
              : <p role="note" className="hm-badge-attention rounded-xl p-3 text-sm font-semibold">
                  Diferença sem explicação: <span className="whitespace-nowrap">{money(unexplained)}</span>. A variação do patrimônio não bate com o
                  resultado, os aportes e as retiradas do mês. Confira os lançamentos.
                </p>}
            {explained.length > 0 && <ul aria-label="Diferenças explicadas" className="flex flex-col gap-1 text-sm">
              {explained.map(line => <li key={line.label} className="break-words">{line.label}: <span className="whitespace-nowrap">{signed(line.cents)}</span></li>)}
            </ul>}
          </div>}
    </>}
  </>
}

function Table({ caption, rows }: { caption: string; rows: readonly (readonly [string, string | null])[] }) {
  return (
    <table className="w-full min-w-0 text-sm">
      <caption className="pb-1 text-left font-semibold">{caption}</caption>
      <tbody className="divide-y divide-[var(--hm-border)]">
        {rows.map(([name, value]) => <tr key={name} className={name === 'Patrimônio líquido' ? 'font-bold' : ''}>
          <th scope="row" className="py-2 pr-3 text-left font-[inherit]">{name}</th>
          <td className="py-2 text-right tabular-nums">{value === null ? 'Não calculado' : money(value)}</td>
        </tr>)}
      </tbody>
    </table>
  )
}

/** Uma série só: barras horizontais com o valor escrito, sem rolagem em 320 px. */
function Bars({ title, points, name }: {
  title: string
  points: readonly ValuedEquityMonth[]
  name: (point: ValuedEquityMonth) => string
}) {
  if (points.length === 0) return null
  const size = (value: bigint) => (value < 0n ? -value : value)
  const max = points.reduce((top, point) => {
    const value = point.equityCents === null ? 0n : size(cents(point.equityCents))
    return value > top ? value : top
  }, 0n)
  return (
    <div className={card}>
      <h3 className="font-semibold">{title}</h3>
      <ul aria-label={title} className="mt-3 flex flex-col gap-2">
        {points.map(point => {
          const value = point.equityCents === null ? null : cents(point.equityCents)
          const width = value === null || max === 0n ? 0 : Math.max(1, Number((size(value) * 1000n) / max) / 10)
          return <li key={point.month} className="min-w-0">
            <p className="flex flex-wrap justify-between gap-x-3 text-xs">
              <span>{name(point)}</span>
              <span className="tabular-nums">{value === null ? 'Total incompleto' : money(value)}</span>
            </p>
            <span aria-hidden="true" className="mt-1 block h-2 rounded-r-sm"
              style={{ width: width + '%', background: value !== null && value < 0n ? '#d95926' : '#3987e5' }} />
          </li>
        })}
      </ul>
    </div>
  )
}
