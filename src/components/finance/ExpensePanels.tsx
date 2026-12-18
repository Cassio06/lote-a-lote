import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBrlCents, formatCentsForInput, generateIdempotencyKey, parseBrlInputToCents } from '../../domain/acquisitions'
import { OBLIGATION_STATUS_LABELS } from '../../domain/finance'
import { shiftMonth, categories, categoryName, type Category, type Expense, type ExpenseChange, type ExpenseStatement, type Template } from '../../finance/expenses'
import type { FinanceService } from '../../finance/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import type { PendingFinanceController } from './pendingFinanceController'

const surface = 'hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6 text-sm [overflow-wrap:anywhere]'
const label = FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'
const row = 'flex flex-wrap items-center gap-2 py-3'
const muted = 'text-[var(--hm-text-secondary)]'
const options = Object.entries(categories).map(([value, name]) => <option key={value} value={value}>{name}</option>)
const monthLabel = (value: string) => value.slice(5) + '/' + value.slice(0, 4)

export function CategoryField({ value, onChange }: { value: Category | ''; onChange: (value: Category | '') => void }) {
  return <label className={label}>Categoria
    <select className={FIELD} name="category" required value={value} onChange={e => onChange(e.target.value as Category | '')}>
      <option value="">Escolha uma categoria</option>{options}
    </select>
  </label>
}

interface Props {
  companyId: string
  current: string
  initialMonth?: string
  controller: PendingFinanceController
  locked: boolean
  query: NonNullable<FinanceService['queryExpenses']>
  generatedThroughCurrent: boolean
  revision: string
}
type Editor = { action: 'create'; das: boolean } | { action: 'end' | 'edit'; template: Template }
  | { action: 'skip' | 'classify'; expense: Expense }

export function ExpensePanels(props: Props) {
  const [month, setMonth] = useState(props.initialMonth ?? props.current)
  const [retry, setRetry] = useState(0)
  return <Expenses key={[month, retry, props.revision].join('/')} {...props} month={month}
    navigate={offset => setMonth(shiftMonth(month, offset).slice(0, 7))} retry={() => setRetry(retry + 1)} />
}

