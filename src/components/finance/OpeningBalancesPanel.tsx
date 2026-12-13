import { useEffect, useId, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr, generateIdempotencyKey, parseBrlInputToCents } from '../../domain/acquisitions'
import type { FinanceService, OpeningAccount, OpeningEvent, OpeningStatement } from '../../finance/types'
import type { PendingFinanceController } from './pendingFinanceController'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'

interface Props {
  companyId: string
  query: NonNullable<FinanceService['queryOpeningSettlements']>
  controller: PendingFinanceController
  locked: boolean
}

function due(date: string | null) {
  if (!date) return 'Vencimento desconhecido'
  if (date.length === 7) return `Vencimento em ${date.slice(5)}/${date.slice(0, 4)} (dia desconhecido)`
  return `Vencimento em ${formatIsoDatePtBr(date)}`
}

function Account({ account, statement, controller, locked, companyId, historical }: Omit<Props, 'query'> & {
  account: OpeningAccount
  statement: OpeningStatement
  historical: boolean
}) {
  const id = useId()
  const [action, setAction] = useState<'settle' | 'write_off' | OpeningEvent | null>(null)
  const [amount, setAmount] = useState('')
  const [day, setDay] = useState(statement.businessDate)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const incoming = account.nature === 'receivable'
  const reversed = new Set(account.history.map(event => event.reversalOf))
  const adjustment = incoming ? 'perda' : 'perdão'
  const writeOff = action === 'write_off'
  const reversing = action !== null && typeof action === 'object'
  const concept = incoming ? 'recebimento' : 'pagamento'

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!action || locked || historical) return
    const target = {
      companyId, balanceId: account.balanceId, itemId: account.itemId, expectedVersion: account.history.length,
      idempotencyKey: generateIdempotencyKey('opening'),
    }
    if ((writeOff || reversing) && !reason.trim()) {
      setError(reversing ? 'Informe o motivo do estorno.' : 'Informe o motivo da baixa.')
      return
    }
    if (typeof action === 'string') {
      const parsed = parseBrlInputToCents(amount)
      if (!parsed.ok || !parsed.value || parsed.value < 0 || parsed.value > account.remainingCents) {
        setError('Informe um valor positivo até o saldo restante.')
        return
      }
      if (!day || !statement.referenceDate || day <= statement.referenceDate || day > statement.businessDate) {
        setError('Escolha uma data depois do corte e até hoje.')
        return
      }
      const movement = { ...target, amountCents: parsed.value, effectiveDate: day }
      void controller.submitOpening(writeOff
        ? { ...movement, kind: 'write_off', reason: reason.trim() }
        : { ...movement, kind: 'settle' })
    } else {
      void controller.submitOpening({ ...target, kind: 'reverse', reversalOf: action.id, reason: reason.trim() })
    }
  }

  return (
    <article className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-4 text-sm [overflow-wrap:anywhere]">
      <div>
        <h3 className="font-bold">{incoming ? 'A receber' : 'A pagar'} · {account.label ?? 'Saldo total'}</h3>
        <p className="text-xs text-[var(--hm-text-secondary)]">
          {account.counterparty && `${account.counterparty} · `}{due(account.dueDate)}
        </p>
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-2 tabular-nums">
        {([['Original', account.originalCents], ['Baixado', account.settledCents], ['Restante', account.remainingCents]] as const)
          .map(([label, value]) => <div key={label}>
            <dt className="text-xs text-[var(--hm-text-secondary)]">{label}</dt>
            <dd className="font-bold">{formatBrlCents(value)}</dd>
          </div>)}
      </dl>
      {account.remainingCents === 0 ? <p>Saldo quitado</p>
        : !historical && !action && (
          <div className="flex flex-wrap gap-2">
            <button className={SECONDARY_BUTTON} type="button" disabled={locked || statement.businessDate === statement.referenceDate}
              onClick={() => setAction('settle')}>Registrar {concept}</button>
            <button className={SECONDARY_BUTTON} type="button" disabled={locked || statement.businessDate === statement.referenceDate}
              onClick={() => setAction('write_off')}>{incoming ? 'Não vou receber' : 'Dívida perdoada'}</button>
          </div>
        )}
      {account.history.length > 0 && (
        <ul aria-label="Histórico de baixas" className="flex flex-col gap-2">
          {account.history.map(event => (
            <li key={event.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hm-border)] pt-2">
              <div>
                <p>{formatIsoDatePtBr(event.effectiveDate)} · {event.reversalOf ? 'Estorno' : event.writeOff
                  ? incoming ? 'Perda de saldo de abertura' : 'Ganho por perdão de dívida'
                  : incoming ? 'Recebimento' : 'Pagamento'}
                  {' '}<strong className="tabular-nums">{formatBrlCents(event.amountCents)}</strong>
                  {reversed.has(event.id) && ' · Estornado'}
                </p>
                {event.reason && <p>{event.reversalOf ? 'Motivo do estorno' : 'Motivo da baixa'} · {event.reason}</p>}
              </div>
              {!historical && !action && !event.reversalOf && !reversed.has(event.id) &&
                <button type="button" disabled={locked} onClick={() => setAction(event)}
                  className={SECONDARY_BUTTON}>Estornar {event.writeOff ? adjustment : concept}</button>}
            </li>
          ))}
        </ul>
      )}
      {action && (
        <form onSubmit={submit} className="flex min-w-0 flex-col gap-2" noValidate>
          {typeof action === 'string' ? <>
            <label className={FIELD_LABEL} htmlFor={id}>Valor da baixa (R$)</label>
            <input className={FIELD} id={id} inputMode="decimal" placeholder="0,00" value={amount}
              onChange={e => setAmount(e.target.value)} required />
            <label className={FIELD_LABEL} htmlFor={id + '-day'}>Data efetiva da baixa</label>
            <input className={FIELD} id={id + '-day'} type="date" max={statement.businessDate} value={day}
              onChange={e => setDay(e.target.value)} required />
            {writeOff
              ? <p>O valor sai do saldo e {incoming ? 'reduz' : 'aumenta'} o resultado após despesas gerais do mês escolhido.
                  O caixa e o lucro das peças permanecem iguais.</p>
              : <p>{incoming ? 'Entrada' : 'Saída'} no caixa, sem efeito no lucro.</p>}
          </> : (
            <p>O estorno devolve {formatBrlCents(action.amountCents)} ao saldo e {action.writeOff
              ? 'desfaz o efeito no resultado sem movimentar o caixa'
              : `gera uma ${incoming ? 'saída' : 'entrada'} no caixa`} em {formatIsoDatePtBr(action.effectiveDate)}.</p>
          )}
          {(writeOff || reversing) && <>
            <label className={FIELD_LABEL} htmlFor={id + '-reason'}>{writeOff ? 'Motivo da baixa' : 'Motivo do estorno'}</label>
            <textarea className={FIELD} id={id + '-reason'} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} required />
          </>}
          {error && <p role="alert" className="hm-badge-attention rounded-lg p-2">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button className={PRIMARY_BUTTON} disabled={locked}>Confirmar {writeOff ? adjustment : reversing ? 'estorno' : concept}</button>
            <button type="button" className={SECONDARY_BUTTON} disabled={locked}
              onClick={() => { setAction(null); setReason(''); setError(''); setAmount('') }}>Cancelar</button>
          </div>
        </form>
      )}
    </article>
  )
}

