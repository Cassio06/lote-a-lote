import { useRef, useState, type FormEvent } from 'react'
import { formatIsoDatePtBr, generateIdempotencyKey, parseBrlInputToCents } from '../../domain/acquisitions'
import { OBLIGATION_STATUS_LABELS, PAYMENT_METHOD_OPTIONS, type PaymentMethod } from '../../domain/finance'
import { isUncertainSaleOutcome } from '../../sales/types'
import {
  formatWarrantyMoney, warrantyCostTypes,
  type WarrantyCost, type WarrantyCostEvent, type WarrantyCostOperations, type WarrantyCostTarget, type WarrantyCostType,
} from '../../sales/warrantyCosts'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'

const label = FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'
const actions = 'flex flex-wrap gap-2'
const editorClass = 'grid min-w-0 gap-3 [&_input]:scroll-mb-24 [&_button]:scroll-mb-24'
type Editor = 'add' | WarrantyCost

function readMarker(key: string) {
  try { return sessionStorage.getItem(key) } catch { return null }
}

export function WarrantyCaseCosts({ target, today, costs, service, locked, onRefresh, onSessionExpired }: {
  target: WarrantyCostTarget
  today: string
  costs: WarrantyCost[]
  service: Pick<WarrantyCostOperations, 'manageWarrantyCost' | 'checkWarrantyCost'>
  locked: boolean
  onRefresh: () => void
  onSessionExpired: () => void
}) {
  const storageKey = 'gar02:manage_warranty_cost:' + [target.companyId, target.saleId, target.caseId].join(':')
  const [pending, setPending] = useState(() => readMarker(storageKey))
  const [editor, setEditor] = useState<Editor | null>(null)
  const [payNow, setPayNow] = useState(true)
  const [working, setWorking] = useState(false)
  const [canAbandon, setCanAbandon] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const activeRequest = useRef(false)
  const disabled = locked || working || !!pending

  function clearMarker() {
    try { sessionStorage.removeItem(storageKey) } catch { /* Permite continuar na aba atual. */ }
    setPending(null)
    setCanAbandon(false)
  }

  async function submit(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault()
    if (disabled || activeRequest.current || !editor) return
    const form = new FormData(formEvent.currentTarget)
    const field = (name: string) => String(form.get(name) ?? '').trim()
    let event: WarrantyCostEvent
    if (editor === 'add') {
      const amount = parseBrlInputToCents(field('amount'))
      if (!amount.ok || amount.value === null || amount.value <= 0 || !field('description')) {
        setError('Informe a descrição e um valor maior que zero.')
        return
      }
      event = { action: 'add', type: field('type') as WarrantyCostType, date: field('date'),
        description: field('description'), amountCents: amount.value,
        ...(payNow ? { method: field('method') as PaymentMethod } : { dueOn: field('dueOn') }) }
    } else {
      const reason = field('reason')
      if (!reason) { setError('Informe o motivo do cancelamento.'); return }
      event = { action: 'cancel', id: editor.id, version: editor.version, reason }
    }
    const key = generateIdempotencyKey('gar02')
    try { sessionStorage.setItem(storageKey, key) } catch { /* A chave também fica no estado desta aba. */ }
    activeRequest.current = true
    setPending(key)
    setWorking(true)
    setError('')
    setNotice('')
    try {
      const result = await service.manageWarrantyCost(target, key, event)
      if (result.ok) {
        clearMarker()
        setEditor(null)
        setNotice(event.action === 'add' ? 'Custo registrado.' : 'Custo cancelado.')
        onRefresh()
      } else if (result.code === 'session_expired') {
        onSessionExpired()
      } else if (!isUncertainSaleOutcome(result.code)) {
        clearMarker()
        setError(result.message)
        if (result.code === 'version_conflict') {
          setEditor(null)
          onRefresh()
        }
      }
    } finally {
      setWorking(false)
      activeRequest.current = false
    }
  }

  async function verify(abandon = false) {
    if (!pending || activeRequest.current) return
    activeRequest.current = true
    setWorking(true)
    setError('')
    try {
      const result = await service.checkWarrantyCost(target.companyId, pending, abandon)
      if (!result.ok) {
        if (result.code === 'session_expired') onSessionExpired()
        else setError(result.message)
      } else if (result.data === 'committed' || result.data === 'abandoned') {
        clearMarker()
        setEditor(null)
        if (result.data === 'committed') {
          setNotice('Custo confirmado no servidor.')
          onRefresh()
        } else setNotice('Tentativa encerrada. Você pode iniciar um novo registro.')
      } else {
        setCanAbandon(result.data === 'not_found')
        setError(result.data === 'not_found' ? 'O servidor ainda não encontrou a tentativa.' : 'O servidor ainda está processando a tentativa.')
      }
    } finally {
      setWorking(false)
      activeRequest.current = false
    }
  }

  function open(next: Editor) {
    setEditor(next)
    setError('')
    setNotice('')
    setPayNow(true)
  }

  return (
    <section aria-label="Custos do atendimento" className="grid min-w-0 gap-3 border-t border-[var(--hm-border)] pt-3">
      <h4 className="font-semibold">Custos do atendimento</h4>
      {!costs.length && <p>Nenhum custo registrado.</p>}
      {costs.length > 0 && <ul className="grid gap-2">
        {costs.map(cost => <li key={cost.id} className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-40">
            <strong className="break-words">{cost.description}</strong>
            <p>{warrantyCostTypes[cost.type]} · {formatIsoDatePtBr(cost.date)} · {OBLIGATION_STATUS_LABELS[cost.status]}</p>
            {cost.dueOn && <p>Vencimento em {formatIsoDatePtBr(cost.dueOn)}</p>}
            {cost.cancelReason && <p>Motivo do cancelamento · {cost.cancelReason}</p>}
          </div>
          <strong className="tabular-nums">{formatWarrantyMoney(cost.amountCents)}</strong>
          {cost.status === 'open' && !editor && <button type="button" className={SECONDARY_BUTTON}
            disabled={disabled} onClick={() => open(cost)}>Cancelar custo</button>}
        </li>)}
      </ul>}
      {pending && <div className={editorClass}>
        <p role="status">{working ? 'Consultando o servidor…' : 'A confirmação do custo está pendente.'}</p>
        <div className={actions}>
          <button type="button" className={SECONDARY_BUTTON} disabled={working} onClick={() => void verify()}>Verificar custo no servidor</button>
          {canAbandon && <button type="button" className={SECONDARY_BUTTON} disabled={working}
            onClick={() => void verify(true)}>Encerrar tentativa</button>}
        </div>
      </div>}
      {!editor && !pending && <button type="button" className={SECONDARY_BUTTON + ' justify-self-start'}
        disabled={disabled} onClick={() => open('add')}>Adicionar custo</button>}
      {editor && <form className={pending ? 'hidden' : editorClass} onSubmit={submit}>
        {editor === 'add' ? <>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className={label}>Tipo de custo
              <select className={FIELD} name="type">{Object.entries(warrantyCostTypes)
                .map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select>
            </label>
            <label className={label}>Data do custo
              <input className={FIELD} name="date" type="date" required min="1970-01-01" max={today} defaultValue={today} />
            </label>
          </div>
          <label className={label}>Descrição do custo<input className={FIELD} name="description" required maxLength={240} /></label>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className={label}>Valor do custo (R$)<input className={FIELD} name="amount" required inputMode="decimal" /></label>
            <label className={label}>Pagamento
              <select aria-label="Pagamento" className={FIELD} value={payNow ? 'now' : 'later'} onChange={e => setPayNow(e.target.value === 'now')}>
                <option value="now">Pago agora</option><option value="later">A pagar</option>
              </select>
            </label>
            {payNow ? <label className={label}>Forma de pagamento
              <select className={FIELD} name="method" defaultValue="pix">{PAYMENT_METHOD_OPTIONS.map(method =>
                <option key={method.value} value={method.value}>{method.label}</option>)}</select>
            </label> : <label className={label}>Vencimento
              <input className={FIELD} name="dueOn" type="date" min="1970-01-01" defaultValue={today} required />
            </label>}
          </div>
          {payNow && <p>A baixa entra no caixa de {formatIsoDatePtBr(today)}.</p>}
        </> : <label className={label}>Motivo do cancelamento
          <input className={FIELD} name="reason" maxLength={500} required />
        </label>}
        <div className={actions}>
          <button className={PRIMARY_BUTTON} type="submit" disabled={disabled}>{editor === 'add' ? 'Registrar custo' : 'Confirmar cancelamento'}</button>
          <button className={SECONDARY_BUTTON} type="button" onClick={() => { setEditor(null); setError('') }}>Voltar</button>
        </div>
      </form>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  )
}
