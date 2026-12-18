import { useEffect, useState, type FormEvent } from 'react'
import { formatIsoDatePtBr } from '../../domain/acquisitions'
import { shiftMonth } from '../../finance/expenses'
import type { SaleResult } from '../../sales/types'
import {
  formatWarrantyMoney, warrantyCostTypes,
  type WarrantyCostReport, type WarrantyCostReportReader, type WarrantyCostType, type WarrantyReportGroup,
} from '../../sales/warrantyCosts'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'

type Mode = 'month' | 'year' | 'custom'
type Period = { from: string; through: string }
const label = FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'
const card = 'hm-surface-subtle min-w-0 rounded-xl p-3.5'

function monthPeriod(month: string): Period {
  return { from: month + '-01', through: shiftMonth(month, 1, 0) }
}

function Breakdown({ title, rows, types = false }: { title: string; rows: WarrantyReportGroup[]; types?: boolean }) {
  return (
    <div className={card}>
      <h3 className="font-semibold">{title}</h3>
      {rows.length === 0 ? <p className="mt-2 text-sm">Nenhum custo no período.</p> :
        <ul className="mt-2 divide-y divide-[var(--hm-border)]">
          {rows.map(row => <li key={JSON.stringify([row.category, row.label])}
            className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2 text-sm">
            <div className="min-w-0 flex-1 basis-24 break-words">
              <span>{types ? warrantyCostTypes[row.label as WarrantyCostType] : row.label}</span>
              {row.category && <p className="text-[var(--hm-text-secondary)]">{row.category}</p>}
            </div>
            <strong className="tabular-nums">{formatWarrantyMoney(row.amountCents)}</strong>
          </li>)}
        </ul>}
    </div>
  )
}

export function WarrantyCostReportPanel({ companyId, today, query, onSessionExpired }: {
  companyId: string
  today: string
  query: WarrantyCostReportReader
  onSessionExpired?: (message?: string) => void
}) {
  const [mode, setMode] = useState<Mode>('month')
  const [period, setPeriod] = useState(() => monthPeriod(today.slice(0, 7)))
  const [result, setResult] = useState<SaleResult<WarrantyCostReport> | null>(null)

  useEffect(() => {
    let active = true
    query(companyId, period.from, period.through).then(response => {
      if (!active) return
      if (!response.ok && response.code === 'session_expired') onSessionExpired?.(response.message)
      setResult(response)
    })
    return () => { active = false }
  }, [companyId, onSessionExpired, period, query])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const year = String(fields.get('year') ?? '')
    const next = mode === 'month' ? monthPeriod(String(fields.get('month')))
      : mode === 'year' ? { from: year + '-01-01', through: year + '-12-31' }
        : { from: String(fields.get('from')), through: String(fields.get('through')) }
    if (next.from > next.through) {
      setResult({ ok: false, code: 'validation', message: 'A data final deve ser igual ou posterior à inicial.' })
      return
    }
    setResult(null)
    setPeriod(next)
  }

  const report = result?.ok ? result.data : null
  const figures = report && [
    ['Vendas com garantia', report.coveredSales],
    ['Atendimentos abertos', report.openedCases],
    ['Atendimentos encerrados', report.closedCases],
    ['Custo total', formatWarrantyMoney(report.totalCents)],
    ['Faturamento do período', formatWarrantyMoney(report.revenueCents)],
    ['Custo sobre o faturamento', report.costPercent === null ? 'Sem faturamento positivo'
      : new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 }).format(report.costPercent / 100)],
  ]
  return (
    <section aria-labelledby="warranty-report-title" className="hm-surface flex min-w-0 flex-col gap-4 rounded-xl p-3 sm:p-4">
      <div>
        <h2 id="warranty-report-title" className="text-lg font-bold">Custo das garantias</h2>
        <p className="text-sm text-[var(--hm-text-secondary)]">Vendas pela entrega e atendimentos pelas datas de abertura e encerramento.</p>
      </div>
      <form onSubmit={submit} className="flex min-w-0 flex-wrap items-end gap-3">
        <label className={label}>Período
          <select className={FIELD} value={mode} onChange={event => setMode(event.target.value as Mode)}>
            <option value="month">Mês</option><option value="year">Ano</option><option value="custom">Intervalo</option>
          </select>
        </label>
        {mode === 'month' && <label className={label}>Mês
          <input className={FIELD} name="month" type="month" min="1970-01" max={today.slice(0, 7)}
            defaultValue={today.slice(0, 7)} required />
        </label>}
        {mode === 'year' && <label className={label}>Ano
          <input className={FIELD + ' w-32'} name="year" type="number" min="1970" max={today.slice(0, 4)}
            defaultValue={today.slice(0, 4)} required />
        </label>}
        {mode === 'custom' && <>
          <label className={label}>Data inicial
            <input className={FIELD} name="from" type="date" min="1970-01-01" max={today} defaultValue={period.from} required />
          </label>
          <label className={label}>Data final
            <input className={FIELD} name="through" type="date" min="1970-01-01" max={today}
              defaultValue={period.through > today ? today : period.through} required />
          </label>
        </>}
        <button type="submit" className={PRIMARY_BUTTON}>Consultar período</button>
      </form>
      {!result && <p role="status">Consultando custos de garantia…</p>}
      {result && !result.ok && <div className="flex flex-wrap items-center gap-2">
        <p role="alert">{result.message}</p>
        {result.code !== 'validation' && <button type="button" className={SECONDARY_BUTTON}
          onClick={() => { setResult(null); setPeriod({ ...period }) }}>Tentar novamente</button>}
      </div>}
      {report && figures && <>
        <p className="text-sm">De {formatIsoDatePtBr(period.from)} a {formatIsoDatePtBr(period.through > today ? today : period.through)}</p>
        <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {figures.map(([name, value]) => <div className={card} key={name}>
            <dt className="text-sm text-[var(--hm-text-secondary)]">{name}</dt>
            <dd className="break-words font-semibold tabular-nums">{value}</dd>
          </div>)}
        </dl>
        <div className="grid min-w-0 gap-3 xl:grid-cols-3">
          <Breakdown title="Custo por tipo" rows={report.byType} types />
          <Breakdown title="Custo por categoria" rows={report.byCategory} />
          <Breakdown title="Custo por produto" rows={report.byProduct} />
        </div>
        <div className={card}>
          <h3 className="font-semibold">Devoluções do período</h3>
          <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <div><dt>Unidades devolvidas</dt><dd className="font-semibold tabular-nums">{report.returnCount}</dd></div>
            <div><dt>Valor das devoluções</dt><dd className="font-semibold tabular-nums">{formatWarrantyMoney(report.returnCents)}</dd></div>
          </dl>
        </div>
      </>}
    </section>
  )
}
