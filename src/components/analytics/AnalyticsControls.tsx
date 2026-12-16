import { FilterBar } from '../ui/FilterBar'
/**
 * Controles da consulta: fonte, janela de meses e filtros. Os valores ficam num rascunho e só viram
 * consulta ao aplicar, para que digitar ou percorrer a lista não dispare uma leitura por tecla.
 * Filtros operacionais ficam indisponíveis fora da fonte "Operações do aplicativo", como o contrato exige.
 */
import { useId, useRef, useState, type FormEvent } from 'react'
import {
  ANALYTICS_DATA_SOURCE_LABELS,
  validateMonthlyAnalyticsQuery,
  type AnalyticsDataSource,
  type CompetenceMonthKey,
  type MonthlyAnalyticsQuery,
} from '../../analytics'
import { ITEM_CONDITION_LABELS, ITEM_CONDITION_OPTIONS } from '../../domain/acquisitions'
import { SALE_CHANNEL_LABELS, SALE_CHANNEL_OPTIONS } from '../../domain/sales'
import type { ItemCondition } from '../../domain/contracts'
import type { SaleChannel } from '../../domain/sales'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import { monthLabel } from './analyticsModel'
import { Notice } from './analyticsUi'

export interface SelectOption {
  readonly value: string
  readonly label: string
}

export type WindowPreset = 'last6' | 'last12' | 'thisYear' | 'previousYear'

export interface AnalyticsControlsProps {
  readonly query: MonthlyAnalyticsQuery
  readonly monthOptions: readonly CompetenceMonthKey[]
  readonly acquisitionOptions: readonly SelectOption[]
  readonly categoryOptions: readonly string[]
  readonly presets: Readonly<Record<WindowPreset, { readonly startMonth: CompetenceMonthKey; readonly endMonth: CompetenceMonthKey }>>
  readonly busy: boolean
  readonly onApply: (query: MonthlyAnalyticsQuery) => void
}

interface Draft {
  readonly source: AnalyticsDataSource
  readonly startMonth: CompetenceMonthKey
  readonly endMonth: CompetenceMonthKey
  readonly acquisitionId: string
  readonly category: string
  readonly condition: ItemCondition | 'all'
  readonly salesChannel: SaleChannel | 'all'
  readonly includeCashSeries: boolean
}

function toDraft(query: MonthlyAnalyticsQuery): Draft {
  return {
    source: query.source,
    startMonth: query.startMonth,
    endMonth: query.endMonth,
    acquisitionId: query.acquisitionId ?? '',
    category: query.category?.trim() ?? '',
    condition: query.condition ?? 'all',
    salesChannel: query.salesChannel ?? 'all',
    includeCashSeries: query.includeCashSeries ?? true,
  }
}

/** Monta a consulta do contrato. Fora da fonte operacional os filtros e a série de caixa saem da consulta. */
function draftToQuery(draft: Draft): MonthlyAnalyticsQuery {
  const operational = draft.source === 'operational'
  return {
    source: draft.source,
    startMonth: draft.startMonth,
    endMonth: draft.endMonth,
    acquisitionId: operational && draft.acquisitionId ? draft.acquisitionId : null,
    category: operational && draft.category ? draft.category : null,
    condition: operational ? draft.condition : 'all',
    salesChannel: operational ? draft.salesChannel : 'all',
    includeCashSeries: operational ? draft.includeCashSeries : false,
    includeAcquisitionRollups: operational,
    includeUnitOrigins: operational,
  }
}

const SOURCE_DETAILS: readonly { readonly value: AnalyticsDataSource; readonly hint: string }[] = [
  { value: 'operational', hint: 'Vendas, ajustes e caixa registrados no aplicativo.' },
  { value: 'legacy', hint: 'Planilhas históricas confirmadas. Só mês de referência, sem caixa.' },
  { value: 'reconciled', hint: 'Consolidado mensal disponível no Painel.' },
]

const PRESET_LABELS: Record<WindowPreset, string> = {
  last6: 'Últimos 6 meses',
  last12: 'Últimos 12 meses',
  thisYear: 'Este ano',
  previousYear: 'Ano anterior',
}