function Expenses({ companyId, current, controller, locked, query, month, navigate, retry, generatedThroughCurrent }: Props & {
  month: string; navigate: (offset: number) => void; retry: () => void
}) {
  const [statement, setStatement] = useState<ExpenseStatement | string>()
  const [filter, setFilter] = useState('all')
  const [editor, setEditor] = useState<Editor>()
  useEffect(() => {
    let active = true
    void query(companyId, month).then(result => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') return controller.expireSession()
      setStatement(result.ok ? result.data : result.message)
    }).catch(() => { if (active) setStatement('Não foi possível consultar as despesas.') })
    return () => { active = false }
  }, [companyId, month, controller, query])

  if (!statement) return <p role="status">Consultando despesas…</p>
  if (typeof statement === 'string') return <p role="alert">{statement}{' '}
    <button className={SECONDARY_BUTTON} onClick={retry}>Tentar de novo</button></p>

  const upcoming = shiftMonth(current, 1).slice(0, 7)
  const totals = new Map<string, bigint>()
  for (const expense of statement.expenses) {
    if (expense.status === 'cancelled') continue
    const name = categoryName(expense.category)
    totals.set(name, (totals.get(name) ?? 0n) + BigInt(expense.amountCents))
  }
  const visible = statement.expenses.filter(e => filter === 'all' || (e.category ?? 'none') === filter)
  const disabled = locked || !!editor
  const form = editor && <ExpenseForm editor={editor} current={current} locked={locked} cancel={() => setEditor(undefined)}
    save={change => void controller.submitExpense({ companyId, change, idempotencyKey: generateIdempotencyKey('expense') })} />

  return <>
    <section id="expenses" className={surface} aria-labelledby="expenses-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="expenses-heading" className="text-base font-bold">Despesas do mês por categoria</h2>
        <div className="flex items-center gap-2">
          <button className={SECONDARY_BUTTON + ' min-w-11'} disabled={disabled || month <= '1970-01'} aria-label="Mês anterior das despesas" onClick={() => navigate(-1)}>‹</button>
          <span aria-live="polite">{monthLabel(month)}</span>
          <button className={SECONDARY_BUTTON + ' min-w-11'} disabled={disabled || month >= current} aria-label="Próximo mês das despesas" onClick={() => navigate(1)}>›</button>
        </div>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[...totals].map(([name, amount]) => <div key={name} className="hm-surface-subtle rounded-xl p-3">
          <dt className={muted}>{name}</dt><dd className="text-base font-bold">{formatBrlCents(amount)}</dd>
        </div>)}
      </dl>
      <label className={label + ' sm:max-w-sm'}>Filtrar despesas por categoria
        <select className={FIELD} value={filter} disabled={disabled} onChange={e => setFilter(e.target.value)}>
          <option value="all">Todas as categorias</option><option value="none">Sem categoria</option>{options}
        </select>
      </label>
      {!visible.length && <p className={muted}>Nenhuma despesa neste recorte.</p>}
      <ul className="divide-y divide-[var(--hm-border)]">
        {visible.map(expense => <li key={expense.id}>
          <div className={row}>
            <div className="min-w-0 flex-1 basis-48"><strong>{expense.description}</strong>
              <p className={muted}>{categoryName(expense.category)} · {OBLIGATION_STATUS_LABELS[expense.status]}</p>
            </div>
            <strong>{formatBrlCents(expense.amountCents)}</strong>
            {!expense.warrantyCost && <button className={SECONDARY_BUTTON} disabled={disabled} onClick={() => setEditor({ expense, action: 'classify' })}>
              {expense.category ? 'Trocar categoria' : 'Classificar'}
            </button>}
            {expense.recurring && expense.status === 'open' &&
              <button className={SECONDARY_BUTTON} disabled={disabled} onClick={() => setEditor({ expense, action: 'skip' })}>Pular este mês</button>}
          </div>
          {editor && 'expense' in editor && editor.expense.id === expense.id && form}
        </li>)}
      </ul>
    </section>
    <section id="recurring" className={surface} aria-labelledby="recurring-heading">
      <div>
        <h2 id="recurring-heading" className="text-base font-bold">Despesas fixas</h2>
        <p className={muted}>Ao abrir o Financeiro, as contas são geradas até o mês atual. O pagamento é manual.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={PRIMARY_BUTTON} disabled={disabled} onClick={() => setEditor({ action: 'create', das: false })}>Nova despesa fixa</button>
        <button className={SECONDARY_BUTTON} disabled={disabled} onClick={() => setEditor({ action: 'create', das: true })}>Adicionar DAS do MEI</button>
      </div>
      {editor?.action === 'create' && form}
      {!statement.templates.length && <p className={muted}>Nenhuma despesa fixa cadastrada.</p>}
      <ul className="divide-y divide-[var(--hm-border)]">
        {statement.templates.map(template => {
          // Uma competência fechada pode ter ficado sem ocorrência.
          const next = generatedThroughCurrent && template.nextMonth < upcoming ? upcoming : template.nextMonth
          const ended = template.endMonth && next > template.endMonth
          return <li key={template.id}>
            <div className={row}>
              <div className="min-w-0 flex-1 basis-56">
                <strong>{template.description} · {formatBrlCents(template.amountCents)}</strong>
                <p>{categoryName(template.category)} · Dia {template.dueDay} do {template.offset ? 'mês seguinte' : 'próprio mês'}</p>
                <p className={muted}>{ended ? 'Encerrada' : 'Próxima competência: ' + monthLabel(next)}
                  {template.endMonth && ' · Último mês: ' + monthLabel(template.endMonth)}</p>
              </div>
              {!ended && <>
                <button className={SECONDARY_BUTTON} disabled={disabled} onClick={() => setEditor({ action: 'edit', template })}>Editar</button>
                <button className={SECONDARY_BUTTON} disabled={disabled} onClick={() => setEditor({ action: 'end', template })}>Encerrar</button>
              </>}
            </div>
            {editor && 'template' in editor && editor.template.id === template.id && form}
          </li>
        })}
      </ul>
    </section>
  </>
}

