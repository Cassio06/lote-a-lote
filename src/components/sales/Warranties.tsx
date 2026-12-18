import { DataTable } from '../ui/DataTable'
import { InfoHint } from '../ui/InfoHint'
import { PageHeader } from '../layout/PageHeader'
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { formatIsoDatePtBr as date, generateIdempotencyKey } from '../../domain/acquisitions'
import type { SaleDetail, SaleResult, SalesService } from '../../sales/types'
import type {
  Coverage, WarrantyCase, WarrantyEvent, WarrantyFilter, WarrantyPage, WarrantySummary,
  WarrantyUnit, WarrantyVersion,
} from '../../sales/warranties'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { Notice, Panel } from '../reservations/reservationUi'
import type { PendingSaleController } from './pendingSaleController'
import { Disclosure, ReadError } from './saleUi'
import { WarrantyCaseCosts } from './WarrantyCaseCosts'
import type { WarrantyCost } from '../../sales/warrantyCosts'

type Source = {
  companyId: string
  service: SalesService
  controller: PendingSaleController
}

export type WarrantyQuery = { filter: WarrantyFilter; offset: number }
const filters = {
  alerts: 'Alertas', expiring: 'Vencendo em até 30 dias', active: 'Vigentes',
  expired: 'Vencidas', open: 'Atendimento aberto', all: 'Todas as vendas',
}
const labels = {
  unspecified: 'Não informada', none: 'Sem garantia', covered: 'Com garantia',
  active: 'Vigente', expired: 'Vencida', returned: 'Encerrada por devolução',
}
const card = 'hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3.5 text-sm break-words'
const muted = 'text-sm text-[var(--hm-text-secondary)]'
const actions = 'flex flex-wrap items-center gap-2'
const attention = 'hm-badge-attention rounded-lg px-2.5 py-1 text-xs font-semibold'

function WarrantyRead({ companyId, service, controller, saleId, filter, offset, revision, frame, children }: Source & {
  saleId?: string
  filter?: WarrantyFilter
  offset?: number
  revision?: string
  frame?: (content: ReactNode, page?: WarrantyPage, failed?: boolean) => ReactNode
  children: (page: WarrantyPage) => ReactNode
}) {
  const [result, setResult] = useState<SaleResult<WarrantyPage> | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    service.queryWarranties?.(companyId, { saleId, filter, offset }).then(res => {
      if (!active) return
      if (!res.ok && res.code === 'session_expired') controller.expireSession()
      else setResult(res)
    })
    return () => { active = false }
  }, [companyId, service, controller, saleId, filter, offset, retry, revision])
  const page = result?.ok ? result.data : undefined
  const content = !result ? <p role="status" className={muted}>Consultando garantias…</p>
    : result.ok ? children(result.data)
    : <ReadError title="Garantias indisponíveis" message={result.message}
        onRetry={() => { setResult(null); setRetry(retry + 1) }} />
  return frame ? frame(content, page, result !== null && !result.ok) : content
}

function Status({ sale }: { sale: WarrantySummary }) {
  const n = sale.openCount
  return (
    <div className={actions}>
      <strong>{labels[sale.state]}</strong>
      {sale.expiresOn && sale.state !== 'returned' && (
        <span className={sale.expiring ? attention : muted}>
          {sale.state === 'expired' ? 'Venceu em ' : 'Vence em '}{date(sale.expiresOn)}
        </span>
      )}
      {n > 0 && sale.state !== 'returned' && (
        <span className={attention}>{n === 1 ? '1 atendimento aberto' : n + ' atendimentos abertos'}</span>
      )}
    </div>
  )
}

export function WarrantyAlerts({ onOpen, ...source }: Source & { onOpen: () => void }) {
  return (
    <WarrantyRead {...source} filter="alerts">
      {({ total }) => total > 0 && (
        <div className="hm-badge-attention flex flex-wrap items-center justify-between gap-3 rounded-xl p-3 text-sm">
          <strong>{total === 1 ? '1 venda com alerta de garantia' : total + ' vendas com alertas de garantia'}</strong>
          <button className={SECONDARY_BUTTON} onClick={onOpen}>Ver alertas de garantia</button>
        </div>
      )}
    </WarrantyRead>
  )
}

