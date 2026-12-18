import { useEffect, useId, useState, type FormEvent } from 'react'
import {
  formatSupplierDocument, normalizeSupplierName, similarSuppliers, supplierKindLabels, validSupplierDocument,
  type SupplierChange, type SupplierDetail, type SupplierFields, type SupplierKind, type SupplierSummary,
} from '../../acquisitions/suppliers'
import type { ServiceResult } from '../../acquisitions/types'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { useSupplierList, type SupplierOperations, type SupplierUI } from './useSupplierOperations'

const surface = 'hm-surface grid min-w-0 gap-4 rounded-2xl p-4 text-sm [overflow-wrap:anywhere] sm:p-6'
const row = 'flex min-w-0 flex-wrap items-center gap-2'
const label = `${FIELD_LABEL} grid min-w-0 gap-1.5`
const heading = 'text-base font-bold text-[var(--hm-text)]'
const muted = 'text-[var(--hm-text-secondary)]'

export function SupplierPending({ operations }: { operations: SupplierOperations }) {
  const [confirm, setConfirm] = useState(false)
  if (!operations.pending && !operations.message) return null
  return <aside className={surface} aria-label="Gravação de fornecedores">
    {operations.pending && <>
      <p role="status">{operations.busy ? 'Confirmando gravação…' : 'Há uma gravação de fornecedor ou procedência a verificar.'}</p>
      <div className={row}>
        <button className={SECONDARY_BUTTON} disabled={operations.busy} onClick={() => void operations.reconcile(false)}>Verificar no servidor</button>
        <button className={SECONDARY_BUTTON} disabled={operations.busy} onClick={() => setConfirm(true)}>Cancelar tentativa pendente</button>
      </div>
    </>}
    {operations.message && <p role="status">{operations.message}</p>}
    <ConfirmDialog open={confirm && !!operations.pending} title="Cancelar a tentativa pendente?"
      description="Se o servidor já gravou os dados, a confirmação será recuperada. Caso contrário, a tentativa será encerrada."
      confirmLabel="Cancelar tentativa" cancelLabel="Voltar" tone="danger" onCancel={() => setConfirm(false)}
      onConfirm={() => { setConfirm(false); void operations.reconcile(true) }} />
  </aside>
}

function SupplierReadError({ message, retry }: { message: string; retry: () => void }) {
  return <div className={row}><p role="alert">{message}</p><button className={SECONDARY_BUTTON} onClick={retry}>Tentar novamente</button></div>
}

function SupplierName({ supplier }: { supplier: SupplierSummary }) {
  return <>{supplier.name}{supplier.masked_document ? ` · ${supplier.masked_document}` : ''}{supplier.archived ? ' · Arquivado' : ''}</>
}

