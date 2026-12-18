import { useState, type FormEvent, type ReactNode } from 'react'
import type { CreateAcquisitionInput } from '../../acquisitions/types'
import {
  generateIdempotencyKey, getTodayIsoDate, ITEM_CATEGORY_SUGGESTIONS,
  ITEM_CONDITION_OPTIONS, parseBrlInputToCents,
} from '../../domain/acquisitions'
import type { ItemCondition, MoneyCents } from '../../domain/contracts'
import { computeDistributableBaseCents, PAYMENT_METHOD_OPTIONS, type PaymentMethod } from '../../domain/finance'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON } from '../finance/financeStyles'
import { AcquisitionProvenanceFields, type SupplierChoice } from './AcquisitionProvenance'
import type { SupplierUI } from './useSupplierOperations'

const label = FIELD_LABEL + ' grid content-start gap-1.5'

interface Props {
  companyId: string
  supplierUI?: SupplierUI
  locked: boolean
  saving: boolean
  recovery?: ReactNode
  serverError: string | null
  onSave: (input: CreateAcquisitionInput) => void
}

export function QuickAcquisitionForm({ companyId, supplierUI, locked, saving, recovery, serverError, onSave }: Props) {
  const [mode, setMode] = useState<'open' | 'paid_now'>('paid_now')
  const [supplier, setSupplier] = useState<SupplierChoice | null>(null)
  const [error, setError] = useState('')
  const today = getTodayIsoDate()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked) return
    setError('')
    const fields = new FormData(event.currentTarget)
    const read = (key: string) => String(fields.get(key) ?? '').trim()
    const title = read('title')
    const category = read('category')
    if (!title || !category) {
      setError('Informe título e categoria da unidade.')
      return
    }
    const cost = parseBrlInputToCents(read('cost'))
    const freight = parseBrlInputToCents(read('freight'))
    const price = parseBrlInputToCents(read('price'))
    if (!cost.ok || !freight.ok || !price.ok) {
      setError(!cost.ok ? cost.error : !freight.ok ? freight.error : !price.ok ? price.error : '')
      return
    }
    if (cost.value === null) {
      setError('Informe o custo da compra.')
      return
    }
    const freightMode = freight.value === null ? 'not_declared' : 'additional'
    let total: MoneyCents | null
    try {
      total = computeDistributableBaseCents(cost.value, freight.value, freightMode)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Confira o custo e o frete.')
      return
    }
    if (total === null || total <= 0) {
      setError('Informe um custo total maior que zero para registrar o pagamento.')
      return
    }
    const date = read('date')
    const dueDate = read('due')
    onSave({
      companyId, idempotencyKey: generateIdempotencyKey('cmp01-acq'),
      acquisitionType: 'single_item', title, competenceDate: date,
      contractedAmountCents: cost.value, directFreightCents: freight.value, freightMode,
      allocationMode: 'manual', supplierId: supplier?.id, provenanceNote: read('provenance') || null,
      notes: read('notes') || null,
      items: [{ title, category, condition: read('condition') as ItemCondition,
        allocated_cost_cents: total, listed_price_cents: price.value }],
      paymentSetup: { supplier: {
        mode, amount_cents: total, counterparty_name: supplier?.name ?? null,
        ...(mode === 'paid_now'
          ? { payment_date: date, payment_method: read('method') as PaymentMethod }
          : { due_date: dueDate }),
      } },
    })
  }

  return <form className="hm-surface grid min-w-0 max-w-3xl gap-4 rounded-2xl p-4 sm:p-6" onSubmit={submit}>
    <fieldset className="grid min-w-0 gap-4 disabled:opacity-70" disabled={locked}>
      <label className={label}>Título
        <input className={FIELD} name="title" required maxLength={160} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>Categoria
          <input className={FIELD} name="category" required maxLength={80} list="quick-acquisition-categories" />
          <datalist id="quick-acquisition-categories">
            {ITEM_CATEGORY_SUGGESTIONS.map(category => <option key={category} value={category} />)}
          </datalist>
        </label>
        <label className={label}>Condição
          <select className={FIELD} name="condition" aria-label="Condição" defaultValue="used">
            {ITEM_CONDITION_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className={label}>Custo (R$)
          <input className={FIELD} name="cost" inputMode="decimal" required />
        </label>
        <label className={label}>Data da compra
          <input className={FIELD} name="date" type="date" min="1970-01-01" max={today} defaultValue={today} required />
        </label>
      </div>
      {supplierUI && <AcquisitionProvenanceFields ui={supplierUI} supplierId={supplier?.id ?? null}
        onSupplier={setSupplier} locked={locked} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>Pagamento
          <select className={FIELD} aria-label="Pagamento" value={mode} onChange={event => setMode(event.target.value === 'open' ? 'open' : 'paid_now')}>
            <option value="paid_now">Pago agora</option>
            <option value="open">A pagar</option>
          </select>
        </label>
        {mode === 'paid_now' ? <label className={label}>Forma de pagamento
          <select className={FIELD} name="method" aria-label="Forma de pagamento" defaultValue="pix">
            {PAYMENT_METHOD_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label> : <label className={label}>Vencimento
          <input className={FIELD} name="due" type="date" min="1970-01-01" required />
        </label>}
      </div>
      <details className="rounded-xl border border-[var(--hm-border)]">
        <summary className="min-h-11 cursor-pointer p-3 text-sm font-semibold">Mais detalhes</summary>
        <div className="grid min-w-0 gap-3 px-3 pb-3 sm:grid-cols-2">
          <label className={label}>Frete adicional (R$)
            <input className={FIELD} name="freight" inputMode="decimal" />
          </label>
          <label className={label}>Preço anunciado (R$)
            <input className={FIELD} name="price" inputMode="decimal" />
          </label>
          <label className={label}>Observação
            <textarea className={FIELD} name="notes" rows={2} maxLength={1000} />
          </label>
          <label className={label}>Procedência
            <textarea className={FIELD} name="provenance" rows={2} maxLength={1000} />
          </label>
        </div>
      </details>
    </fieldset>
    {(error || serverError) && <p role="alert">{error || serverError}</p>}
    {recovery}
    <button className={PRIMARY_BUTTON + ' justify-self-start'} disabled={locked}>
      {saving ? 'Salvando compra…' : 'Salvar compra'}
    </button>
  </form>
}
