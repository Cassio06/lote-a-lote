import { useEffect, useRef, useState, type FormEvent } from 'react'
import { downloadFile } from '../../app/downloadFile'
import { formatBrlCents, formatIsoDatePtBr, formatTimestampPtBr, generateIdempotencyKey } from '../../domain/acquisitions'
import { shiftMonth } from '../../finance/expenses'
import {
  confirmationTitles, meiMonthlyCsv, monthlyReportRows, periodLabel, reminderFrequencies,
  type MeiChange, type MeiItem, type MeiMonthlyReport, type MeiObligations, type ReminderFrequency,
} from '../../finance/meiObligations'
import type { FinanceService } from '../../finance/types'
import { MeiItemBadge } from '../dashboard/MeiHomeNotice'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import type { PendingFinanceController } from './pendingFinanceController'

const label = FIELD_LABEL + ' grid min-w-0 gap-1.5'
const row = 'flex flex-wrap items-center gap-2'
const muted = 'text-[var(--hm-text-secondary)]'
const money = (value: string) => formatBrlCents(BigInt(value))
const confirmLabels = {
  monthly_report: 'Preenchi e guardei o relatório',
  dasn: 'Enviei a declaração',
  reminder: 'Feito',
}

interface Props {
  companyId: string
  revision: string
  locked: boolean
  focusOnMount: boolean
  initialMonth?: string
  query: NonNullable<FinanceService['queryMeiObligations']>
  controller: PendingFinanceController
  openObligation: (id: string) => void
  addDas: (month: string) => void
}

type Editor =
  | { mode: 'reminder' }
  | { mode: 'confirm'; item: MeiItem & { kind: keyof typeof confirmLabels } }
  | { mode: 'reverse'; id: string }

