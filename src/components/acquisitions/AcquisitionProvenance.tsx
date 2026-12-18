import { useId, useState } from 'react'
import { normalizeSupplierName, provenanceHelp, type ProvenanceFields } from '../../acquisitions/suppliers'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { SupplierForm } from './SuppliersPanel'
import { useSupplierList, type SupplierUI } from './useSupplierOperations'

export interface SupplierChoice {
  readonly id: string
  readonly name: string
}

export function AcquisitionProvenanceFields({ ui, supplierId, note, onSupplier, onNote, locked = false }: {
  ui: SupplierUI; supplierId: string | null; note?: string; onSupplier: (supplier: SupplierChoice | null) => void
  onNote?: (note: string) => void; locked?: boolean
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<SupplierChoice>()
  const { state, retry } = useSupplierList(ui)
  const suppliers = state?.ok ? state.data : []
  const needle = normalizeSupplierName(query)
  const options = suppliers.filter(supplier => supplier.id === supplierId ||
    (!supplier.archived && normalizeSupplierName(supplier.name).includes(needle)))

  return <div className="grid min-w-0 gap-3 [overflow-wrap:anywhere]">
    <label className={`${FIELD_LABEL} grid gap-1.5`}>Buscar fornecedor da compra
      <input className={FIELD} type="search" value={query} onChange={event => setQuery(event.target.value)} disabled={locked} />
    </label>
    <div className={`${FIELD_LABEL} grid gap-1.5`}>
      <label htmlFor={`${id}-supplier`}>Fornecedor (opcional)</label>
      <select id={`${id}-supplier`} className={FIELD} value={supplierId ?? ''} disabled={locked || !state?.ok}
        onChange={event => onSupplier(options.find(supplier => supplier.id === event.target.value) ?? null)}>
        <option value="">Sem fornecedor</option>
        {supplierId && !options.some(supplier => supplier.id === supplierId) &&
          <option value={supplierId}>{created?.id === supplierId ? created.name : 'Fornecedor vinculado'}</option>}
        {options.map(supplier => <option key={supplier.id} value={supplier.id}>
          {supplier.name}{supplier.masked_document ? ` · ${supplier.masked_document}` : ''}{supplier.archived ? ' · Arquivado' : ''}
        </option>)}
      </select>
    </div>
    {!state && <p role="status" className="text-sm">Carregando fornecedores…</p>}
    {state && !state.ok && <div className="flex flex-wrap items-center gap-2 text-sm">
      <p role="alert">{state.message}</p><button type="button" className={SECONDARY_BUTTON} onClick={retry}>Tentar novamente</button>
    </div>}
    {onNote && (creating ? <SupplierForm ui={ui} suppliers={suppliers} quick onCancel={() => setCreating(false)}
      onSaved={(id, name) => { setCreated({ id, name }); onSupplier({ id, name }); setCreating(false) }}
      onExisting={id => { onSupplier(suppliers.find(supplier => supplier.id === id) ?? null); setCreating(false) }} /> :
      <button type="button" className={`${SECONDARY_BUTTON} justify-self-start`} disabled={locked || !!ui.operations.pending || !state?.ok}
        onClick={() => setCreating(true)}>Cadastrar fornecedor rápido</button>)}
    {onNote && <div className={`${FIELD_LABEL} grid min-w-0 gap-1.5`}>
      <label htmlFor={`${id}-note`}>Procedência (opcional)</label>
      <textarea id={`${id}-note`} className={FIELD} rows={3} maxLength={1000} aria-describedby={`${id}-help`} disabled={locked}
        value={note} onChange={event => onNote(event.target.value)} />
      <span id={`${id}-help`} className="font-normal text-[var(--hm-text-secondary)]">{provenanceHelp}</span>
    </div>}
  </div>
}

export function AcquisitionProvenanceEditor({ ui, acquisitionId, saved }: {
  ui: SupplierUI; acquisitionId: string; saved: ProvenanceFields
}) {
  const [supplierId, setSupplierId] = useState(saved.supplierId)
  const [note, setNote] = useState(saved.provenanceNote ?? '')
  const [error, setError] = useState('')
  const changed = supplierId !== saved.supplierId || (note.trim() || null) !== saved.provenanceNote
  const { operations, service, companyId } = ui

  async function save() {
    setError('')
    const result = await operations.submit('update_acquisition_provenance', key => service.updateProvenance(companyId, key,
      acquisitionId, { supplierId, provenanceNote: note.trim() || null }))
    if (!result.ok) setError(result.message)
  }

  return <section className="hm-surface grid min-w-0 gap-3 rounded-2xl p-4 sm:p-6" aria-labelledby="acquisition-provenance-heading">
    <h2 className="font-bold" id="acquisition-provenance-heading">Fornecedor e procedência</h2>
    <AcquisitionProvenanceFields ui={ui} supplierId={supplierId} note={note} onSupplier={supplier => setSupplierId(supplier?.id ?? null)}
      onNote={setNote} locked={!!operations.pending} />
    {error && <p role="alert" className="text-sm">{error}</p>}
    <button className={`${PRIMARY_BUTTON} justify-self-start`} disabled={!changed || !!operations.pending}
      onClick={() => void save()}>Salvar fornecedor e procedência</button>
  </section>
}