export function OpeningBalancesPanel({ query, ...props }: Props) {
  const { companyId, controller } = props
  const [date, setDate] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<OpeningStatement | string | null>(null)

  useEffect(() => {
    let active = true
    void query(companyId, date).then(response => {
      if (!active) return
      if (!response.ok && response.code === 'session_expired') controller.expireSession()
      else setResult(response.ok ? response.data : response.message)
    }).catch(() => { if (active) setResult('Não foi possível consultar a abertura.') })
    return () => { active = false }
  }, [query, companyId, controller, date, attempt])

  function load(next?: string) {
    setResult(null)
    setDate(next)
    setAttempt(value => value + 1)
  }

  if (!result) return <p role="status">Consultando saldos de abertura...</p>
  if (typeof result === 'string') return <div role="alert">{result}{' '}
    <button className={SECONDARY_BUTTON} type="button" onClick={() => load()}>Reconsultar saldos atuais</button>
  </div>
  if (!result.referenceDate || result.balances.length === 0) return null

  const historical = result.positionDate !== result.businessDate
  const accounts = [...result.balances].sort((a,b) => Number(!a.remainingCents) - Number(!b.remainingCents))
  return (
    <section aria-labelledby="opening-accounts" className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5">
      <h2 id="opening-accounts" className="font-bold">Saldos de abertura</h2>
      <p className="text-sm text-[var(--hm-text-secondary)]">
        Corte em {formatIsoDatePtBr(result.referenceDate)}. As baixas começam no dia seguinte.
        Estes saldos são independentes do recorte do caixa.
      </p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault()
        load(String(new FormData(event.currentTarget).get('position')))
      }}>
        <label className={FIELD_LABEL + ' min-w-0'}>Saldos em
          <input className={FIELD} type="date" name="position" min={result.referenceDate}
            max={result.businessDate} defaultValue={result.positionDate} required />
        </label>
        <button className={SECONDARY_BUTTON}>Consultar saldos</button>
        {historical && <button className={SECONDARY_BUTTON} type="button" onClick={() => load()}>Voltar a hoje</button>}
      </form>
      {historical && <p role="status">Consulta histórica de {formatIsoDatePtBr(result.positionDate)}. Volte a hoje para registrar movimentos.</p>}
      <div className="grid min-w-0 gap-3 lg:grid-cols-2 lg:items-start">
        {accounts.map(account => <Account key={account.itemId ?? account.balanceId}
          account={account} historical={historical} statement={result} {...props} />)}
      </div>
    </section>
  )
}