function ExpenseForm({ editor, current, locked, cancel, save }: {
  editor: Editor; current: string; locked: boolean; cancel: () => void; save: (change: ExpenseChange) => void
}) {
  const template = 'template' in editor ? editor.template : undefined
  const das = editor.action === 'create' && editor.das
  const [category, setCategory] = useState<Category | ''>(das ? 'das_mei' :
    ('expense' in editor ? editor.expense.category : template?.category) ?? '')
  const [error, setError] = useState('')
  const title = useRef<HTMLHeadingElement>(null)
  // O botão que abriu o formulário fica desabilitado: o foco vem para o título.
  useEffect(() => { title.current?.focus() }, [])
  const heading = das ? 'Novo DAS do MEI' : editor.action === 'create' ? 'Cadastrar despesa fixa'
    : editor.action === 'edit' ? 'Editar despesa fixa' : editor.action === 'end' ? 'Encerrar despesa fixa'
      : editor.action === 'skip' ? 'Pular o mês' : 'Categoria da despesa'
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const field = (name: string) => String(form.get(name) ?? '').trim()
    const endMonth = field('end')
    if (editor.action === 'end') {
      const { id, version } = editor.template
      return save({ action: 'end', id, version, endMonth })
    }
    if ('expense' in editor) {
      const { id, version } = editor.expense
      if (editor.action === 'skip') {
        if (!field('reason')) return setError('Informe o motivo.')
        return save({ action: 'skip', id, version, reason: field('reason') })
      }
      if (category) save({ action: 'classify', id, version, category })
      return
    }
    const amount = parseBrlInputToCents(field('amount'))
    if (!amount.ok || !amount.value || amount.value <= 0) return setError('Informe um valor maior que zero.')
    if (!category || !field('description')) return setError('Informe descrição e categoria.')
    if (endMonth && endMonth < field('start')) return setError('O mês final deve ser igual ou posterior ao inicial.')
    const schedule = { description: field('description'), amountCents: amount.value, category,
      dueDay: Number(field('day')), offset: Number(field('offset')), note: field('note') || null }
    save(template ? { action: 'edit', id: template.id, version: template.version, ...schedule }
      : { action: 'create', startMonth: field('start'), endMonth: endMonth || null, ...schedule })
  }
  return <form onSubmit={submit} className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-3">
    <h3 ref={title} tabIndex={-1} className="font-bold">{heading}</h3>
    {das && <p>Confira o valor no PGMEI. Ele muda todo ano com o salário mínimo.</p>}
    {template && <p>As despesas já geradas serão mantidas.</p>}
    <fieldset disabled={locked} className="grid min-w-0 gap-3 sm:grid-cols-2">
      {editor.action === 'skip' ? <label className={label}>Motivo
        <input className={FIELD} name="reason" required maxLength={500} />
      </label> : editor.action === 'end' ? <label className={label}>Último mês incluído
        <input className={FIELD} type="month" name="end" min={editor.template.startMonth} required
          max={editor.template.endMonth ? shiftMonth(editor.template.endMonth, -1).slice(0, 7) : undefined}
          defaultValue={current < editor.template.startMonth ? editor.template.startMonth : current} />
      </label> : <>
        <CategoryField value={category} onChange={setCategory} />
        {editor.action !== 'classify' && <>
          <label className={label}>Descrição
            <input className={FIELD} name="description" defaultValue={das ? 'DAS do MEI' : template?.description} required maxLength={240} />
          </label>
          <label className={label}>Valor (R$)
            <input className={FIELD} name="amount" inputMode="decimal" required defaultValue={formatCentsForInput(template?.amountCents)} />
          </label>
          <label className={label}>Dia do vencimento (1 a 28)
            <input className={FIELD} name="day" type="number" min={1} max={28} required defaultValue={das ? 20 : template?.dueDay} />
          </label>
          <label className={label}>Vencimento
            <select className={FIELD} name="offset" defaultValue={das ? 1 : template?.offset ?? 0}>
              <option value="0">No próprio mês</option><option value="1">No mês seguinte</option>
            </select>
          </label>
          {!template && <>
            <label className={label}>Mês inicial
              <input className={FIELD} type="month" name="start" required min="1970-01" defaultValue={das ? '2027-01' : current} />
            </label>
            <label className={label}>Mês final (opcional)
              <input className={FIELD} type="month" name="end" min="1970-01" />
            </label>
          </>}
          <label className={label}>Observação (opcional)
            <textarea className={FIELD} name="note" defaultValue={template?.note ?? ''} rows={2} maxLength={500} />
          </label>
        </>}
      </>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={PRIMARY_BUTTON} disabled={locked}>{editor.action === 'skip' ? 'Confirmar cancelamento'
        : editor.action === 'end' ? 'Confirmar encerramento' : 'Salvar'}</button>
      <button className={SECONDARY_BUTTON} type="button" disabled={locked} onClick={cancel}>Cancelar</button>
    </div>
  </form>
}