export function SuppliersPanel({ ui, onOpenAcquisition, initialSupplierId }: {
  ui: SupplierUI
  onOpenAcquisition: (acquisitionId: string, supplierId: string) => void
  initialSupplierId?: string
}) {
  const [selectedId, setSelectedId] = useState(initialSupplierId)
  const [editor, setEditor] = useState<{ legacyName?: string }>()
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [history, setHistory] = useState<ServiceResult<readonly string[]>>()
  const [attempt, setAttempt] = useState(0)
  const { companyId, service, operations } = ui
  const { onSessionExpired, revision } = operations
  const { state: list, retry } = useSupplierList(ui)

  useEffect(() => {
    let active = true
    void service.history(companyId).then(result => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') onSessionExpired()
      setHistory(result)
    })
    return () => { active = false }
  }, [companyId, service, revision, attempt, onSessionExpired])

  if (selectedId) return <SupplierProfile key={selectedId} ui={ui} supplierId={selectedId}
    close={() => setSelectedId(undefined)} openSupplier={setSelectedId} openAcquisition={id => onOpenAcquisition(id, selectedId)} />

  const suppliers = list?.ok ? list.data : []
  const needle = normalizeSupplierName(query)
  const filtered = suppliers.filter(supplier => (showArchived || !supplier.archived) &&
    normalizeSupplierName(supplier.name).includes(needle))
  const locked = !!operations.pending
  function open(id: string) {
    setEditor(undefined)
    setSelectedId(id)
  }

  return <>
    <section className={surface} aria-labelledby="suppliers-heading">
      <div className={`${row} justify-between`}>
        <h2 className={heading} id="suppliers-heading">Fornecedores</h2>
        <button className={PRIMARY_BUTTON} disabled={!!editor || locked || !list?.ok} onClick={() => setEditor({})}>Novo fornecedor</button>
      </div>
      {editor && editor.legacyName === undefined && <SupplierForm ui={ui} suppliers={suppliers} onSaved={open}
        onExisting={open} onCancel={() => setEditor(undefined)} />}
      <div className={`${row} justify-between`}>
        <label className={`${label} flex-1 basis-48`}>Buscar fornecedor
          <input className={FIELD} type="search" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <label className="inline-flex min-h-11 items-center gap-2 self-end">
          <input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} /> Mostrar arquivados
        </label>
      </div>
      {!list && <p role="status">Carregando fornecedores…</p>}
      {list && !list.ok && <SupplierReadError message={list.message} retry={retry} />}
      {list?.ok && (filtered.length ? <ul className="divide-y divide-[var(--hm-border)]">
        {filtered.map(supplier => <li key={supplier.id} className={`${row} justify-between py-2`}>
          <div className="min-w-0 flex-1 basis-40"><strong><SupplierName supplier={supplier} /></strong>
            <p className={muted}>{supplierKindLabels[supplier.kind]}</p></div>
          <button className={SECONDARY_BUTTON} aria-label={`Abrir ficha de ${supplier.name}`}
            onClick={() => open(supplier.id)}>Abrir ficha</button>
        </li>)}
      </ul> : <p>Nenhum fornecedor encontrado.</p>)}
    </section>
    <section className={surface} aria-labelledby="supplier-history-heading">
      <h2 className={heading} id="supplier-history-heading">Nomes usados em compras antigas</h2>
      {!history && <p role="status">Carregando os nomes…</p>}
      {history && !history.ok && <SupplierReadError message={history.message} retry={() => setAttempt(value => value + 1)} />}
      {history?.ok && (history.data.length ? <ul className="divide-y divide-[var(--hm-border)]">
        {history.data.map(name => <li key={name} className="grid min-w-0 gap-2 py-2">
          <div className={`${row} justify-between`}><strong>{name}</strong>
            <button className={SECONDARY_BUTTON} disabled={!!editor || locked || !list?.ok}
              aria-label={`Criar e ligar ${name}`} onClick={() => setEditor({ legacyName: name })}>Criar e ligar</button></div>
          {editor?.legacyName === name && <SupplierForm ui={ui} suppliers={suppliers} legacyName={name}
            onSaved={open} onExisting={open} onCancel={() => setEditor(undefined)} />}
        </li>)}
      </ul> : <p>Nenhuma compra antiga com nome de fornecedor a vincular.</p>)}
    </section>
  </>
}