export function WarrantyList({ query, onChange, onOpen, onBack, ...source }: Source & {
  query: WarrantyQuery
  onChange: (query: WarrantyQuery) => void
  onOpen: (id: string) => void
  onBack: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [reload, setReload] = useState(0)
  const { filter, offset } = query
  useEffect(() => { heading.current?.focus() }, [offset])
  return (
    <>
      <PageHeader title="Garantias" headingRef={heading}
        hint={<InfoHint label="Sobre alertas de garantia">Alertas incluem vencimentos de hoje até os próximos 30 dias e atendimentos abertos.</InfoHint>}
        actions={<>
          <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>Voltar às vendas</button>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setReload(reload + 1)}>Atualizar garantias</button>
        </>}
      />
      <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>Filtrar garantias
        <select className={FIELD + ' sm:max-w-sm'} value={filter}
          onChange={e => onChange({ filter: e.target.value as WarrantyFilter, offset: 0 })}>
          {Object.entries(filters).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <WarrantyRead {...source} {...query} key={[filter, offset, reload].join('-')}>
        {({ items, today, timezone, total }) => (
          <>
            <p role="status" className={muted}>{total} {total === 1 ? 'venda' : 'vendas'} · {date(today)} ({timezone})</p>
            {items.length === 0 && <Notice>Nenhuma venda neste filtro. Selecione “Todas as vendas” para informar uma garantia.</Notice>}
            {items.length > 0 && (
              <DataTable label="Garantias" rows={items} rowKey={(sale) => sale.saleId}
                openRow={(sale) => ({ label: 'Abrir venda de ' + sale.item, onClick: () => onOpen(sale.saleId) })}
                columns={[
                  { label: 'Unidades', cell: (sale) => (
                    <strong>{sale.item}{sale.itemCount > 1 ? ' + ' + (sale.itemCount - 1) : ''}</strong>
                  ) },
                  { label: 'Cliente', cell: (sale) => sale.customer ?? 'Cliente não informado' },
                  { label: 'Entrega', cell: (sale) => date(sale.deliveryDate) },
                  { label: 'Situação', cell: (sale) => <Status sale={sale} /> },
                ]}
              />
            )}
            {(offset > 0 || total > items.length) && (
              <div className={actions}>
                <button className={SECONDARY_BUTTON} disabled={!offset}
                  onClick={() => onChange({ filter, offset: offset - 30 })}>Anterior</button>
                <button className={SECONDARY_BUTTON} disabled={offset + items.length >= total}
                  onClick={() => onChange({ filter, offset: offset + 30 })}>Próxima</button>
              </div>
            )}
          </>
        )}
      </WarrantyRead>
    </>
  )
}

function Policy({ policy }: { policy: WarrantyVersion }) {
  const n = policy.duration
  const unit = policy.unit === 'days' ? (n === 1 ? 'dia' : 'dias') : (n === 1 ? 'mês' : 'meses')
  return (
    <div className="min-w-0 break-words">
      <p>Versão {policy.version} · {labels[policy.coverage]}{n && policy.expiresOn ? ' · ' + n + ' ' + unit + ' · Até ' + date(policy.expiresOn) : ''}</p>
      {policy.terms && <p className="whitespace-pre-wrap">{policy.terms}</p>}
      {policy.reason && <p className={muted}>Motivo da correção · {policy.reason}</p>}
    </div>
  )
}

type Editor = 'set' | 'open' | WarrantyCase
type DetailProps = Source & { detail: SaleDetail; locked: boolean; onFlowOpenChange: (open: boolean) => void }

function WarrantyEditor({ detail, page, editor, locked, onCancel, onSave }: {
  detail: SaleDetail
  page: WarrantyPage
  editor: Editor
  locked: boolean
  onCancel: () => void
  onSave: (event: WarrantyEvent) => void
}) {
  const current = page.history?.[0]
  const [coverage, setCoverage] = useState<Coverage>(current?.coverage ?? 'covered')
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [editor])
  const editing = editor === 'set'
  const opening = editor === 'open'
  const command = editing ? 'Salvar garantia' : opening ? 'Registrar atendimento' : 'Confirmar encerramento'
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (locked) return
    const data = new FormData(e.currentTarget)
    const field = (name: string) => String(data.get(name) ?? '').trim()
    if (editing) {
      const reason = field('reason') || undefined
      if (current && !reason) return setError('Informe o motivo da correção.')
      if (coverage !== 'covered') return onSave({ action: 'set', coverage, reason })
      const duration = Number(field('duration'))
      if (!Number.isSafeInteger(duration) || duration <= 0) return setError('Use um prazo inteiro maior que zero.')
      onSave({ action: 'set', coverage, reason, duration, unit: field('unit') as WarrantyUnit, terms: field('terms') })
    } else {
      const text = field('description')
      if (!text) return setError(opening ? 'Descreva o problema.' : 'Informe o desfecho.')
      const date = field('date')
      onSave(opening ? { action: 'open', date, lineId: field('lineId'), problem: text }
        : { action: 'close', date, caseId: editor.id, outcome: text })
    }
  }
  return (
    <form onSubmit={submit} className={card + ' [&_input]:scroll-mb-24 [&_select]:scroll-mb-24 [&_textarea]:scroll-mb-24 [&_button]:scroll-mb-24'}>
      <h3 className="font-bold" ref={heading} tabIndex={-1}>
        {editing ? current ? 'Corrigir garantia' : 'Informar garantia' : opening ? 'Novo atendimento' : 'Encerrar atendimento'}
      </h3>
      {editing ? (
        <>
          <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>Cobertura
            <select className={FIELD} value={coverage} onChange={e => setCoverage(e.target.value as Coverage)}>
              <option value="covered">Com garantia</option>
              <option value="none">Sem garantia</option>
              {current && <option value="unspecified">Não informada</option>}
            </select>
          </label>
          {coverage === 'covered' && (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>Prazo
                  <input className={FIELD} name="duration" type="number" inputMode="numeric" min={1}
                    step={1} required defaultValue={current?.duration ?? ''} />
                </label>
                <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>Unidade de prazo
                  <select className={FIELD} name="unit" defaultValue={current?.unit ?? 'days'}>
                    <option value="days">Dias</option><option value="months">Meses</option>
                  </select>
                </label>
              </div>
              <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>Termos (opcional)
                <textarea className={FIELD} name="terms" defaultValue={current?.terms ?? ''} />
              </label>
            </>
          )}
          {current && <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>Motivo da correção
            <input className={FIELD} name="reason" required />
          </label>}
        </>
      ) : (
        <>
          {opening ? (
            <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>Unidade atendida
              <select className={FIELD} name="lineId" required>
                {detail.lines.filter(l => !page.returnedIds?.includes(l.id)).map(l =>
                  <option value={l.id} key={l.id}>{l.sku} · {l.title}</option>)}
              </select>
            </label>
          ) : <p>{editor.problem}</p>}
          <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>{opening ? 'Data do atendimento' : 'Data do encerramento'}
            <input className={FIELD} type="date" name="date" required defaultValue={page.today}
              min={opening ? detail.sale.deliveryDate : editor.openedOn} max={page.today} />
          </label>
          <label className={FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'}>{opening ? 'Descrição do problema' : 'Desfecho'}
            <textarea className={FIELD} name="description" required />
          </label>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className={actions + ' scroll-mb-24'}>
        <button className={PRIMARY_BUTTON} type="submit" disabled={locked}>{command}</button>
        <button className={SECONDARY_BUTTON} type="button" onClick={onCancel}>Cancelar</button>
      </div>
    </form>
  )
}

function WarrantyContent({ page, detail, locked, controller, companyId, service, onFlowOpenChange }: DetailProps & { page: WarrantyPage }) {
  const [editor, setEditor] = useState<Editor | null>(null)
  const [costs, setCosts] = useState<SaleResult<WarrantyCost[]> | null>(null)
  const [costRevision, setCostRevision] = useState(0)
  const sale = page.items[0]!
  const history = page.history ?? []
  const cases = page.cases ?? []
  const hasCases = cases.length > 0
  useEffect(() => {
    if (!hasCases || !service.queryWarrantyCosts) return
    let active = true
    service.queryWarrantyCosts(companyId, sale.saleId).then(result => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') controller.expireSession()
      else setCosts(result)
    })
    return () => { active = false }
  }, [companyId, controller, costRevision, hasCases, sale.saleId, service])
  const refreshCosts = () => setCostRevision(revision => revision + 1)
  useEffect(() => {
    onFlowOpenChange(editor !== null)
    return () => onFlowOpenChange(false)
  }, [editor, onFlowOpenChange])
  const trigger = useRef<string>('')
  const returned = page.returnedIds ?? []
  const name = (lineId: string) => {
    const line = detail.lines.find(l => l.id === lineId)
    return line ? line.sku + ' · ' + line.title : 'Unidade da venda'
  }
  function edit(next: Editor, button: HTMLButtonElement) {
    trigger.current = button.id
    setEditor(next)
  }
  function save(event: WarrantyEvent) {
    controller.submit({
      commandType: 'record_sale_warranty',
      payload: { companyId, saleId: sale.saleId, saleVersion: sale.saleVersion, expectedRevision: sale.revision,
        event, idempotencyKey: generateIdempotencyKey('gar01') },
    })
  }
  const busy = locked || editor !== null
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <Status sale={sale} />
      <p className={muted}>Entrega em {date(sale.deliveryDate)}
        {sale.expiresOn && sale.state !== 'returned' && ' · Validade até o fim do dia do vencimento (' + page.timezone + ').'}
      </p>
      {history[0] && <Policy policy={history[0]} />}
      {history.length > 1 && <details>
        <summary className="min-h-11 cursor-pointer py-3 font-semibold">Versões anteriores ({history.length - 1})</summary>
        <div className={card}>{history.slice(1).map(w => <Policy key={w.version} policy={w} />)}</div>
      </details>}
      {returned.length > 0 && <p className="break-words">Sem cobertura por devolução · {returned.map(name).join(', ')}</p>}
      {sale.state !== 'returned' && !editor && (
        <div className={actions}>
          <button id="editar-garantia" className={SECONDARY_BUTTON} disabled={busy} onClick={e => edit('set', e.currentTarget)}>
            {history.length ? 'Corrigir garantia' : 'Informar garantia'}
          </button>
          {sale.coverage === 'covered' && (
            <button id="novo-atendimento" className={SECONDARY_BUTTON} disabled={busy} onClick={e => edit('open', e.currentTarget)}>Novo atendimento</button>
          )}
        </div>
      )}
      {(sale.coverage === 'covered' || cases.length > 0) && (
        <p className={muted}>O custo da garantia entra nas despesas do mês e mantém o lucro por peça e por lote.</p>
      )}
      {hasCases && service.queryWarrantyCosts && (!costs ? <p role="status">Consultando custos…</p> : !costs.ok &&
        <ReadError title="Custos indisponíveis" message={costs.message} onRetry={refreshCosts} />)}
      {editor && <WarrantyEditor detail={detail} page={page} editor={editor} locked={locked}
        onCancel={() => { setEditor(null); requestAnimationFrame(() => document.getElementById(trigger.current)?.focus()) }} onSave={save} />}
      {cases.map(c => (
        <article key={c.id} className={card}>
          <strong>{c.closedOn ? 'Encerrado' : 'Aberto'} · {date(c.openedOn)} · {name(c.lineId)}</strong>
          <span>{c.outsideCoverage ? 'Fora da garantia' : 'Dentro da garantia'} · Versão {c.version}</span>
          <p className="whitespace-pre-wrap">{c.problem}</p>
          {c.closedOn ? <p className="whitespace-pre-wrap">Desfecho em {date(c.closedOn)} · {c.outcome}</p> :
            <button id={'encerrar-' + c.id} className={SECONDARY_BUTTON + ' self-start'} disabled={busy}
              onClick={e => edit(c, e.currentTarget)}>Encerrar atendimento</button>}
          {costs?.ok && service.manageWarrantyCost && service.checkWarrantyCost &&
            <WarrantyCaseCosts target={{ companyId, saleId: sale.saleId, caseId: c.id }} today={page.today}
              costs={costs.data.filter(cost => cost.caseId === c.id)} locked={busy} onRefresh={refreshCosts}
              service={{ manageWarrantyCost: service.manageWarrantyCost, checkWarrantyCost: service.checkWarrantyCost }}
              onSessionExpired={controller.expireSession} />}
        </article>
      ))}
    </div>
  )
}

