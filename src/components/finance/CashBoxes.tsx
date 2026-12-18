import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr, generateIdempotencyKey, parseBrlInputToCents } from '../../domain/acquisitions'
import { boxes, boxLabels, type Box, type BoxChange, type BoxStatement } from '../../finance/cashBoxes'
import { shiftMonth } from '../../finance/expenses'
import type { FinanceService } from '../../finance/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import type { PendingFinanceController } from './pendingFinanceController'

interface Props {
  companyId: string
  today: string
  initialMonth?: string
  controller: Pick<PendingFinanceController, 'submitBox' | 'expireSession'>
  locked: boolean
  query: NonNullable<FinanceService['queryCashBoxes']>
  revision: string
}

const label = FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'
const row = 'flex min-w-0 flex-wrap items-center gap-2'
const heading = 'text-base font-bold text-[var(--hm-text)]'
const muted = 'text-[var(--hm-text-secondary)]'
const money = (value: string | null) => value === null ? '—' : formatBrlCents(BigInt(value))
// Dinheiro nunca quebra no meio; em tela estreita quem desce é o rótulo.
const figure = 'whitespace-nowrap tabular-nums'
const percent = (points: number) => (points / 100).toLocaleString('pt-BR')
const options = boxes.map(box => <option key={box} value={box}>{boxLabels[box]}</option>)
type Editor = 'move' | 'save' | 'rate' | 'start' | { reverse: string }

export function CashBoxes(props: Props) {
  const current = props.today.slice(0, 7)
  const [month, setMonth] = useState(props.initialMonth ?? current)
  const [retry, setRetry] = useState(0)
  return <section id="cash-boxes" aria-labelledby="boxes-title"
    className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 text-sm sm:p-6 [overflow-wrap:anywhere]">
    <div className={row + ' justify-between'}>
      <h2 id="boxes-title" tabIndex={-1} className={heading}>Caixinhas</h2>
      <div className={row}>
        <button className={SECONDARY_BUTTON + ' min-w-11'} aria-label="Mês anterior das caixinhas"
          disabled={props.locked || month <= '1970-01'} onClick={() => setMonth(shiftMonth(month, -1).slice(0, 7))}>‹</button>
        <strong aria-live="polite">{month.slice(5)}/{month.slice(0, 4)}</strong>
        <button className={SECONDARY_BUTTON + ' min-w-11'} aria-label="Próximo mês das caixinhas"
          disabled={props.locked || month >= current} onClick={() => setMonth(shiftMonth(month, 1).slice(0, 7))}>›</button>
      </div>
    </div>
    <Statement key={[props.companyId, month, props.revision, retry].join('/')} {...props}
      month={month} retry={() => setRetry(retry + 1)} />
  </section>
}