function SupplierProfile({ ui, supplierId, close, openSupplier, openAcquisition }: {
  ui: SupplierUI; supplierId: string; close: () => void; openSupplier: (id: string) => void; openAcquisition: (id: string) => void
}) {
  const [state, setState] = useState<ServiceResult<SupplierDetail>>()
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const { companyId, service, operations } = ui
  const { onSessionExpired, revision } = operations

  useEffect(() => {
    let active = true
    void service.detail(companyId, supplierId).then(result => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') onSessionExpired()
      setState(result)
    })
    return () => { active = false }
  }, [service, companyId, supplierId, revision, retry, onSessionExpired])

  async function updateArchive(detail: SupplierDetail) {
    setConfirm(false)
    setError('')
    const result = await operations.submit('manage_suppliers', key => service.manage(companyId, key, {
      action: detail.archived ? 'reactivate' : 'archive', supplierId, version: detail.version,
    }))
    if (!result.ok) setError(result.message)
  }

  const detail = state?.ok ? state.data : null
  return <section className={surface} aria-labelledby="supplier-profile-heading">
    <div className={`${row} justify-between`}>
      <h2 id="supplier-profile-heading" className={heading}>{detail?.name ?? 'Ficha do fornecedor'}</h2>
      <button className={SECONDARY_BUTTON} onClick={close}>Voltar aos fornecedores</button>
    </div>
    {!state && <p role="status">Carregando ficha…</p>}
    {state && !state.ok && <SupplierReadError message={state.message} retry={() => setRetry(value => value + 1)} />}
    {detail && <>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div><dt className={muted}>Tipo</dt><dd>{supplierKindLabels[detail.kind]}{detail.archived ? ' · Arquivado' : ''}</dd></div>
        <div><dt className={muted}>{detail.kind === 'person' ? 'CPF' : 'CNPJ'}</dt>
          <dd>{detail.taxDocument ? formatSupplierDocument(detail.kind, detail.taxDocument, false) : 'Não informado'}</dd></div>
        {detail.phone && <div><dt className={muted}>Telefone</dt><dd>{detail.phone}</dd></div>}
        {detail.city && <div><dt className={muted}>Cidade</dt><dd>{detail.city}</dd></div>}
        {detail.note && <div><dt className={muted}>Observação</dt><dd className="whitespace-pre-wrap">{detail.note}</dd></div>}
      </dl>
      <div className={row}>
        <button className={PRIMARY_BUTTON} disabled={editing || !!operations.pending} onClick={() => setEditing(true)}>Editar fornecedor</button>
        <button className={SECONDARY_BUTTON} disabled={editing || !!operations.pending}
          onClick={() => setConfirm(true)}>{detail.archived ? 'Reativar fornecedor' : 'Arquivar fornecedor'}</button>
        {error && <>
          <p role="alert">{error}</p>
          <button className={SECONDARY_BUTTON} disabled={!!operations.pending} onClick={() => {
            setError('')
            setRetry(value => value + 1)
          }}>Recarregar ficha</button>
        </>}
      </div>
      <ConfirmDialog open={confirm} title={detail.archived ? 'Reativar fornecedor?' : 'Arquivar fornecedor?'}
        description={detail.archived ? 'O fornecedor voltará à busca de novas compras.' : 'As compras já vinculadas continuam na ficha.'}
        confirmLabel={detail.archived ? 'Reativar' : 'Arquivar'} cancelLabel="Voltar" tone="default"
        onCancel={() => setConfirm(false)} onConfirm={() => void updateArchive(detail)} />
      {editing && <SupplierForm key={detail.version} ui={ui} suppliers={[]} detail={detail} onExisting={openSupplier}
        onSaved={() => setEditing(false)} onCancel={() => { setEditing(false); setRetry(value => value + 1) }} />}
      <h3 className={heading}>Compras vinculadas</h3>
      <dl className="grid gap-2 sm:grid-cols-3">
        <div><dt className={muted}>Total comprado</dt><dd>{detail.unknownCount === detail.purchaseCount && detail.purchaseCount > 0
          ? 'Não informado' : formatBrlCents(BigInt(detail.totalCents))}</dd></div>
        <div><dt className={muted}>Número de compras</dt><dd>{detail.purchaseCount}</dd></div>
        <div><dt className={muted}>Última compra</dt><dd>{detail.lastPurchase ? formatIsoDatePtBr(detail.lastPurchase) : '—'}</dd></div>
      </dl>
      {detail.unknownCount > 0 && <p>{detail.unknownCount} {detail.unknownCount === 1 ? 'compra sem valor informado' : 'compras sem valor informado'}.</p>}
      {detail.purchases.length ? <ul className="divide-y divide-[var(--hm-border)]">
        {detail.purchases.map(purchase => <li key={purchase.id} className={`${row} justify-between py-2`}>
          <a href="#" className="inline-flex min-h-11 items-center font-semibold underline" onClick={event => {
            event.preventDefault()
            openAcquisition(purchase.id)
          }}>{purchase.title}</a>
          <span>{formatIsoDatePtBr(purchase.date)} · {purchase.amountCents === null ? 'Valor não informado' : formatBrlCents(BigInt(purchase.amountCents))}</span>
        </li>)}
      </ul> : <p>Nenhuma compra vinculada.</p>}
    </>}
  </section>
}

