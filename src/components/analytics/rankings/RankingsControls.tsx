import { FilterBar } from '../../ui/FilterBar'
/**
 * Controles da consulta de rankings: fonte, janela de datas, dimensão de agrupamento, filtros e
 * amostra mínima. Os valores ficam num rascunho e só viram consulta ao aplicar. A validação usa
 * `validateBi02Query` do contrato, sem regra própria. Filtros operacionais ficam indisponíveis na
 * fonte legada e na visão conciliada, como o contrato exige.
 */
import { useId, useRef, useState, type FormEvent } from 'react'
import {
  BI02_DEFAULT_MIN_SAMPLE,
  BI02_GROUP_BY_LABELS,
  validateBi02Query,
  type AnalyticsDataSource,
  type Bi02GroupBy,
  type Bi02RankingQuery,
} from '../../../analytics'
import { ITEM_CONDITION_LABELS, ITEM_CONDITION_OPTIONS } from '../../../domain/acquisitions'
import type { ItemCondition } from '../../../domain/contracts'
import { SALE_CHANNEL_LABELS, SALE_CHANNEL_OPTIONS, type SaleChannel } from '../../../domain/sales'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../../finance/financeStyles'
import { Notice } from '../analyticsUi'
import {
  RANKINGS_PRESET_LABELS,
  RANKING_SOURCES,
  type RankingsWindowPreset,
} from './rankingsModel'

export interface RankingsControlsProps {
  readonly query: Bi02RankingQuery
  readonly presets: Readonly<Record<RankingsWindowPreset, { readonly startDate: string; readonly endDate: string }>>
  readonly categoryOptions: readonly string[]
  readonly brandOptions: readonly string[]
  readonly busy: boolean
  readonly onApply: (query: Bi02RankingQuery) => void
}

interface Draft {
  readonly source: AnalyticsDataSource
  readonly startDate: string
  readonly endDate: string
  readonly groupBy: Bi02GroupBy
  readonly category: string
  readonly brand: string
  readonly condition: ItemCondition | 'all'
  readonly salesChannel: SaleChannel | 'all'
  /** Texto do campo: vazio usa o padrão do contrato. */
  readonly minSample: string
}

function toDraft(query: Bi02RankingQuery): Draft {
  return {
    source: query.source,
    startDate: query.startDate,
    endDate: query.endDate,
    groupBy: query.groupBy,
    category: query.filters?.category?.trim() ?? '',
    brand: query.filters?.brand?.trim() ?? '',
    condition: query.filters?.condition ?? 'all',
    salesChannel: query.filters?.salesChannel ?? 'all',
    minSample: query.minSample === undefined ? '' : String(query.minSample),
  }
}

/** Monta a consulta do contrato. Fora da fonte operacional os filtros saem da consulta. */
function draftToQuery(draft: Draft): Bi02RankingQuery {
  const operational = draft.source === 'operational'
  const minSample = draft.minSample.trim() === '' ? undefined : Number(draft.minSample)
  return {
    source: draft.source,
    startDate: draft.startDate,
    endDate: draft.endDate,
    groupBy: draft.groupBy,
    filters: {
      category: operational && draft.category ? draft.category : null,
      brand: operational && draft.brand ? draft.brand : null,
      condition: operational ? draft.condition : 'all',
      salesChannel: operational ? draft.salesChannel : 'all',
    },
    ...(minSample === undefined ? {} : { minSample }),
  }
}

const SOURCE_DETAILS: readonly { readonly value: AnalyticsDataSource; readonly hint: string }[] = [
  { value: 'operational', hint: 'Vendas, ajustes, movimentos e coorte de estoque registrados no aplicativo.' },
  { value: 'legacy', hint: 'Planilhas confirmadas, sem giro nem percentual de venda do estoque.' },
  { value: 'reconciled', hint: 'Por produto. Caixa, giro e percentual de venda do estoque usam só a operação.' },
]