function Statement({ companyId, month, today, query, controller, locked, retry }: Props & { month: string; retry: () => void }) {
  const [data, setData] = useState<BoxStatement | string>()
  const [editor, setEditor] = useState<Editor>()
  useEffect(() => {
    let active = true
    void query(companyId, month).then(result => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') return controller.expireSession()
      setData(result.ok ? result.data : result.message)
    }).catch(() => { if (active) setData('Não foi possível consultar as caixinhas.') })
    return () => { active = false }
  }, [companyId, month, query, controller])
  if (!data) return <p role="status">Consultando caixinhas…</p>
  if (typeof data === 'string') return <p role="alert">{data}{' '}
    <button className={SECONDARY_BUTTON} onClick={retry}>Tentar de novo</button>
  </p>

  const reversed = new Set(data.events.map(event => event.reversalOf))
  const busy = locked || !!editor
  const submit = (change: BoxChange) => void controller.submitBox({
    companyId, idempotencyKey: generateIdempotencyKey('cash-box'), change,
  })
  const form = editor && <BoxForm editor={editor} data={data} today={today} locked={locked}
    submit={submit} cancel={() => setEditor(undefined)} />
  return <>
    <div>
      <h3 className="font-semibold">Saldos atuais</h3>
      <p className={muted}>O app só registra a divisão do caixa. Nenhum dinheiro é transferido pelo banco.</p>
    </div>
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {boxes.map(box => <div key={box} className="min-w-0">
        <dt className={muted}>{boxLabels[box]}</dt>
        <dd className={heading + ' ' + figure}>{money(data.balances[box])}</dd>
      </div>)}
    </dl>
    {BigInt(data.balances.free) < 0n && <p role="alert" className="text-[var(--hm-attention)]">
      As caixinhas somam mais que o dinheiro em caixa. Revise ou use parte de uma reserva.
    </p>}
    <button className={PRIMARY_BUTTON + ' self-start'} disabled={busy} onClick={() => setEditor('move')}>Mover dinheiro</button>
    {editor === 'move' && form}
    <div className="grid min-w-0 gap-3 rounded-xl border border-[var(--hm-border)] p-3 sm:p-4">
      <div className={row + ' justify-between'}>
        <h3 className={heading}>Reserva de imposto</h3>
        <button className={SECONDARY_BUTTON} disabled={busy} onClick={() => setEditor('rate')}>Alterar percentual</button>
      </div>
      <p>{data.basisPoints === null ? 'Sem percentual definido para este mês.' :
        'Percentual do mês: ' + percent(data.basisPoints) + '%'}
        {data.basisPoints === null && data.januaryRate !== null && month < '2027-01' &&
          ' Em janeiro de 2027: ' + percent(data.januaryRate) + '%.'}</p>
      {data.januaryRate === null && <button disabled={busy} className={SECONDARY_BUTTON + ' justify-self-start'}
        onClick={() => setEditor('start')}>Começar com 4% em janeiro de 2027</button>}
      {(editor === 'rate' || editor === 'start') && form}
      <p className={muted}>A recomendação usa o faturamento. Em venda parcelada, guarde conforme o dinheiro entrar.</p>
      <table className="block w-full text-right tabular-nums sm:table sm:table-fixed">
        <thead className="block sm:table-header-group"><tr className="grid grid-cols-2 gap-x-3 sm:table-row">
          <th className="sr-only text-left sm:not-sr-only">Valores</th><th>Mês</th><th>Ano até o mês</th>
        </tr></thead>
        <tbody className="block sm:table-row-group">{([['recommended', 'Recomendado'], ['received', 'Recebido'], ['saved', 'Guardado'], ['used', 'Usado']] as const)
          .map(([key, name]) => <tr key={key} className="grid grid-cols-2 gap-x-3 border-t border-[var(--hm-border)] py-1 sm:table-row sm:py-0">
            <th scope="row" className="col-span-2 py-1 text-left font-medium sm:py-2">{name}</th>
            <td className={figure + ' max-sm:text-xs'}>{money(data.period[key])}</td>
            <td className={figure + ' max-sm:text-xs'}>{money(data.year[key])}</td>
          </tr>)}</tbody>
      </table>
      <div className={row + ' justify-between'}>
        <p>Saldo atual <strong className={figure}>{money(data.balances.tax_reserve)}</strong></p>
        <p>Falta guardar no ano <strong className={figure}>{data.year.recommended === null ? '—' : money(data.missing)}</strong></p>
      </div>
      {BigInt(data.missing) > 0n && <button className={PRIMARY_BUTTON + ' justify-self-start'} disabled={busy}
        onClick={() => setEditor('save')}>Guardar o que falta</button>}
      {editor === 'save' && form}
      <p className={muted}>O DAS é uma despesa separada. Se pagar com a reserva, registre o uso em Mover dinheiro.</p>
    </div>
    <h3 className="font-semibold">Movimentos do mês</h3>
    {!data.events.length && <p>Nenhum movimento nas caixinhas neste mês.</p>}
    <ul className="divide-y divide-[var(--hm-border)]">
      {data.events.map(event => <li key={event.id} className={row + ' py-3'}>
        <div className="min-w-0 flex-1 basis-56">
          <strong>{event.reversalOf && 'Estorno · '}{event.kind === 'use' ? 'Uso' : 'Transferência'}
            {reversed.has(event.id) && ' · Estornado'}</strong>
          <p>{event.reversalOf
            ? <>{boxLabels[event.target]} → {boxLabels[event.source]}</>
            : <>{boxLabels[event.source]} → {boxLabels[event.target]}</>}</p>
          <p className={muted}>{formatIsoDatePtBr(event.effectiveDate)}</p>
          {event.reason && <p>Motivo: {event.reason}</p>}
        </div>
        <strong className={figure}>{formatBrlCents(event.amountCents)}</strong>
        {!event.reversalOf && !reversed.has(event.id) &&
          <button className={SECONDARY_BUTTON} disabled={busy} onClick={() => setEditor({ reverse: event.id })}>Desfazer</button>}
        {typeof editor === 'object' && editor.reverse === event.id && form}
      </li>)}
    </ul>
  </>
}