export function MeiObligationsPanel({ companyId, revision, locked, focusOnMount, initialMonth, query, controller, openObligation, addDas }: Props) {
  const heading = useRef<HTMLHeadingElement>(null)
  const reportHeading = useRef<HTMLHeadingElement>(null)
  const [selected, setSelected] = useState<{ month?: string; year?: number }>({ month: initialMonth })
  const [retry, setRetry] = useState(0)
  const requestKey = JSON.stringify([companyId, selected, revision, retry])
  const [load, setLoad] = useState<{ key: string; data: MeiObligations | null }>()
  const [editor, setEditor] = useState<Editor>()
  const data = load?.key === requestKey ? load.data : undefined
  const previous = load?.data
  const businessDate = data?.businessDate ?? previous?.businessDate
  const startsOn = data?.startsOn ?? (data === undefined ? previous?.startsOn : null)
  const month = selected.month ?? (businessDate ? shiftMonth(businessDate.slice(0, 7), -1).slice(0, 7) : '')
  const year = selected.year ?? (businessDate ? Number(businessDate.slice(0, 4)) - 1 : 0)

  useEffect(() => { if (focusOnMount) heading.current?.focus() }, [focusOnMount])
  useEffect(() => {
    let active = true
    void query(companyId, selected).then(result => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') return controller.expireSession()
      setLoad({ key: requestKey, data: result.ok ? result.data : null })
    }).catch(() => { if (active) setLoad({ key: requestKey, data: null }) })
    return () => { active = false }
  }, [companyId, selected, revision, query, controller, requestKey])

  async function save(change: MeiChange) {
    await controller.submitMeiObligations({ companyId, change, idempotencyKey: generateIdempotencyKey('manage_mei_obligations') })
    const state = controller.getSnapshot()
    if (state.marker || state.resolution?.tone === 'success') setEditor(undefined)
  }

  function openReport(item: MeiItem) {
    setSelected(current => item.kind === 'dasn' ? { ...current, year: Number(item.period) } : { ...current, month: item.period })
    reportHeading.current?.focus()
  }

  const pending = data?.items ?? []
  const monthlyItem = pending.find(item => item.kind === 'monthly_report' && item.period === month)
  const annualItem = pending.find(item => item.kind === 'dasn' && item.period === String(year))
  const editConfirmation = (item: MeiItem) => {
    if (item.kind === 'monthly_report' || item.kind === 'dasn' || item.kind === 'reminder') {
      setEditor({ mode: 'confirm', item: { ...item, kind: item.kind } })
    }
  }

  return <section id="mei-obligations" className="hm-surface grid min-w-0 gap-4 rounded-2xl p-4 text-sm [overflow-wrap:anywhere] sm:p-6"
    aria-labelledby="mei-obligations-heading">
    <h2 id="mei-obligations-heading" ref={heading} tabIndex={-1} className="text-base font-bold">Obrigações do MEI</h2>
    <p className={muted}>O app organiza e lembra. O envio oficial é no Portal do Empreendedor.</p>
    {data === undefined && <p role="status">Consultando obrigações…</p>}
    {data === null && <div className={row}><p role="alert">Não foi possível consultar as obrigações.</p>
      <button className={SECONDARY_BUTTON} onClick={() => setRetry(retry + 1)}>Tentar de novo</button></div>}
    {data && !data.startsOn && <p>Cadastre o regime MEI em <a href="#fiscal-revenue" className="inline-flex min-h-11 min-w-11 items-center font-semibold underline">Limite do regime</a>.</p>}
    {startsOn && businessDate && <>
      <h3 className="font-bold">Pendências</h3>
      {data && !pending.length && <p>Nenhuma pendência no momento.</p>}
      <ul className="divide-y divide-[var(--hm-border)]">
        {pending.map(item => <li className="grid gap-2 py-3 sm:flex sm:flex-wrap sm:items-center sm:justify-between"
          key={JSON.stringify([item.kind, item.period, item.referenceId])}>
          <div>
            <div className={row}><MeiItemBadge reminder={item.kind === 'reminder'} overdue={item.dueOn < businessDate} />
              <strong>{item.title}</strong></div>
            <p className={muted}>{periodLabel(item.period)} · {formatIsoDatePtBr(item.dueOn)}</p>
          </div>
          <div className={row}>
            {item.kind === 'das_missing' ? <button className={SECONDARY_BUTTON} disabled={locked}
              onClick={() => addDas(item.period)}>Adicionar DAS</button>
              : item.kind === 'das_open' ? <button className={SECONDARY_BUTTON} disabled={locked}
                onClick={() => openObligation(item.referenceId!)}>Abrir despesa</button>
                : <>
                  {item.kind !== 'reminder' && <button className={SECONDARY_BUTTON} onClick={() => openReport(item)}>Ver dados</button>}
                  <button className={SECONDARY_BUTTON} disabled={locked || !!editor}
                    onClick={() => editConfirmation(item)}>{confirmLabels[item.kind]}</button>
                </>}
          </div>
        </li>)}
      </ul>

      {editor && <MeiEditor editor={editor} currentMonth={businessDate.slice(0, 7)} locked={locked}
        save={save} close={() => setEditor(undefined)} />}

      <details>
        <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">Lembretes</summary>
        <p className={muted}>Exemplo: Conferir a Caixa Postal do DTE-SN.</p>
        <button className={SECONDARY_BUTTON + ' my-2'} disabled={locked || !!editor} onClick={() => setEditor({ mode: 'reminder' })}>
          Novo lembrete
        </button>
        <ul className="divide-y divide-[var(--hm-border)]">
          {data?.reminders.map(reminder => <li key={reminder.id} className={row + ' justify-between py-2'}>
            <div><strong>{reminder.title}</strong>
              <p>{reminderFrequencies[reminder.frequency]} · Dia {reminder.day} · Início em {periodLabel(reminder.startsMonth)}</p>
              {reminder.note && <p className={muted}>{reminder.note}</p>}
            </div>
            {reminder.ended ? <span className={muted}>Encerrado</span> : <button className={SECONDARY_BUTTON}
              disabled={locked || !!editor} aria-label={'Encerrar lembrete ' + reminder.title}
              onClick={() => void save({ operation: 'end_reminder', referenceId: reminder.id })}>Encerrar</button>}
          </li>)}
        </ul>
      </details>

      <h3 ref={reportHeading} tabIndex={-1} className="font-bold">Relatórios e declaração</h3>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <section className="hm-surface-subtle grid min-w-0 content-start gap-3 rounded-xl p-3" aria-labelledby="mei-month-title">
          <h4 id="mei-month-title" className="font-bold">Relatório Mensal de Receitas Brutas</h4>
          <div className={row} aria-label="Mês do relatório">
            <button className={SECONDARY_BUTTON + ' min-w-11'} aria-label="Mês anterior do relatório" disabled={month <= startsOn.slice(0, 7)}
              onClick={() => setSelected({ ...selected, month: shiftMonth(month, -1).slice(0, 7) })}>‹</button>
            <strong aria-live="polite">{periodLabel(month)}</strong>
            <button className={SECONDARY_BUTTON + ' min-w-11'} aria-label="Próximo mês do relatório" disabled={month >= businessDate.slice(0, 7)}
              onClick={() => setSelected({ ...selected, month: shiftMonth(month, 1).slice(0, 7) })}>›</button>
          </div>
          {data?.monthReport ? <MonthlyReport report={data.monthReport} /> : data && <p>Sem período de MEI nesse mês.</p>}
          {monthlyItem && <button className={SECONDARY_BUTTON} disabled={locked || !!editor}
            onClick={() => editConfirmation(monthlyItem)}>{confirmLabels.monthly_report}</button>}
        </section>
        <section className="hm-surface-subtle grid min-w-0 content-start gap-3 rounded-xl p-3" aria-labelledby="mei-dasn-title">
          <h4 id="mei-dasn-title" className="font-bold">Preparação da DASN-SIMEI</h4>
          <div className={row} aria-label="Ano da declaração">
            <button className={SECONDARY_BUTTON + ' min-w-11'} aria-label="Ano anterior da declaração" disabled={year <= Number(startsOn.slice(0, 4))}
              onClick={() => setSelected({ ...selected, year: year - 1 })}>‹</button>
            <strong aria-live="polite">{year}</strong>
            <button className={SECONDARY_BUTTON + ' min-w-11'} aria-label="Próximo ano da declaração" disabled={year >= Number(businessDate.slice(0, 4))}
              onClick={() => setSelected({ ...selected, year: year + 1 })}>›</button>
          </div>
          {data?.annualReport ? <>
            <dl className="grid gap-2 tabular-nums">
              <div><dt>Receita bruta de comércio</dt><dd className="font-bold">{money(data.annualReport.commerceCents)}</dd></div>
              <div><dt>Receita bruta de serviços</dt><dd className="font-bold">{money('0')}</dd></div>
            </dl>
            <label className={label}>Teve empregado?
              <select className={FIELD} value={String(data.annualReport.hadEmployee)} disabled={locked || !!editor}
                onChange={e => void save({ operation: 'set_employee', period: String(year), hadEmployee: e.target.value === 'true' })}>
                <option value="false">Não</option><option value="true">Sim</option>
              </select>
            </label>
          </> : data && <p>Sem período de MEI nesse ano.</p>}
          {annualItem && <button className={SECONDARY_BUTTON} disabled={locked || !!editor}
            onClick={() => editConfirmation(annualItem)}>{confirmLabels.dasn}</button>}
        </section>
      </div>
      {!!data?.confirmations.length && <details>
        <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">Confirmações registradas</summary>
        <ul className="divide-y divide-[var(--hm-border)]">
          {data.confirmations.map(event => <li className={row + ' justify-between py-2'} key={event.id}>
            <div><strong>{event.title ?? confirmationTitles[event.kind]} · {periodLabel(event.period)}</strong>
              <p className={muted}>{formatTimestampPtBr(event.recordedAt)}</p>
              {event.note && <p>{event.note}</p>}
            </div>
            <button className={SECONDARY_BUTTON} disabled={locked || !!editor}
              onClick={() => setEditor({ mode: 'reverse', id: event.id })}>Desfazer</button>
          </li>)}
        </ul>
      </details>}
    </>}
  </section>
}

