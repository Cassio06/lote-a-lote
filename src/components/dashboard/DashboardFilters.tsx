import { useId, type FormEvent } from 'react'
import type { AnalyticsDataSource } from '../../analytics'
import { ITEM_CONDITION_LABELS } from '../../domain/acquisitions'
import type { ItemCondition } from '../../domain/contracts'
import { SALE_CHANNEL_LABELS, type SaleChannel } from '../../domain/sales'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { sourceLabel, type DraftErrors, type FilterDraft } from './dashboardModel'
import { MUTED } from './dashboardUi'

const SOURCES: readonly AnalyticsDataSource[] = ['operational', 'legacy', 'reconciled']

export function DashboardFilters({
  draft,
  errors,
  dirty,
  categoryOptions,
  onChange,
  onApply,
  onDiscard,
}: {
  readonly draft: FilterDraft
  readonly errors: DraftErrors
  readonly dirty: boolean
  readonly categoryOptions: readonly string[]
  readonly onChange: (draft: FilterDraft) => void
  readonly onApply: () => void
  readonly onDiscard: () => void
}) {
  const id = useId()
  const set = <K extends keyof FilterDraft>(key: K, value: FilterDraft[K]) => onChange({ ...draft, [key]: value })

  function submit(event: FormEvent) {
    event.preventDefault()
    onApply()
  }

  const described = (key: keyof DraftErrors) => (errors[key] ? { 'aria-invalid': true, 'aria-describedby': `${id}-${key}` } : {})
  const message = (key: keyof DraftErrors) =>
    errors[key] ? (
      <p id={`${id}-${key}`} role="alert" className="text-xs font-semibold text-[var(--hm-attention)]">
        {errors[key]}
      </p>
    ) : null

  return (
    <form onSubmit={submit} noValidate aria-label="Recorte e filtros do Painel" className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex min-w-0 flex-col gap-1">
          <span className={FIELD_LABEL}>Fonte</span>
          <select className={FIELD} value={draft.source} onChange={(e) => set('source', e.target.value as AnalyticsDataSource)}>
            {SOURCES.map((source) => (
              <option key={source} value={source}>
                {sourceLabel(source)}
              </option>
            ))}
          </select>
        </label>

        <fieldset className="grid min-w-0 grid-cols-1 gap-2 min-[400px]:grid-cols-2 sm:col-span-1 lg:col-span-1">
          <legend className="sr-only">Período de competência</legend>
          <label className="flex min-w-0 flex-col gap-1">
            <span className={FIELD_LABEL}>Competência de</span>
            <input type="month" className={FIELD} value={draft.startMonth} onChange={(e) => set('startMonth', e.target.value)} {...described('months')} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className={FIELD_LABEL}>até</span>
            <input type="month" className={FIELD} value={draft.endMonth} onChange={(e) => set('endMonth', e.target.value)} {...described('months')} />
          </label>
        </fieldset>

        <fieldset className="grid min-w-0 grid-cols-1 gap-2 min-[400px]:grid-cols-2 sm:col-span-2 lg:col-span-2">
          <legend className="sr-only">Janela de caixa</legend>
          <label className="flex min-w-0 flex-col gap-1">
            <span className={FIELD_LABEL}>Caixa de</span>
            <input type="date" className={FIELD} value={draft.cashStart} onChange={(e) => set('cashStart', e.target.value)} {...described('cash')} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className={FIELD_LABEL}>Caixa até</span>
            <input type="date" className={FIELD} value={draft.cashEnd} onChange={(e) => set('cashEnd', e.target.value)} {...described('cash')} />
          </label>
        </fieldset>

        <label className="flex min-w-0 flex-col gap-1">
          <span className={FIELD_LABEL}>Categoria</span>
          <input className={FIELD} value={draft.category} list={`${id}-categories`} onChange={(e) => set('category', e.target.value)} placeholder="Todas" />
          <datalist id={`${id}-categories`}>
            {categoryOptions.map((category) => (
              <option key={category} value={category} />
            ))}
          </datalist>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={FIELD_LABEL}>Marca</span>
          <input className={FIELD} value={draft.brand} onChange={(e) => set('brand', e.target.value)} placeholder="Todas" />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={FIELD_LABEL}>Condição</span>
          <select className={FIELD} value={draft.condition} onChange={(e) => set('condition', e.target.value as ItemCondition | 'all')}>
            <option value="all">Todas</option>
            {Object.entries(ITEM_CONDITION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={FIELD_LABEL}>Canal de venda</span>
          <select className={FIELD} value={draft.salesChannel} onChange={(e) => set('salesChannel', e.target.value as SaleChannel | 'all')}>
            <option value="all">Todos</option>
            {Object.entries(SALE_CHANNEL_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={FIELD_LABEL}>Amostra mínima</span>
          <input type="number" min={1} inputMode="numeric" className={FIELD} value={draft.minSample} onChange={(e) => set('minSample', e.target.value)} {...described('minSample')} />
        </label>
      </div>

      {message('months')}
      {message('cash')}
      {message('minSample')}

      <p className={MUTED}>
        Cada bloco informa o que não consegue filtrar. A posição de estoque, caixa e obrigações é a do dia de negócio, não a do período
        escolhido.
      </p>

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={PRIMARY_BUTTON} disabled={!dirty}>
          Aplicar recorte
        </button>
        <button type="button" className={SECONDARY_BUTTON} disabled={!dirty} onClick={onDiscard}>
          Desfazer alterações
        </button>
      </div>
    </form>
  )
}
