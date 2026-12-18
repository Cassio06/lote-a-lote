import { useContext, useEffect, useId, useState } from 'react'
import type { FormEvent } from 'react'
import { DocumentsContext } from '../../documents/documentsContext'
import {
  documentAccept, documentLinks, documentPageSize, documentTypes,
  type DocumentFilters, type DocumentLink, type DocumentLinkType, type DocumentRow,
  type DocumentsService, type DocumentType,
} from '../../documents/documentsService'

const card = 'min-w-0 space-y-4 rounded-xl border border-[var(--hm-border)] bg-[var(--hm-surface)] p-3 sm:p-4'
const field = 'block min-h-11 w-full min-w-0 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-bg)] px-3 text-sm text-[var(--hm-text)]'
const label = 'block min-w-0 space-y-1 text-sm font-medium'
const button = 'min-h-11 max-w-full rounded-lg border border-[var(--hm-border)] px-3 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60'

type Scope = { companyId: string; service: DocumentsService }
type DocumentPage = Awaited<ReturnType<DocumentsService['query']>>

function messageFor(error: unknown) {
  return error instanceof Error ? error.message : 'Não foi possível concluir. Tente novamente.'
}

function monthToday() {
  const today = new Date()
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`
}

function DocumentTypeOptions() {
  return Object.entries(documentTypes).map(([value, title]) => <option key={value} value={value}>{title}</option>)
}

function AttachmentForm({ companyId, service, link, initialMonth, onUploaded }: Scope & {
  link?: DocumentLink
  initialMonth?: string
  onUploaded: () => void
}) {
  const [progress, setProgress] = useState<number | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const busy = progress !== null

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const values = new FormData(form)
    const fileInput = form.elements.namedItem('file') as HTMLInputElement
    const file = fileInput.files?.[0]
    if (!file) return

    setError('')
    setNotice('')
    setProgress(0)
    try {
      const result = await service.upload(companyId, {
        file, link, month: String(values.get('month')), type: values.get('type') as DocumentType,
        description: String(values.get('description')).trim(),
      }, setProgress)
      form.reset()
      setNotice(result.duplicate ? 'Arquivo já anexado.' : 'Documento anexado.')
      onUploaded()
    } catch (error) {
      setError(messageFor(error))
    } finally {
      setProgress(null)
    }
  }

  return (
    <form aria-label="Anexar documento" onSubmit={submit} className="space-y-3">
      <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className={`${label} sm:col-span-2`}>
          <span>Arquivo</span>
          <input name="file" type="file" required accept={documentAccept} className={`${field} py-2`} />
        </label>
        <label className={label}>
          <span>Tipo de documento</span>
          <select className={field} name="type" defaultValue="other"><DocumentTypeOptions /></select>
        </label>
        <label className={label}>
          <span>Mês de referência</span>
          <input className={field} name="month" type="month" required min="0001-01" max="9999-12" defaultValue={initialMonth?.slice(0, 7) ?? monthToday()} />
        </label>
        <label className={`${label} sm:col-span-2`}>
          <span>Descrição (opcional)</span>
          <input className={field} name="description" maxLength={1000} />
        </label>
        <div><button className={button} type="submit">Anexar</button></div>
      </fieldset>
      <p className="text-sm text-[var(--hm-text-secondary)]">PDF, JPG, PNG, WEBP, XML ou TXT. Até 10 MB por arquivo.</p>
      {busy && (
        <div role="status" className="space-y-1 text-sm">
          <p>{progress === 100 ? 'Registrando documento…' : `Enviando… ${progress}%`}</p>
          <progress className="block max-w-full" aria-label="Progresso do envio" value={progress} max={100} />
        </div>
      )}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {error && <p role="alert" className="text-sm">{error}</p>}
    </form>
  )
}

function ResultRow({ companyId, service, row, onArchived }: Scope & { row: DocumentRow; onArchived: () => void }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [year, month] = row.reference_month.split('-')

  async function run(action: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await action()
    } catch (error) {
      setError(messageFor(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="min-w-0 space-y-2 border-t border-[var(--hm-border)] py-3">
      <p className="break-words text-sm font-semibold">{row.original_name}</p>
      <p className="text-sm text-[var(--hm-text-secondary)]">
        {documentTypes[row.document_type]} · {month}/{year}{row.link_type && ` · ${documentLinks[row.link_type]}`}
      </p>
      {row.description && <p className="break-words text-sm">{row.description}</p>}
      <div className="flex flex-wrap gap-2">
        {confirming ? (
          <>
            <button type="button" className={button} disabled={busy} onClick={() => void run(async () => {
              await service.archive(companyId, row.id)
              onArchived()
            })}>Confirmar arquivamento</button>
            <button type="button" className={button} disabled={busy} onClick={() => setConfirming(false)}>Cancelar</button>
          </>
        ) : (
          <>
            <button type="button" className={button} disabled={busy} onClick={() => void run(async () => {
              const url = await service.signedUrl(row)
              const anchor = document.createElement('a')
              anchor.href = url
              anchor.rel = 'noopener noreferrer'
              anchor.click()
            })}>Abrir</button>
            <button type="button" className={button} disabled={busy} onClick={() => setConfirming(true)}>Arquivar</button>
          </>
        )}
      </div>
      {error && <p role="alert" className="break-words text-sm">{error}</p>}
    </li>
  )
}

function DocumentResults({ companyId, service, filters, revision }: Scope & {
  filters: DocumentFilters
  revision: number
}) {
  const [page, setPage] = useState(0)
  const [reload, setReload] = useState(0)
  const [state, setState] = useState<{ request: string; data?: DocumentPage; error?: string }>()
  const request = `${page}:${reload}:${revision}`

  useEffect(() => {
    let active = true
    void service.query(companyId, filters, page * documentPageSize).then(
      data => { if (active) setState({ request, data }) },
      error => { if (active) setState({ request, error: messageFor(error) }) },
    )
    return () => { active = false }
  }, [companyId, filters, page, request, service])

  if (state?.request !== request) return <p role="status" className="text-sm">Carregando documentos…</p>
  if (state.error) return (
    <div className="space-y-2">
      <p role="alert" className="text-sm">{state.error}</p>
      <button type="button" className={button} onClick={() => setReload(reload + 1)}>Tentar novamente</button>
    </div>
  )
  const data = state.data!
  return (
    <>
      {data.rows.length > 0
        ? <ul>{data.rows.map(row => (
          <ResultRow key={row.id} {...{ companyId, service, row }} onArchived={() => setReload(value => value + 1)} />
        ))}</ul>
        : <p className="text-sm text-[var(--hm-text-secondary)]">Nenhum documento encontrado.</p>}
      {(page > 0 || data.has_more) && (
        <div aria-label="Páginas de documentos" className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button>
          <span className="text-sm">Página {page + 1}</span>
          <button type="button" className={button} disabled={!data.has_more} onClick={() => setPage(page + 1)}>Próxima</button>
        </div>
      )}
    </>
  )
}

function AttachmentWorkspace({ companyId, service, link, initialMonth }: Scope & { link: DocumentLink; initialMonth?: string }) {
  const [showForm, setShowForm] = useState(false)
  const [revision, setRevision] = useState(0)
  const [filters] = useState<DocumentFilters>({ linkType: link.type, linkId: link.id })
  const heading = useId()

  return (
    <section aria-labelledby={heading} className={card}>
      <h3 id={heading} className="text-base font-semibold">Documentos</h3>
      <button type="button" className={button} aria-expanded={showForm} onClick={() => setShowForm(!showForm)}>
        {showForm ? 'Ocultar formulário' : 'Anexar documento'}
      </button>
      <div hidden={!showForm}>
        {showForm && <AttachmentForm {...{ companyId, service, link, initialMonth }} onUploaded={() => setRevision(value => value + 1)} />}
      </div>
      <DocumentResults {...{ companyId, service, filters, revision }} />
    </section>
  )
}

export function DocumentsBlock({ companyId, link, initialMonth }: { companyId: string; link: DocumentLink; initialMonth?: string }) {
  const service = useContext(DocumentsContext)
  if (!service) return null
  return <AttachmentWorkspace key={`${companyId}:${link.type}:${link.id}`} {...{ companyId, service, link, initialMonth }} />
}

function SearchWorkspace({ companyId, service }: Scope) {
  const [search, setSearch] = useState<{ filters: DocumentFilters; revision: number }>({ filters: {}, revision: 0 })
  const [revision, setRevision] = useState(0)
  const [showForm, setShowForm] = useState(false)
  const [suppliers, setSuppliers] = useState<Awaited<ReturnType<DocumentsService['suppliers']>>>([])
  const [supplierError, setSupplierError] = useState('')
  const [linkType, setLinkType] = useState('')
  const [filterError, setFilterError] = useState('')

  useEffect(() => {
    let active = true
    void service.suppliers(companyId).then(
      data => { if (active) setSuppliers(data) },
      error => { if (active) setSupplierError(messageFor(error)) },
    )
    return () => { active = false }
  }, [companyId, service])

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const linkId = String(values.get('linkId') ?? '').trim()
    if (linkId && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(linkId)) {
      setFilterError('Informe um código de vínculo válido.')
      return
    }
    setFilterError('')
    setSearch(previous => ({
      revision: previous.revision + 1,
      filters: {
        month: Number(values.get('month')) || undefined,
        year: Number(values.get('year')) || undefined,
        type: (values.get('type') || undefined) as DocumentType | undefined,
        linkType: (linkType || undefined) as DocumentLinkType | undefined,
        linkId: linkId || undefined,
        supplierId: String(values.get('supplierId') ?? '') || undefined,
        text: String(values.get('text') ?? '').trim() || undefined,
      },
    }))
  }

  return (
    <>
      <button type="button" className={button} aria-expanded={showForm} onClick={() => setShowForm(!showForm)}>
        {showForm ? 'Ocultar formulário' : 'Anexar documento geral'}
      </button>
      {showForm && <AttachmentForm {...{ companyId, service }} onUploaded={() => setRevision(value => value + 1)} />}
      <form aria-label="Buscar documentos" onSubmit={applyFilters} className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className={label}>
          <span>Nome ou descrição</span>
          <input name="text" className={field} type="search" maxLength={255} />
        </label>
        <label className={label}>
          <span>Mês</span>
          <select name="month" className={field} defaultValue="">
            <option value="">Todos</option>
            {Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>
              {new Date(2000, index, 1).toLocaleDateString('pt-BR', { month: 'long' })}
            </option>)}
          </select>
        </label>
        <label className={label}>
          <span>Ano</span>
          <input name="year" className={field} type="number" min={1} max={9999} />
        </label>
        <label className={label}>
          <span>Tipo de documento</span>
          <select name="type" className={field} defaultValue=""><option value="">Todos</option><DocumentTypeOptions /></select>
        </label>
        <label className={label}>
          <span>Vínculo</span>
          <select name="linkType" className={field} value={linkType} onChange={event => setLinkType(event.target.value)}>
            <option value="">Todos</option>
            {Object.entries(documentLinks).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
          </select>
        </label>
        {linkType && <label className={label}>
          <span>Código do vínculo (opcional)</span>
          <input name="linkId" className={field} maxLength={36} />
        </label>}
        <label className={label}>
          <span>Fornecedor</span>
          <select name="supplierId" className={field} defaultValue="" disabled={Boolean(supplierError)}>
            <option value="">Todos</option>
            {suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
          </select>
        </label>
        {supplierError && <p role="alert" className="text-sm">{supplierError}</p>}
        {filterError && <p role="alert" className="text-sm">{filterError}</p>}
        <div className="sm:col-span-full"><button type="submit" className={button}>Buscar documentos</button></div>
      </form>
      <DocumentResults key={search.revision} {...{ companyId, service, revision }} filters={search.filters} />
    </>
  )
}

export function DocumentsSearch({ companyId }: { companyId: string }) {
  const service = useContext(DocumentsContext)
  const [expanded, setExpanded] = useState(false)
  const heading = useId()
  const content = useId()
  if (!service) return null
  return (
    <section aria-labelledby={heading} className={card}>
      <h2 id={heading} className="text-base font-semibold">Documentos</h2>
      <button className={button} type="button" aria-expanded={expanded} aria-controls={content} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Fechar documentos' : 'Buscar ou anexar documentos'}
      </button>
      <div id={content} hidden={!expanded} className="space-y-4">
        {expanded && <SearchWorkspace key={companyId} {...{ companyId, service }} />}
      </div>
    </section>
  )
}