function BoxForm({ editor, data, today, locked, submit, cancel }: {
  editor: Editor; data: BoxStatement; today: string; locked: boolean
  submit: (change: BoxChange) => void; cancel: () => void
}) {
  const [error, setError] = useState('')
  const [use, setUse] = useState(false)
  const formTitle = useRef<HTMLHeadingElement>(null)
  // O botão que abriu o formulário fica desabilitado: o foco vem para o título.
  useEffect(() => { formTitle.current?.focus() }, [])
  const rate = editor === 'rate' || editor === 'start'
  const reverse = typeof editor === 'object'
  const title = rate ? 'Percentual da reserva' : reverse ? 'Estornar movimento' : 'Mover dinheiro'
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const reason = String(values.get('reason') ?? '').trim()
    if (typeof editor === 'object') {
      if (!reason) return setError('Informe o motivo do estorno.')
      return submit({ kind: 'reverse', reversalOf: editor.reverse, reason })
    }
    if (rate) {
      const raw = String(values.get('rate')).trim()
      const [whole, decimals = ''] = raw.split(/[,.]/)
      const basisPoints = Number(whole) * 100 + Number(decimals.padEnd(2, '0'))
      if (!/^[0-9]{1,3}([,.][0-9]{1,2})?$/.test(raw) || basisPoints > 10000) {
        return setError('Informe de 0 a 100%, com até duas casas decimais.')
      }
      return submit({ kind: 'rate', basisPoints, startMonth: String(values.get('month')) })
    }
    const source = values.get('source') as Box
    const target = use ? 'free' : values.get('target') as Box
    const amount = parseBrlInputToCents(String(values.get('amount')))
    const effectiveDate = String(values.get('date'))
    if (source === target) return setError('Escolha uma origem e um destino diferentes.')
    if (!amount.ok || !amount.value || amount.value <= 0) return setError('Informe um valor maior que zero.')
    if (!effectiveDate || effectiveDate > today) return setError('Informe uma data até hoje.')
    submit({ kind: use ? 'use' : 'transfer', source, target, amountCents: amount.value, effectiveDate, reason: reason || null })
  }
  const amount = data.missing.padStart(3, '0')
  return <form onSubmit={save} aria-label={title} className="grid min-w-0 basis-full gap-3">
    <h4 ref={formTitle} tabIndex={-1} className={heading}>{title}</h4>
    <fieldset disabled={locked} className="grid min-w-0 gap-3 sm:grid-cols-2">
      {rate ? <>
        <label className={label}>Percentual (%)
          <input className={FIELD} name="rate" id="box-rate" inputMode="decimal" required
            defaultValue={percent(editor === 'start' ? 400 : data.basisPoints ?? 400)} />
        </label>
        <label className={label}>A partir de
          <input className={FIELD} type="month" id="box-month" name="month" required min="1970-01" max="2100-12"
            defaultValue={editor === 'start' ? '2027-01' : data.month} />
        </label>
      </> : <>
        {!reverse && <>
          <label className={label}>Tipo de movimento
            <select id="box-kind" className={FIELD} onChange={e => setUse(e.target.value === 'use')}>
              <option value="transfer">Transferir</option><option value="use">Usar reserva</option>
            </select>
          </label>
          <label className={label}>Valor (R$)
            <input className={FIELD} id="box-amount" name="amount" required inputMode="decimal"
              defaultValue={editor === 'save' ? amount.slice(0, -2) + ',' + amount.slice(-2) : ''} />
          </label>
          <label className={label}>Origem
            <select key={String(use)} className={FIELD} name="source" id="box-source">
              {use ? options.slice(1) : options}
            </select>
          </label>
          <label className={label}>Destino
            <select key={String(use)} className={FIELD} name="target" id="box-target" disabled={use}
              defaultValue={use ? 'free' : 'tax_reserve'}>{options}</select>
          </label>
          <label className={label}>Data efetiva
            <input className={FIELD} type="date" name="date" min="1970-01-01" max={today} required
              defaultValue={today.startsWith(data.month) ? today : shiftMonth(data.month, 1, 0)} />
          </label>
        </>}
        <label className={label}>{reverse ? 'Motivo do estorno' : 'Motivo (opcional)'}
          <input id="box-reason" className={FIELD} name="reason" required={reverse} maxLength={500} />
        </label>
      </>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <div className={row}>
      <button className={PRIMARY_BUTTON} disabled={locked}>{rate ? 'Salvar percentual' : reverse ? 'Confirmar estorno' : 'Confirmar movimento'}</button>
      <button type="button" className={SECONDARY_BUTTON} disabled={locked} onClick={cancel}>Cancelar</button>
    </div>
  </form>
}