export function SaleWarranty(props: DetailProps & { onRefresh: () => void; revision: string }) {
  const [flowOpen, setFlowOpen] = useState(false)
  const { onFlowOpenChange } = props
  const trackFlow = useCallback((open: boolean) => {
    setFlowOpen(open)
    onFlowOpenChange(open)
  }, [onFlowOpenChange])
  return (
    <WarrantyRead {...props} saleId={props.detail.sale.id} frame={(content, page, failed) => {
      const warranty = page?.items[0]
      const openCount = warranty?.openCount ?? 0
      const outdated = !!warranty && warranty.saleVersion !== props.detail.sale.version
      return (
        <Disclosure
          forceOpen={flowOpen || !!failed || outdated}
          summary={<>
            Garantia
            {openCount > 0 && (
              <span className={attention + ' ml-2'}>
                {openCount === 1 ? '1 atendimento aberto' : openCount + ' atendimentos abertos'}
              </span>
            )}
            {warranty?.expiring && <span className={attention + ' ml-2'}>Vence em breve</span>}
            {(failed || outdated) && <span className={attention + ' ml-2'}>Não foi possível conferir</span>}
          </>}
        >
          <div className="pb-4">
            <Panel compact id="garantia-venda" title="Garantia da venda">{content}</Panel>
          </div>
        </Disclosure>
      )
    }}>
      {page => page.items[0]?.saleVersion === props.detail.sale.version
        ? <WarrantyContent key={props.revision} {...props} onFlowOpenChange={trackFlow} page={page} />
        : <ReadError title="A venda mudou" message="Atualize a ficha para conferir a cobertura." onRetry={props.onRefresh} />}
    </WarrantyRead>
  )
}