export function SupplierForm({ ui, suppliers, quick = false, detail, legacyName, onSaved, onExisting, onCancel }: {
  ui: SupplierUI; suppliers: readonly SupplierSummary[]; quick?: boolean; detail?: SupplierDetail; legacyName?: string
  onSaved: (id: string, name: string) => void; onExisting: (id: string) => void; onCancel: () => void
}) {
  const titleId = useId()
  const [name, setName] = useState(detail?.name ?? legacyName ?? '')
  const [kind, setKind] = useState<SupplierKind>(detail?.kind ?? 'person')
  const [document, setDocument] = useState(detail?.taxDocument ?? '')
  const [phone, setPhone] = useState(detail?.phone ?? '')
  const [city, setCity] = useState(detail?.city ?? '')
  const [note, setNote] = useState(detail?.note ?? '')
  const [review, setReview] = useState<SupplierFields>()
  const [error, setError] = useState('')
  const [duplicateId, setDuplicateId] = useState<string>()
  const { operations, companyId, service } = ui
  const locked = !!operations.pending
  const similar = review ? similarSuppliers(review.name, suppliers) : []

  async function save(change: SupplierChange, supplierName: string) {
    setError('')
    setDuplicateId(undefined)
    const result = await operations.submit('manage_suppliers', key => service.manage(companyId, key, change))
    if (!result.ok) {
      setError(result.message)
      setDuplicateId(result.existingSupplierId)
      return
    }
    if (result.data.supplierId) onSaved(result.data.supplierId, supplierName)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    setDuplicateId(undefined)
    const digits = document.replace(/[./\s-]/g, '')
    if (!name.trim() || (digits && !validSupplierDocument(kind, digits))) {
      setError(!name.trim() ? 'Informe o nome do fornecedor.' : `Informe um ${kind === 'person' ? 'CPF' : 'CNPJ'} válido.`)
      return
    }
    const fields = { name: name.trim(), kind, taxDocument: digits || null, phone: phone.trim() || null,
      city: city.trim() || null, note: note.trim() || null }
    if (detail) void save({ action: 'edit', supplierId: detail.id, version: detail.version, fields }, fields.name)
    else if (similarSuppliers(fields.name, suppliers).length) setReview(fields)
    else void save({ action: 'create', fields, legacyName }, fields.name)
  }

  function selectExisting(id: string, selectedName: string) {
    if (legacyName !== undefined) void save({ action: 'link_history', supplierId: id, legacyName }, selectedName)
    else onExisting(id)
  }

  const field = (text: string, value: string, update: (value: string) => void, maxLength: number) =>
    <label className={label}>{text}<input className={FIELD} value={value} maxLength={maxLength}
      required={text === 'Nome'} inputMode={text === 'CPF (opcional)' || text === 'CNPJ (opcional)' ? 'numeric' : undefined}
      onChange={event => { setReview(undefined); update(event.target.value) }} /></label>

  return <form className="grid min-w-0 gap-3 rounded-xl border border-[var(--hm-border)] p-3" onSubmit={submit} aria-labelledby={titleId}>
    <h3 className={heading} id={titleId}>{detail ? 'Editar ficha' : legacyName !== undefined ? 'Criar fornecedor e ligar compras' : 'Novo fornecedor'}</h3>
    <fieldset disabled={locked} className="grid min-w-0 gap-3 sm:grid-cols-2">
      {field('Nome', name, setName, 160)}
      <label className={label}>Tipo de fornecedor<select className={FIELD} value={kind}
        onChange={event => { setReview(undefined); setKind(event.target.value as SupplierKind) }}>
        <option value="person">Pessoa física</option><option value="company">Empresa</option>
      </select></label>
      {!quick && <>
        {field(kind === 'person' ? 'CPF (opcional)' : 'CNPJ (opcional)', document, setDocument, 18)}
        {field('Telefone (opcional)', phone, setPhone, 30)}
        {field('Cidade (opcional)', city, setCity, 80)}
        {field('Observação (opcional)', note, setNote, 500)}
      </>}
    </fieldset>
    {review && <div className="grid gap-2" role="group" aria-label="Fornecedores com nome parecido">
      <p className="font-semibold">É um destes?</p>
      {similar.map(supplier => <div key={supplier.id} className={row}>
        <span><SupplierName supplier={supplier} /></span>
        {(!quick || !supplier.archived) && <button type="button" className={SECONDARY_BUTTON} disabled={locked}
          onClick={() => supplier.archived ? onExisting(supplier.id) : selectExisting(supplier.id, supplier.name)}>
          {supplier.archived ? 'Ver arquivado' : legacyName !== undefined ? 'Ligar a este fornecedor' : 'Usar este fornecedor'}
        </button>}
      </div>)}
      <button type="button" className={`${PRIMARY_BUTTON} justify-self-start`} disabled={locked}
        onClick={() => void save({ action: 'create', fields: review, legacyName }, review.name)}>Criar outro fornecedor</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {duplicateId && <div className={row}>
      <button type="button" className={SECONDARY_BUTTON} disabled={locked}
        onClick={() => onExisting(duplicateId)}>Abrir fornecedor existente</button>
      {legacyName !== undefined && <button type="button" className={SECONDARY_BUTTON} disabled={locked}
        onClick={() => selectExisting(duplicateId, name)}>Ligar ao fornecedor existente</button>}
    </div>}
    <div className={row}>
      {!review && <button className={PRIMARY_BUTTON} disabled={locked} type="submit">
        {legacyName !== undefined ? 'Salvar e ligar compras' : 'Salvar fornecedor'}</button>}
      <button className={SECONDARY_BUTTON} type="button" disabled={operations.busy} onClick={onCancel}>Cancelar cadastro</button>
    </div>
  </form>
}