export function AnalyticsControls({
  query,
  monthOptions,
  acquisitionOptions,
  categoryOptions,
  presets,
  busy,
  onApply,
}: AnalyticsControlsProps) {
  const ids = useId()
  const [draft, setDraft] = useState<Draft>(() => toDraft(query))
  const [seenQuery, setSeenQuery] = useState(query)
  const [error, setError] = useState<string | null>(null)
  const startRef = useRef<HTMLSelectElement>(null)

  // Uma consulta aplicada por fora (filtrar por aquisição, incluir caixa) substitui o rascunho.
  if (query !== seenQuery) {
    setSeenQuery(query)
    setDraft(toDraft(query))
    setError(null)
  }

  const operational = draft.source === 'operational'
  const applied = toDraft(query)
  const dirty = JSON.stringify(draft) !== JSON.stringify(applied)

  const monthChoices = Array.from(new Set<CompetenceMonthKey>([...monthOptions, draft.startMonth, draft.endMonth])).sort()
  const categoryChoices = Array.from(new Set([...categoryOptions, ...(draft.category ? [draft.category] : [])])).sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const acquisitionChoices = draft.acquisitionId && !acquisitionOptions.some((option) => option.value === draft.acquisitionId)
    ? [...acquisitionOptions, { value: draft.acquisitionId, label: draft.acquisitionId }]
    : acquisitionOptions

  function patch(next: Partial<Draft>) {
    setDraft((previous) => ({ ...previous, ...next }))
  }

  function apply(next: Draft) {
    const candidate = draftToQuery(next)
    const validation = validateMonthlyAnalyticsQuery(candidate)
    if (!validation.ok) {
      setError(
        validation.code === 'invalid_month_range'
          ? 'A janela precisa começar em um mês anterior ou igual ao mês final e ter no máximo 120 meses.'
          : validation.error,
      )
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

  function applyPreset(preset: WindowPreset) {
    const next = { ...draft, ...presets[preset] }
    setDraft(next)
    apply(next)
  }


  function clearFilters() {
    const next: Draft = { ...draft, acquisitionId: '', category: '', condition: 'all', salesChannel: 'all' }
    setDraft(next)
    apply(next)
  }

  return (
    <div aria-label="Consulta de inteligência" aria-busy={busy}
      className="[&_input[type=search]]:hidden [&_.hm-filter-panel>fieldset]:w-full">
      <FilterBar
        search=""
        searchLabel="Busca"
        onSearchChange={() => {}}
        chips={[
          ...(applied.acquisitionId ? [{ id: 'acquisitionId', label: acquisitionChoices.find((option) => option.value === applied.acquisitionId)?.label ?? applied.acquisitionId }] : []),
          ...(applied.category ? [{ id: 'category', label: applied.category }] : []),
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
                    onChange={() => patch({ source: source.value })}
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-[var(--hm-text)]">{ANALYTICS_DATA_SOURCE_LABELS[source.value]}</span>
                    <span className="block text-xs text-[var(--hm-text-secondary)]">{source.hint}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className={`${FIELD_LABEL} mb-1`}>Janela de meses (mês de referência)</legend>
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:max-w-xl">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-start`} className={FIELD_LABEL}>
                Mês inicial
              </label>
              <select
                id={`${ids}-start`}
                ref={startRef}
                className={FIELD}
                value={draft.startMonth}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${ids}-error` : undefined}
                onChange={(event) => patch({ startMonth: event.target.value as CompetenceMonthKey })}
              >
                {monthChoices.map((month) => (
                  <option key={month} value={month}>
                    {monthLabel(month)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-end`} className={FIELD_LABEL}>
                Mês final
              </label>
              <select
                id={`${ids}-end`}
                className={FIELD}
                value={draft.endMonth}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${ids}-error` : undefined}
                onChange={(event) => patch({ endMonth: event.target.value as CompetenceMonthKey })}
              >
                {monthChoices.map((month) => (
                  <option key={month} value={month}>
                    {monthLabel(month)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div role="group" aria-label="Janelas rápidas" className="flex flex-wrap gap-2">
            {(Object.keys(PRESET_LABELS) as WindowPreset[]).map((preset) => (
              <button key={preset} type="button" onClick={() => applyPreset(preset)} className={SECONDARY_BUTTON}>
                {PRESET_LABELS[preset]}
              </button>
            ))}
          </div>
          {error ? (
            <p id={`${ids}-error`} role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
              {error}
            </p>
          ) : null}
        </fieldset>

        <fieldset disabled={!operational} className="flex min-w-0 flex-col gap-2 disabled:opacity-80">
          <legend className={`${FIELD_LABEL} mb-1`}>Filtros e caixa</legend>
          {!operational ? (
            <Notice tone="action" role="note">
              {draft.source === 'legacy'
                ? 'O histórico legado não tem aquisição, categoria, condição nem canal. Por isso estes filtros ficam indisponíveis nesta fonte, e o total legado nunca é mostrado como se fosse filtrado.'
                : 'A visão conciliada ainda não existe, então não há o que filtrar.'}
            </Notice>
          ) : null}
          <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2 lg:grid-cols-4">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-acq`} className={FIELD_LABEL}>
                Aquisição de origem
              </label>
              <select id={`${ids}-acq`} className={FIELD} value={draft.acquisitionId} onChange={(event) => patch({ acquisitionId: event.target.value })}>
                <option value="">Todas</option>
                {acquisitionChoices.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-cat`} className={FIELD_LABEL}>
                Categoria
              </label>
              <select id={`${ids}-cat`} className={FIELD} value={draft.category} onChange={(event) => patch({ category: event.target.value })}>
                <option value="">Todas</option>
                {categoryChoices.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${ids}-cond`} className={FIELD_LABEL}>
                Condição
              </label>
              <select id={`${ids}-cond`} className={FIELD} value={draft.condition} onChange={(event) => patch({ condition: event.target.value as ItemCondition | 'all' })}>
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
              <select id={`${ids}-chan`} className={FIELD} value={draft.salesChannel} onChange={(event) => patch({ salesChannel: event.target.value as SaleChannel | 'all' })}>
                <option value="all">Todos</option>
                {SALE_CHANNEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm text-[var(--hm-text)]">
            <input
              type="checkbox"
              checked={draft.includeCashSeries}
              onChange={(event) => patch({ includeCashSeries: event.target.checked })}
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span>
              <span className="font-semibold">Incluir caixa efetivo</span>
              <span className="block text-xs text-[var(--hm-text-secondary)]">
                Filtros de categoria, condição e canal não se aplicam ao caixa: ele não tem peça. A tela avisa quando isso acontece.
              </span>
            </span>
          </label>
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