function MeiEditor({ editor, currentMonth, locked, save, close }: {
  editor: Editor; currentMonth: string; locked: boolean; save: (change: MeiChange) => Promise<void>; close: () => void
}) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => { title.current?.focus() }, [])
  const reminder = editor.mode === 'reminder'
  const reverse = editor.mode === 'reverse'
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const note = String(values.get('note')).trim()
    if (reverse) {
      if (note) void save({ operation: 'reverse', referenceId: editor.id, note })
    } else if (editor.mode === 'confirm') {
      const { kind, period, referenceId } = editor.item
      void save({ operation: 'confirm', kind, period, referenceId, note })
    } else {
      void save({ operation: 'create_reminder', title: String(values.get('title')).trim(), note,
        frequency: String(values.get('frequency')) as ReminderFrequency, day: Number(values.get('day')),
        period: String(values.get('period')) })
    }
  }
  return <form className="grid min-w-0 gap-3 rounded-xl border border-[var(--hm-border)] p-3" onSubmit={submit}>
    <h3 ref={title} tabIndex={-1} className="font-bold">{reminder ? 'Novo lembrete' : reverse ? 'Desfazer confirmação' :
      editor.item.title + ' · ' + periodLabel(editor.item.period)}</h3>
    <fieldset disabled={locked} className="grid min-w-0 gap-3 sm:grid-cols-2">
      {reminder && <>
        <label className={label}>Título<input name="title" className={FIELD} required maxLength={120} /></label>
        <label className={label}>Frequência<select name="frequency" className={FIELD}>
          {Object.entries(reminderFrequencies).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
        </select></label>
        <label className={label}>Dia do mês<input name="day" type="number" className={FIELD} min={1} max={28} required defaultValue={1} /></label>
        <label className={label}>Mês inicial<input name="period" type="month" className={FIELD} min="1970-01" max="2100-12"
          required defaultValue={currentMonth} /></label>
      </>}
      <label className={label + ' sm:col-span-2'}>{reverse ? 'Motivo do estorno' : 'Observação (opcional)'}
        <textarea name="note" className={FIELD} maxLength={1000} required={reverse} />
      </label>
    </fieldset>
    <div className={row}>
      <button className={PRIMARY_BUTTON} disabled={locked} type="submit">{reminder ? 'Salvar lembrete' : reverse ? 'Estornar confirmação' : 'Confirmar conclusão'}</button>
      <button className={SECONDARY_BUTTON} type="button" onClick={close}>Cancelar</button>
    </div>
  </form>
}

