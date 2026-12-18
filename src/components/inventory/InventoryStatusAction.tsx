import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { generateIdempotencyKey, OPERATIONAL_STATUS_LABELS } from '../../domain/acquisitions'
import type { InventoryItemRecord, ItemOperationalStatus } from '../../domain/contracts'
import { inventoryStatusTargets } from '../../domain/inventory'
import type { ChangeInventoryStatusInput, InventoryService } from '../../inventory/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { useToast } from '../ui/Toast'

interface Props {
  readonly item: InventoryItemRecord
  readonly companyId: string
  readonly businessDate: string
  readonly change: NonNullable<InventoryService['changeInventoryStatus']>
  readonly locked?: boolean
  readonly inList?: boolean
  readonly onChanged: () => void
  readonly onSessionExpired: () => void
}

export function InventoryStatusAction(props: Props) {
  const [open, setOpen] = useState(false)
  const options = inventoryStatusTargets(props.item.operational_status)
  if (!options.length) return null

  return <>
    <button type="button" className={SECONDARY_BUTTON} disabled={props.locked}
      aria-label={props.inList ? `Mudar situação de ${props.item.sku}` : undefined}
      onClick={() => setOpen(true)}>Mudar situação</button>
    {open && <StatusDialog {...props} options={options} close={() => setOpen(false)} />}
  </>
}

function StatusDialog({ item, companyId, businessDate, options, change, onChanged, onSessionExpired, close }:
  Props & { options: readonly ItemOperationalStatus[]; close: () => void }) {
  const [target, setTarget] = useState(options[0]!)
  const [date, setDate] = useState(businessDate)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<ChangeInventoryStatusInput>()
  const [stale, setStale] = useState(false)
  const inFlight = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const { show } = useToast()
  const needsReason = target === 'own_use' || item.operational_status === 'own_use'

  useLayoutEffect(() => {
    const node = dialog.current!
    const trigger = document.activeElement
    node.showModal()
    return () => {
      node.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [])

  function cancel() {
    if (inFlight.current) return
    close()
    if (stale || pending) onChanged()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || stale || (needsReason && !reason.trim())) return
    const input = pending ?? {
      itemId: item.id, companyId, expectedVersion: item.version, targetStatus: target, businessDate: date,
      reason: reason.trim() || null, idempotencyKey: generateIdempotencyKey('cmp01-status'),
    }
    inFlight.current = true
    setBusy(true)
    setError('')
    const result = await change(input)
    inFlight.current = false
    setBusy(false)
    if (result.ok) {
      close()
      onChanged()
      show('Situação da unidade atualizada.', 'success')
      return
    }
    if (result.code === 'session_expired') return onSessionExpired()
    setError(result.message)
    setStale(result.code === 'version_conflict' || result.code === 'status_locked')
    setPending(result.code === 'network' || result.code === 'unknown' ? input : undefined)
  }

  return <dialog ref={dialog} className="hm-confirm-dialog" aria-labelledby={heading} aria-busy={busy}
    onCancel={event => { event.preventDefault(); cancel() }}>
    <h2 id={heading}>Mudar situação</h2>
    <p className="[overflow-wrap:anywhere]">{item.title} · {item.sku}</p>
    <form onSubmit={submit} className="grid min-w-0 gap-3 pt-3">
      <fieldset className="grid min-w-0 gap-3" disabled={busy || !!pending || stale}>
        <label className={FIELD_LABEL + ' grid gap-1.5'}>Nova situação
          <select className={FIELD} aria-label="Nova situação" value={target} onChange={event => {
            const status = options.find(option => option === event.target.value)
            if (status) setTarget(status)
          }}>
            {options.map(option => <option key={option} value={option}>{OPERATIONAL_STATUS_LABELS[option]}</option>)}
          </select>
        </label>
        <label className={FIELD_LABEL + ' grid gap-1.5'}>Data da mudança
          <input className={FIELD} type="date" min="1970-01-01" max={businessDate} value={date} required
            onChange={event => setDate(event.target.value)} />
        </label>
        <label className={FIELD_LABEL + ' grid gap-1.5'}>{needsReason ? 'Motivo' : 'Motivo (opcional)'}
          <textarea className={FIELD} rows={2} maxLength={240} required={needsReason} value={reason}
            onChange={event => setReason(event.target.value)} />
        </label>
      </fieldset>
      {target === 'own_use' && <p className="text-sm">A unidade sairá do estoque pelo custo, sem movimentar o caixa.</p>}
      {error && <p role="alert" className="[overflow-wrap:anywhere]">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={cancel}>
          {stale || pending ? 'Fechar e atualizar' : 'Cancelar'}
        </button>
        <button className={PRIMARY_BUTTON} disabled={busy || stale || (needsReason && !reason.trim())}>
          {busy ? 'Salvando…' : pending ? 'Reenviar mesma mudança' : 'Confirmar mudança'}
        </button>
      </div>
    </form>
  </dialog>
}