export function RankingsControls({
  query,
  presets,
  categoryOptions,
  brandOptions,
  busy,
  onApply,
}: RankingsControlsProps) {
  const ids = useId()
  const [draft, setDraft] = useState<Draft>(() => toDraft(query))
  const [seenQuery, setSeenQuery] = useState(query)
  const [error, setError] = useState<string | null>(null)
  const startRef = useRef<HTMLInputElement>(null)
  const sampleRef = useRef<HTMLInputElement>(null)

  // Uma consulta aplicada por fora substitui o rascunho.
  if (query !== seenQuery) {
    setSeenQuery(query)
    setDraft(toDraft(query))
    setError(null)
  }

  const operational = draft.source === 'operational'
  const applied = toDraft(query)
  const dirty = JSON.stringify(draft) !== JSON.stringify(applied)

  function patch(next: Partial<Draft>) {
    setDraft((previous) => ({ ...previous, ...next }))
  }

  function apply(next: Draft) {
    const sample = next.minSample.trim()
    if (sample !== '' && (!/^\d+$/.test(sample) || Number(sample) < 1)) {
      setError('A amostra mínima precisa ser um número inteiro maior ou igual a 1.')
      sampleRef.current?.focus()
      return
    }
    const candidate = draftToQuery(next)
    try {
      validateBi02Query(candidate)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Consulta inválida.')
      startRef.current?.focus()
      return
    }
    setError(null)
    onApply(candidate)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!busy) apply(draft)
  }

  function applyPreset(preset: RankingsWindowPreset) {
    const next = { ...draft, ...presets[preset] }
    setDraft(next)
    apply(next)
  }


  function clearFilters() {
    const next: Draft = { ...draft, category: '', brand: '', condition: 'all', salesChannel: 'all' }
    setDraft(next)
    apply(next)
  }

  const categoryList = Array.from(new Set(categoryOptions)).sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const brandList = Array.from(new Set(brandOptions)).sort((a, b) => a.localeCompare(b, 'pt-BR'))

  return (
    <div aria-label="Consulta de rankings" aria-busy={busy}
      className="[&_input[type=search]]:hidden [&_.hm-filter-panel>fieldset]:w-full">
      <FilterBar
        search=""
        searchLabel="Busca"
        onSearchChange={() => {}}
        chips={[
          ...(applied.category ? [{ id: 'category', label: applied.category }] : []),
          ...(applied.brand ? [{ id: 'brand', label: applied.brand }] : []),
          ...(applied.condition !== 'all' ? [{ id: 'condition', label: ITEM_CONDITION_LABELS[applied.condition] }] : []),
          ...(applied.salesChannel !== 'all' ? [{ id: 'salesChannel', label: SALE_CHANNEL_LABELS[applied.salesChannel] }] : []),
        ]}
        onRemove={(id) => {
          const next = { ...applied, [id]: id === 'condition' || id === 'salesChannel' ? 'all' : '' }
          setDraft(next)
          apply(next)
        }}
        onClear={clearFilters}
        onApply={submit}
      >
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className={`${FIELD_LABEL} mb-1`}>Fonte dos dados</legend>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            {SOURCE_DETAILS.map((source) => {
              const checked = draft.source === source.value
              return (
                <label
                  key={source.value}
                  className={`flex min-h-11 min-w-0 cursor-pointer items-start gap-2.5 rounded-xl border p-3 ${
                    checked
                      ? 'border-[var(--hm-action)] bg-[var(--hm-action-soft)]'
                      : 'border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] hover:border-[var(--hm-border-strong)]'
                  }`}
                >
                  <input
                    type="radio"
                    name={`${ids}-source`}
                    value={source.value}
                    checked={checked}
                    onChange={() => patch({
                      source: source.value,
                      groupBy: source.value === 'operational' ? draft.groupBy : 'product',
                    })}
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-[var(--hm-text)]">{RANKING_SOURCES[source.value]}</span>
                    <span className="block text-xs text-[var(--hm-text-secondary)]">{source.hint}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className={`${FIELD_LABEL} mb-1`}>Intervalo de vendas (dias, fuso da empresa)</legend>
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:max-w-xl">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-start`} className={FIELD_LABEL}>
                Data inicial
              </label>
              <input
                id={`${ids}-start`}
                ref={startRef}
                type="date"
                className={FIELD}
                value={draft.startDate}
                aria-invalid={error && !error.includes('amostra') ? true : undefined}
                aria-describedby={error ? `${ids}-error` : undefined}
                onChange={(event) => patch({ startDate: event.target.value })}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-end`} className={FIELD_LABEL}>
                Data final
              </label>
              <input
                id={`${ids}-end`}
                type="date"
                className={FIELD}
                value={draft.endDate}
                aria-invalid={error && !error.includes('amostra') ? true : undefined}
                aria-describedby={error ? `${ids}-error` : undefined}
                onChange={(event) => patch({ endDate: event.target.value })}
              />
            </div>
          </div>
          <div role="group" aria-label="Intervalos rápidos" className="flex flex-wrap gap-2">
            {(Object.keys(RANKINGS_PRESET_LABELS) as RankingsWindowPreset[]).map((preset) => (
              <button key={preset} type="button" onClick={() => applyPreset(preset)} className={SECONDARY_BUTTON}>
                {RANKINGS_PRESET_LABELS[preset]}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className={`${FIELD_LABEL} mb-1`}>Agrupamento e amostra</legend>
          <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2 lg:max-w-xl">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-group`} className={FIELD_LABEL}>
                Agrupar por
              </label>
              <select
                id={`${ids}-group`}
                disabled={draft.source === 'reconciled' && draft.groupBy === 'product'}
                className={FIELD}
                value={draft.groupBy}
                onChange={(event) => patch({ groupBy: event.target.value as Bi02GroupBy })}
              >
                {(Object.keys(BI02_GROUP_BY_LABELS) as Bi02GroupBy[]).map((key) => (
                  <option key={key} value={key}>
                    {BI02_GROUP_BY_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-sample`} className={FIELD_LABEL}>
                Amostra mínima (unidades elegíveis)
              </label>
              <input
                id={`${ids}-sample`}
                ref={sampleRef}
                type="text"
                inputMode="numeric"
                className={FIELD}
                value={draft.minSample}
                placeholder={String(BI02_DEFAULT_MIN_SAMPLE)}
                aria-invalid={error?.includes('amostra') ? true : undefined}
                aria-describedby={`${ids}-sample-hint${error ? ` ${ids}-error` : ''}`}
                onChange={(event) => patch({ minSample: event.target.value })}
              />
              <p id={`${ids}-sample-hint`} className="text-xs text-[var(--hm-text-secondary)]">
                Vale para médias e percentuais. Volume e lucro total sempre contam a unidade. Vazio usa {BI02_DEFAULT_MIN_SAMPLE}.
              </p>
            </div>
          </div>
          {!operational ? (
            <Notice tone="action" role="note">
              O histórico mensal entra apenas quando o intervalo inclui o mês inteiro. Em Produto, só nomes idênticos
              somam na mesma linha. Nos demais agrupamentos, os registros sem classificação ficam pendentes.
            </Notice>
          ) : null}
          {error ? (
            <p id={`${ids}-error`} role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
              {error}
            </p>
          ) : null}
        </fieldset>

        <fieldset disabled={!operational} className="flex min-w-0 flex-col gap-2 disabled:opacity-80">
          <legend className={`${FIELD_LABEL} mb-1`}>Filtros</legend>
          {!operational ? (
            <Notice tone="action" role="note">
              O histórico não tem categoria, marca, condição nem canal por registro.
              Estes filtros ficam indisponíveis nesta fonte.
            </Notice>
          ) : null}
          <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2 lg:grid-cols-4">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-cat`} className={FIELD_LABEL}>
                Categoria
              </label>
              <input
                id={`${ids}-cat`}
                className={FIELD}
                list={`${ids}-cat-list`}
                value={draft.category}
                placeholder="Todas"
                onChange={(event) => patch({ category: event.target.value })}
              />
              <datalist id={`${ids}-cat-list`}>
                {categoryList.map((category) => (
                  <option key={category} value={category} />
                ))}
              </datalist>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-brand`} className={FIELD_LABEL}>
                Marca
              </label>
              <input
                id={`${ids}-brand`}
                className={FIELD}
                list={`${ids}-brand-list`}
                value={draft.brand}
                placeholder="Todas"
                onChange={(event) => patch({ brand: event.target.value })}
              />
              <datalist id={`${ids}-brand-list`}>
                {brandList.map((brand) => (
                  <option key={brand} value={brand} />
                ))}
              </datalist>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-cond`} className={FIELD_LABEL}>
                Condição
              </label>
              <select
                id={`${ids}-cond`}
                className={FIELD}
                value={draft.condition}
                onChange={(event) => patch({ condition: event.target.value as ItemCondition | 'all' })}
              >
                <option value="all">Todas</option>
                {ITEM_CONDITION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-chan`} className={FIELD_LABEL}>
                Canal de venda
              </label>
              <select
                id={`${ids}-chan`}
                className={FIELD}
                value={draft.salesChannel}
                onChange={(event) => patch({ salesChannel: event.target.value as SaleChannel | 'all' })}
              >
                <option value="all">Todos</option>
                {SALE_CHANNEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-xs text-[var(--hm-text-secondary)]">
            Categoria e marca comparam o texto exato do cadastro. O filtro por canal de venda não se aplica à coorte de estoque:
            com ele, o sell-through fica indisponível.
          </p>
        </fieldset>

        <div>
          {dirty ? (
            <p role="status" className="text-xs font-semibold text-[var(--hm-attention)]">
              Alterações ainda não aplicadas.
            </p>
          ) : null}
        </div>
      </FilterBar>
    </div>
  )
}