function MonthlyReport({ report }: { report: MeiMonthlyReport }) {
  const printable = useRef<HTMLDivElement>(null)
  const [printBlocked, setPrintBlocked] = useState(false)
  function print() {
    const page = window.open('', '_blank', 'popup')
    setPrintBlocked(!page)
    if (!page || !printable.current) return
    page.opener = null
    page.document.documentElement.lang = 'pt-BR'
    page.document.title = 'Relatório Mensal de Receitas Brutas — ' + periodLabel(report.period)
    const style = page.document.createElement('style')
    style.textContent = 'body{font:14px system-ui;margin:2rem}table{width:100%;border-collapse:collapse}th,td{border:1px solid #555;padding:.5rem;text-align:left}'
    page.document.head.append(style)
    const heading = page.document.createElement('h1')
    heading.textContent = page.document.title
    page.document.body.append(heading, page.document.importNode(printable.current, true))
    page.focus()
    page.print()
  }
  return <>
    <div ref={printable} className="min-w-0 overflow-x-auto" tabIndex={0} role="region" aria-label="Valores do relatório mensal">
      <table className="w-full text-left text-xs tabular-nums">
        <thead><tr>
          {['Atividade', 'Sem documento fiscal', 'Com documento fiscal', 'Total'].map(name =>
            <th key={name} scope="col" className="px-1 py-2">{name}</th>)}
        </tr></thead>
        <tbody>{monthlyReportRows(report).map(([name, ...amounts]) => <tr key={name} className="border-t border-[var(--hm-border)]">
          <th scope="row" className="px-1 py-2">{name}</th>
          {amounts.map((value, index) => <td key={index} className="px-1 py-2">{money(value)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <div className={row}>
      <button type="button" className={SECONDARY_BUTTON} onClick={print}>Imprimir ou salvar PDF</button>
      <button type="button" className={SECONDARY_BUTTON} onClick={() => downloadFile({
        filename: 'relatorio-receitas-mei-' + report.period + '.csv', mimeType: 'text/csv;charset=utf-8', content: meiMonthlyCsv(report),
      })}>Baixar CSV</button>
    </div>
    {printBlocked && <p role="alert">Permita a abertura da janela de impressão no navegador e tente novamente.</p>}
  </>
}
