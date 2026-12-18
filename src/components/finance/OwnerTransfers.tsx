import { shiftMonth } from '../../finance/expenses'
import { useEffect, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr, generateIdempotencyKey, parseBrlInputToCents } from '../../domain/acquisitions'
import { CASH_ENTRY_ORIGIN_LABELS, PAYMENT_METHOD_LABELS, PAYMENT_METHOD_OPTIONS, type PaymentMethod } from '../../domain/finance'
import type { FinanceService, OwnerTransfer, OwnerTransferStatement } from '../../finance/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import type { PendingFinanceController } from './pendingFinanceController'

interface Props {
  companyId: string
  today: string
  controller: PendingFinanceController
  locked: boolean
}

const surface = 'hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6 [overflow-wrap:anywhere]'
const title = 'text-base font-bold text-[var(--hm-text)]'
const label = FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'

export function OwnerTransferForm({ companyId, today, controller, locked, cancel }: Props & { cancel: () => void }) {
  const [error, setError] = useState('')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const amount = parseBrlInputToCents(String(form.get('amount')))
    if (!amount.ok || !amount.value || amount.value <= 0) return setError('Informe um valor maior que zero.')
    const effectiveDate = String(form.get('date'))
    if (!effectiveDate || effectiveDate > today) return setError('Informe uma data até hoje.')
    setError('')
    void controller.submitTransfer({
      companyId, idempotencyKey: generateIdempotencyKey('owner-transfer'),
      kind: form.get('kind') === 'contribution' ? 'contribution' : 'withdrawal',
      amountCents: amount.value, effectiveDate, paymentMethod: (form.get('method') || null) as PaymentMethod | null,
      note: String(form.get('note')).trim() || null,
    })
  }

  return <form className={surface} onSubmit={submit} aria-labelledby="owner-form-title">
    <div>
      <h2 className={title} id="owner-form-title">Retirada ou aporte</h2>
      <p className="text-sm text-[var(--hm-text-secondary)]">Muda o caixa. Não conta como venda, despesa nem lucro.</p>
    </div>
    <fieldset disabled={locked} className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className={label}>Tipo
        <select id="owner-kind" className={FIELD} name="kind">
          <option value="withdrawal">Retirada</option>
          <option value="contribution">Aporte</option>
        </select>
      </label>
      <label className={label}>Valor (R$)
        <input id="owner-amount" className={FIELD} name="amount" inputMode="decimal" placeholder="0,00" required />
      </label>
      <label className={label}>Data efetiva
        <input type="date" className={FIELD} name="date" defaultValue={today} min="1970-01-01" max={today} required />
      </label>
      <label className={label}>Forma de pagamento (opcional)
        <select id="owner-method" className={FIELD} name="method">
          <option value="">Não informada</option>
          {PAYMENT_METHOD_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
      <label className={label + ' sm:col-span-full'}>Observação (opcional)
        <textarea className={FIELD} name="note" id="owner-note" maxLength={500} rows={2} />
      </label>
    </fieldset>
    {error && <p role="alert" className="text-sm text-[var(--hm-attention)]">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={PRIMARY_BUTTON} disabled={locked}>Confirmar movimento</button>
      <button type="button" className={SECONDARY_BUTTON} disabled={locked} onClick={cancel}>Cancelar</button>
    </div>
  </form>
}

type PanelProps = Props & {
  query: NonNullable<FinanceService['queryOwnerTransfers']>
  revision: string
}

export function OwnerTransfersPanel(props: PanelProps) {
  const current = props.today.slice(0, 7)
  const [month, setMonth] = useState(current)
  const [retry, setRetry] = useState(0)
  return <section id="owner-transfers" aria-labelledby="owner-heading" className={surface}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className={title} id="owner-heading">Retiradas e aportes</h2>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={SECONDARY_BUTTON + ' min-w-11'} aria-label="Mês anterior" disabled={props.locked || month <= '1970-01'}
          onClick={() => setMonth(shiftMonth(month, -1).slice(0, 7))}>‹</button>
        <span className="text-sm font-semibold" aria-live="polite">{month.slice(5)}/{month.slice(0, 4)}</span>
        <button type="button" className={SECONDARY_BUTTON + ' min-w-11'} aria-label="Próximo mês" disabled={props.locked || month >= current}
          onClick={() => setMonth(shiftMonth(month, 1).slice(0, 7))}>›</button>
      </div>
    </div>
    <Statement key={[month, props.revision, retry].join('/')} {...props} month={month} retry={() => setRetry(retry + 1)} />
  </section>
}

function Statement({ query, companyId, month, controller, locked, retry }: PanelProps & { month: string; retry: () => void }) {
  const [result, setResult] = useState<OwnerTransferStatement | string>()
  const [target, setTarget] = useState<OwnerTransfer>()
  const [reason, setReason] = useState('')
  useEffect(() => {
    let active = true
    void query(companyId, month + '-01', shiftMonth(month, 1, 0)).then(response => {
      if (!active) return
      if (!response.ok && response.code === 'session_expired') return controller.expireSession()
      setResult(response.ok ? response.data : response.message)
    }).catch(() => { if (active) setResult('Não foi possível consultar retiradas e aportes.') })
    return () => { active = false }
  }, [companyId, month, query, controller])

  if (result === undefined) return <p role="status">Consultando movimentos…</p>
  if (typeof result === 'string') return <div role="alert">{result}{' '}
    <button type="button" onClick={retry} className={SECONDARY_BUTTON}>Tentar novamente</button>
  </div>
  const totals = result.months[month]
  const reversed = new Set(result.events.map(row => row.reversalOf))
  const products = result.productWithdrawals ?? []
  const activeProducts = products.filter(row => !row.reversedDate)
  const productCost = activeProducts.reduce((total, row) => total + BigInt(row.costCents ?? 0), 0n)
  const missingCosts = activeProducts.filter(row => row.costCents === null).length
  return <>
    <dl className="grid gap-3 sm:grid-cols-2">
      <div><dt className={FIELD_LABEL}>Total retirado</dt>
        <dd className={title}>{formatBrlCents(BigInt(totals?.withdrawnCents ?? 0))}</dd></div>
      <div><dt className={FIELD_LABEL}>Total aportado</dt>
        <dd className={title}>{formatBrlCents(BigInt(totals?.contributedCents ?? 0))}</dd></div>
    </dl>
    {!result.events.length && <p className="text-sm">Nenhuma retirada ou aporte em dinheiro neste mês.</p>}
    <ul className="divide-y divide-[var(--hm-border)]">
      {result.events.map(row => {
        const origin = row.reversalOf ? `owner_${row.kind}_reversal` as const : `owner_${row.kind}` as const
        return <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-3 py-3 text-sm">
          <div className="min-w-0 flex-1 basis-56">
            <strong>{CASH_ENTRY_ORIGIN_LABELS[origin]}{reversed.has(row.id) && ' · Estornado'}</strong>
            <p className="text-[var(--hm-text-secondary)]">{formatIsoDatePtBr(row.effectiveDate)}
              {row.paymentMethod && ' · ' + PAYMENT_METHOD_LABELS[row.paymentMethod]}</p>
            {row.note && <p>{row.note}</p>}
            {row.reason && <p>Motivo: {row.reason}</p>}
          </div>
          <strong className="min-w-0 tabular-nums">{formatBrlCents(row.amountCents)}</strong>
          {!row.reversalOf && !reversed.has(row.id) && target?.id !== row.id &&
            <button type="button" className={SECONDARY_BUTTON} disabled={locked} onClick={() => {
              setTarget(row)
              setReason('')
            }}>Desfazer</button>}
          {target?.id === row.id && <form className="flex min-w-0 basis-full flex-wrap gap-2" onSubmit={event => {
            event.preventDefault()
            if (reason.trim()) void controller.submitTransfer({ companyId, idempotencyKey: generateIdempotencyKey('owner-reversal'),
              reversalOf: row.id, reason: reason.trim() })
          }}>
            <label className={label + ' basis-full'}>Motivo do estorno
              <input id="owner-reason" className={FIELD} value={reason} onChange={event => setReason(event.target.value)}
                required maxLength={500} disabled={locked} />
            </label>
            <button className={PRIMARY_BUTTON} disabled={locked || !reason.trim()}>Confirmar estorno</button>
            <button type="button" className={SECONDARY_BUTTON} disabled={locked} onClick={() => setTarget(undefined)}>Cancelar</button>
          </form>}
        </li>
      })}
    </ul>
    <div className="grid min-w-0 gap-2 rounded-xl border border-[var(--hm-border)] p-3">
      <h3 className="font-semibold">Retirado em produto: {formatBrlCents(productCost)} (custo)</h3>
      {missingCosts > 0 && <p className="text-sm">Unidades sem custo informado: {missingCosts}.</p>}
      {products.length > 0 && <ul className="divide-y divide-[var(--hm-border)]">
        {products.map(row => <li key={row.id} className="flex min-w-0 flex-wrap justify-between gap-2 py-2 text-sm">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <strong>{row.title} · {row.sku}</strong>
            <p className="text-[var(--hm-text-secondary)]">{formatIsoDatePtBr(row.effectiveDate)} · {row.reason}</p>
            {row.reversedDate && <p>Estornado em {formatIsoDatePtBr(row.reversedDate)} · {row.reversalReason}</p>}
          </div>
          <strong className="tabular-nums">{formatBrlCents(row.costCents === null ? null : BigInt(row.costCents), 'Custo sem dado')}</strong>
        </li>)}
      </ul>}
    </div>
  </>
}
